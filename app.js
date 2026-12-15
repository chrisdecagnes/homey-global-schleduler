'use strict';

const Homey = require('homey');
const { HomeyAPI } = require('homey-api');
const {
  planState, planNext, normalizePlans, inSeason, awayAction, formatMinutes, getLocalTime, actionLabel, actionIsOn,
  resolveSeason, normSeasons,
} = require('./lib/schedule');
const C = require('./lib/context');
const { FlowWatcher } = require('./lib/flows');
const { TimerManager, SETTING_TIMERS, SETTING_ENDS } = require('./lib/timers');

const BLIND_CAPS = ['windowcoverings_set', 'windowcoverings_state', 'windowcoverings_tilt_set', 'windowcoverings_closed'];
// Homey device classes of window coverings (the settings page shows a translated label)
const COVER_CLASSES = ['windowcoverings', 'blinds', 'sunshade', 'curtain'];

const SETTING_PLANS = 'plans';
const SETTING_PAUSE = 'pause'; // { paused: bool, until: ISO string | null }
const SETTING_HISTORY = 'history';
const SETTING_MODE = 'mode'; // 'auto' (Homey presence) | 'home' | 'away'
const SETTING_SEASONS = 'seasons'; // { printemps|ete|automne|hiver: { from: 'MM-DD', to: 'MM-DD' } }
const AWAY_KEY = 'away';
const SETTING_HOLDS = 'holds'; // 2.1 : { planId: { deviceId: ms } } : appareil pris en main jusqu'à cette heure
const SETTING_NOTIFY_EXTERNAL = 'notify_external'; // notification quand le garde-fou est atteint / nouveau Flow en conflit
const HISTORY_MAX = 80;

const SEASONPLAN_ID = 'fr.cpistre.seasonplan';
const ALERTS_TTL = 5 * 60000;
const DEVICES_TTL = 20000;
// changements faits hors GlobalScheduler (repris de ThermoPlan)
const WATCH_CAPS = ['onoff', 'dim'];
// 2.1 : volets et stores (position, sens, ouvert/fermé ; l'inclinaison des lames n'est pas surveillée)
const BLIND_WATCH_CAPS = ['windowcoverings_set', 'windowcoverings_state', 'windowcoverings_closed', 'dim'];
const ECHO_DELAY = 4000; // valeurs transitoires renvoyées par l'appareil juste après notre commande
const BLIND_ECHO_DELAY = 120000; // un volet envoie ses positions intermédiaires pendant sa course
const REASSERT_DELAY = 30000;
const REASSERT_MAX = 4; // remises en état par heure et par appareil
const HOUR = 3600000;
const HOLD_REFRESH = 30000; // un réglage continu (variateur) ne réécrit pas les réglages plus d'une fois par 30 s

class GlobalSchedulerApp extends Homey.App {

  async onInit() {
    this.lastKeys = new Map(); // planId -> key of the last applied transition
    this.lastOverrides = new Map(); // 2.1 : planId -> appareils repris par un programme prioritaire
    this.planHashes = new Map(); // planId -> JSON of the plan, to detect edits
    this.timer = null;
    this.queue = Promise.resolve(); // serialises ticks / applies
    this.lastTick = null;
    this.lastError = null;
    // 2.0 : contexte UserPlan / SeasonPlan
    this.ctx = {
      users: null, season: null, alerts: null, alertsAt: 0, alertsError: null, devicesAt: 0,
    };
    this.devicesCache = {};
    this.expected = {}; // id appareil -> { cap: valeur, at: ms } : dernière commande envoyée
    this.watchers = {}; // id appareil -> { cap: instance }
    this.reasserts = new Map(); // id appareil -> [ms]
    this.guardNotified = new Map();
    this.externalPlans = new Set();
    this.externalTimer = null;

    this.api = await HomeyAPI.createAppAPI({ homey: this.homey });
    this.timers = new TimerManager(this); // 2.2 : minuteries
    try {
      await this.api.devices.connect(); // appareils mis à jour en direct (écoute des changements manuels)
    } catch (err) {
      this.error('devices.connect', err.message || err);
    }
    this.registerFlowCards();

    this.flows = new FlowWatcher({
      homey: this.homey,
      api: this.api,
      controlled: () => this.controlledDevices(),
      log: (...a) => this.log(...a),
    });
    this.flows.on('change', (list, previous) => this.onFlowConflicts(list, previous).catch(err => this.error(err)));
    this.flows.init().catch(err => this.error('flows', err.message || err));

    // Migrate v1 plans (entries) to v2 (periods) once
    const raw = this.homey.settings.get(SETTING_PLANS);
    if (Array.isArray(raw) && raw.some(p => p && !Array.isArray(p.periods))) {
      this.log('Migrating plans to v2 format');
      this.homey.settings.set(SETTING_PLANS, normalizePlans(raw));
    }

    this.homey.settings.on('set', key => {
      if (key === SETTING_PLANS) this.serial(() => this.onPlansChanged());
      if (key === SETTING_PAUSE) this.serial(() => this.onPauseChanged());
      if (key === SETTING_MODE) this.serial(() => this.tick());
      if (key === SETTING_SEASONS) this.serial(() => this.onPlansChanged());
      if (key === SETTING_TIMERS) this.timers.sync();
      if ([SETTING_PLANS, SETTING_PAUSE, SETTING_HISTORY, SETTING_MODE, SETTING_SEASONS, SETTING_HOLDS, SETTING_TIMERS, SETTING_ENDS].includes(key)) this.notifyWidgets();
    });

    await this.serial(async () => {
      await this.refreshContext(true);
      const home = await this.isHome();
      for (const plan of this.getPlans()) {
        this.planHashes.set(plan.id, JSON.stringify(plan));
        if (!plan.enabled || !this.inPeriod(plan, new Date())) continue;
        const st = this.desired(plan, new Date(), home);
        if (plan.applyOnStart && !this.isPaused()) await this.applyState(plan, st, st.reason !== 'schedule' ? st.reason : 'start');
        else this.lastKeys.set(plan.id, st.key);
      }
    });

    // 2.2 : minuteries (après les programmes : un appareil allumé au démarrage lance son décompte)
    await this.timers.init();

    this.scheduleTick();
    this.log('Global Scheduler started, time zone', this.tz());
  }

  async onUninit() {
    if (this.timer) this.homey.clearTimeout(this.timer);
    if (this.externalTimer) this.homey.clearTimeout(this.externalTimer);
    if (this.flows) this.flows.destroy();
    if (this.timers) this.timers.destroy();
    for (const id of Object.keys(this.watchers)) this.unwatch(id);
  }

  // ---------------------------------------------------------------- helpers

  /** Run jobs one after the other (avoids double switching when a save and a tick coincide). */
  serial(job) {
    const run = this.queue.then(job).catch(err => {
      this.lastError = err.message || String(err);
      this.error(err);
    });
    this.queue = run;
    return run;
  }

  tz() {
    try {
      const tz = this.homey.clock.getTimezone();
      getLocalTime(new Date(), tz); // throws if the zone is unknown to Intl
      return tz;
    } catch (err) {
      this.lastError = this.homey.__('error.timezone', { message: err.message });
      return 'UTC';
    }
  }

  /** 'fr' or 'en' (labels of actions in history, status and widget). */
  lang() {
    try {
      return this.homey.i18n.getLanguage() === 'fr' ? 'fr' : 'en';
    } catch (err) {
      return 'en';
    }
  }

  state(plan, date = new Date()) {
    return planState(plan, date, this.tz());
  }

  /**
   * État voulu, par priorité : alerte météo > personne à la maison > habitants (UserPlan) > programme.
   * Renvoie { action, key, away, reason: 'weather'|'away'|'occupants'|'schedule', alert? }.
   */
  desired(plan, date, home) {
    const alert = C.weatherAlert(plan, this.ctx.alerts, date.getTime());
    if (alert) {
      return {
        action: C.weatherAction(plan), key: `weather:${alert.id}`, away: false, reason: 'weather', alert,
      };
    }
    if (plan.away && plan.away.enabled && !home) {
      return {
        action: awayAction(plan), key: AWAY_KEY, away: true, reason: 'away',
      };
    }
    if (C.occupantsMet(plan.occupants, this.ctx.users) === false) {
      return {
        action: C.occupantsAction(plan), key: 'occupants', away: false, reason: 'occupants',
      };
    }
    return { ...this.state(plan, date), away: false, reason: 'schedule' };
  }

  /**
   * Le programme est-il dans sa période de validité ? Dates fixes, ou saison SeasonPlan,
   * et option canicule. Sans SeasonPlan, les saisons choisies retombent sur leurs dates.
   */
  inPeriod(plan, date = new Date()) {
    return this.periodCheck(plan, date).ok;
  }

  /**
   * 2.1 : en canicule, un programme « Seulement en canicule » a la priorité sur un programme
   * « toujours » pour les appareils qu'ils partagent. Renvoie le programme prioritaire, ou null.
   */
  heatOverride(plan, deviceId, date = new Date()) {
    const o = this.priorityOverride(plan, deviceId, date);
    return o && o.why === 'heat' ? o.plan : null;
  }

  /**
   * 2.1 : programme prioritaire sur cet appareil, ou null. Ordre de priorité entre programmes
   * qui partagent un appareil :
   *   1. alerte météo en cours sur un programme (protection : vent, orage…)
   *   2. programme « Seulement en canicule », pendant une canicule
   *   3. programme avec condition habitants remplie (télétravail, présent…)
   *   4. programme sans condition
   * Renvoie { plan, why: 'weather' | 'heat' | 'occupants' }.
   */
  priorityOverride(plan, deviceId, date = new Date()) {
    const others = this.getPlans().filter(o => o.id !== plan.id && o.enabled && o.devices.includes(deviceId)
      && this.inPeriod(o, date));
    if (!others.length) return null;
    const now = date.getTime();
    const alerted = x => !!C.weatherAlert(x, this.ctx.alerts, now);
    const rank = x => {
      if (alerted(x)) return 3;
      if (x.heat === 'only' && this.ctx.heatwave === true) return 2;
      if (x.occupants && x.occupants.enabled && C.occupantsMet(x.occupants, this.ctx.users) === true) return 1;
      return 0;
    };
    const mine = rank(plan);
    // même rang : chacun garde la main (avertissement « programmes qui se contredisent » dans les réglages)
    const best = others.map(o => ({ o, r: rank(o) })).filter(x => x.r > mine).sort((a, b) => b.r - a.r)[0];
    if (!best) return null;
    return { plan: best.o, why: ['schedule', 'occupants', 'heat', 'weather'][best.r] };
  }

  /** Appareils de ce programme commandés en ce moment par un programme prioritaire (signature pour le tick). */
  overrideKey(plan, date) {
    return plan.devices.map(id => {
      const o = this.priorityOverride(plan, id, date);
      return o ? `${id}>${o.plan.id}` : '';
    }).filter(Boolean).join(',');
  }

  periodCheck(plan, date = new Date()) {
    const tz = this.tz();
    if (!plan.seasonSource && !inSeason(plan, date, tz)) return { ok: false, why: 'season' };
    const seasons = normSeasons(this.homey.settings.get(SETTING_SEASONS));
    const datesIn = key => inSeason({ season: seasons[key] }, date, tz);
    return C.contextSeasonOk(plan, this.ctx, datesIn);
  }

  // ---------------------------------------------------------------- 2.0 : UserPlan / SeasonPlan

  /** Lit les habitants UserPlan, la saison SeasonPlan et (si besoin) les alertes météo. */
  async refreshContext(force = false) {
    const now = Date.now();
    if (force || now - this.ctx.devicesAt >= DEVICES_TTL) {
      try {
        const devices = await this.api.devices.getDevices();
        this.devicesCache = devices || {};
        this.ctx.devicesAt = now;
        this.ctx.users = C.readUserPlanDevices(devices);
        const sp = C.readSeasonPlanDevice(devices);
        const prev = { season: this.ctx.season, heatwave: this.ctx.heatwave };
        this.ctx.season = sp ? sp.season : null;
        this.ctx.heatwave = sp ? sp.heatwave : null;
        this.ctx.seasonDevice = sp ? sp.device : null;
        if (this.ctx.contextLoaded && prev.heatwave !== this.ctx.heatwave) {
          // début ou fin de canicule : tous les programmes sont réappliqués (priorité des programmes canicule)
          this.lastKeys.clear();
        }
        if (this.ctx.contextLoaded && sp && (prev.season !== sp.season || prev.heatwave !== sp.heatwave)) {
          this.addHistory({
            kind: 'context', plan: '—', device: sp.device, ok: true, reason: 'season',
            label: `${sp.season || '?'}${sp.heatwave ? ' · canicule' : ''}`,
          });
        }
        this.ctx.contextLoaded = true;
        this.updateWatchers();
      } catch (err) {
        this.error('context', err.message || err);
      }
    }
    const needAlerts = this.getPlans().some(p => p.enabled && p.weather && p.weather.enabled);
    if (needAlerts) await this.loadAlerts(force);
    else this.ctx.alerts = null;
  }

  /** Alertes météo de SeasonPlan (vigilance + prévisions), mises en cache 5 min. */
  async loadAlerts(force = false) {
    if (!force && this.ctx.alertsAt && Date.now() - this.ctx.alertsAt < ALERTS_TTL) return this.ctx.alerts;
    this.ctx.alertsAt = Date.now();
    try {
      const app = this.homey.api.getApiApp(SEASONPLAN_ID);
      const installed = await app.getInstalled();
      if (!installed) {
        this.ctx.alerts = null;
        this.ctx.alertsError = 'not_installed';
        return null;
      }
      const res = await app.get('/alerts');
      this.ctx.alerts = ((res && res.alerts) || []).map(a => ({
        id: a.id, source: a.source, phenomenon: a.phenomenon, level: a.level, begin: Number(a.begin), end: Number(a.end),
        beginText: a.beginText, endText: a.endText,
      }));
      this.ctx.alertsError = null;
    } catch (err) {
      this.ctx.alertsError = err.message || String(err);
      this.error('SeasonPlan alerts', this.ctx.alertsError);
    }
    return this.ctx.alerts;
  }

  // ---------------------------------------------------------------- 2.0 : changements hors GlobalScheduler

  /** Appareils pilotés par un programme actif : Map id -> { name, plans: [noms] }. */
  controlledDevices() {
    const out = new Map();
    for (const plan of this.getPlans()) {
      if (!plan.enabled) continue;
      for (const id of plan.devices) {
        const d = this.devicesCache[id];
        if (!out.has(id)) out.set(id, { name: d ? d.name : id, plans: [] });
        out.get(id).plans.push(plan.name);
      }
    }
    return out;
  }

  /** Écoute marche / arrêt et intensité des appareils des programmes « prises / lumières ». */
  updateWatchers() {
    const wanted = new Set();
    for (const plan of this.getPlans()) {
      if (plan.enabled) plan.devices.forEach(id => wanted.add(id));
    }
    const blindIds = new Set(this.getPlans().filter(p => p.enabled && p.kind === 'blind').flatMap(p => p.devices));
    for (const id of Object.keys(this.watchers)) if (!wanted.has(id)) this.unwatch(id);
    for (const id of wanted) {
      if (this.watchers[id]) continue;
      const device = this.devicesCache[id];
      if (!device || typeof device.makeCapabilityInstance !== 'function') continue;
      const inst = {};
      for (const cap of blindIds.has(id) ? BLIND_WATCH_CAPS : WATCH_CAPS) {
        if (!Array.isArray(device.capabilities) || !device.capabilities.includes(cap)) continue;
        try {
          inst[cap] = device.makeCapabilityInstance(cap, value => this.onCapability(id, cap, value));
        } catch (err) {
          this.error(`watch ${device.name} ${cap}`, err.message || err);
        }
      }
      this.watchers[id] = inst;
    }
  }

  unwatch(id) {
    for (const inst of Object.values(this.watchers[id] || {})) {
      try { if (inst && typeof inst.destroy === 'function') inst.destroy(); } catch (e) { /* ignoré */ }
    }
    delete this.watchers[id];
  }

  /** Mémorise la valeur envoyée, pour reconnaître ensuite un changement fait ailleurs. */
  expect(deviceId, cap, value, echo = ECHO_DELAY) {
    (this.expected[deviceId] || (this.expected[deviceId] = {}))[cap] = { value, at: Date.now(), echo };
  }

  /** Même valeur ? Positions à 5 % près pour les volets (moteurs imprécis), 3 % pour l'intensité. */
  static sameValue(cap, value, expected, blind) {
    if (cap === 'dim' || cap === 'windowcoverings_set') return Math.abs(Number(value) - Number(expected)) < (blind ? 0.05 : 0.03);
    return value === expected;
  }

  onCapability(deviceId, cap, value) {
    const exp = this.expected[deviceId] && this.expected[deviceId][cap];
    if (!exp) {
      // appareil déjà pris en main : un nouveau réglage manuel relance le délai
      if (this.isHeld(deviceId)) this.holdDevice(deviceId, null, true);
      return;
    }
    if (Date.now() - exp.at < (exp.echo || ECHO_DELAY)) return;
    if (cap === 'windowcoverings_state' && value === 'idle') return; // fin de course, pas un changement
    if (GlobalSchedulerApp.sameValue(cap, value, exp.value, exp.echo === BLIND_ECHO_DELAY)) return;
    this.onExternalChange(deviceId, cap, value, exp.value);
  }

  /**
   * Appareil changé hors GlobalScheduler (interrupteur, Flow, autre application).
   * « Respecter » (défaut) : laissé tel quel jusqu'au prochain changement du programme.
   * « Réappliquer » : remis en état après 30 s, au plus 4 fois par heure et par appareil.
   */
  onExternalChange(deviceId, cap, value, expected) {
    delete this.expected[deviceId][cap]; // une seule entrée de journal par changement
    if (this.isPaused()) return;
    const plans = this.getPlans().filter(p => p.enabled && p.devices.includes(deviceId)
      && this.inPeriod(p, new Date()));
    if (!plans.length) return;
    const device = this.devicesCache[deviceId];
    const name = device ? device.name : deviceId;
    const flows = this.flows ? this.flows.flowsFor(deviceId) : [];
    const blind = plans.some(p => p.kind === 'blind');
    const fr = this.lang() === 'fr';
    let shown;
    if (cap === 'windowcoverings_state') shown = value === 'up' ? (fr ? '⬆ Haut' : '⬆ Up') : (fr ? '⬇ Bas' : '⬇ Down');
    else if (cap === 'windowcoverings_closed') shown = value ? (fr ? 'Fermé' : 'Closed') : (fr ? 'Ouvert' : 'Open');
    else if (cap === 'dim' || cap === 'windowcoverings_set') shown = `${blind && fr ? 'Ouverture ' : blind ? 'Open ' : ''}${Math.round(Number(value) * 100)} %`;
    else shown = value ? 'ON' : 'OFF';
    const reapply = plans.filter(p => p.external === 'reapply');
    const delayed = plans.filter(p => p.external === 'delay');
    const until = delayed.length ? this.holdDevice(deviceId, delayed) : null;
    this.addHistory({
      kind: 'external', plan: plans.map(p => p.name).join(', '), device: name, on: cap === 'onoff' ? !!value : Number(value) > 0,
      label: shown, reason: 'external', ok: true, flows, kept: !reapply.length && !until,
      until: until ? new Date(until).toISOString() : undefined,
    });
    if (until) this.log(`${name} : ${cap} = ${value} hors GlobalScheduler, le programme reprend la main à ${new Date(until).toISOString()}`);
    if (!reapply.length) {
      if (until) return;
      this.log(`${name} : ${cap} = ${value} hors GlobalScheduler, laissé tel quel jusqu'au prochain changement`);
      return;
    }
    const now = Date.now();
    const recent = (this.reasserts.get(deviceId) || []).filter(t => now - t < HOUR);
    if (recent.length >= REASSERT_MAX) {
      this.log(`${name} : déjà ${recent.length} remises en état cette heure, on laisse faire`);
      this.onGuard(deviceId, name, recent.length + 1, flows).catch(err => this.error(err));
      return;
    }
    this.log(`${name} : ${cap} = ${value} hors GlobalScheduler (attendu ${expected}), réapplication dans ${REASSERT_DELAY / 1000} s`);
    recent.push(now);
    this.reasserts.set(deviceId, recent);
    reapply.forEach(p => this.externalPlans.add(p.id));
    if (this.externalTimer) return;
    this.externalTimer = this.homey.setTimeout(() => {
      this.externalTimer = null;
      this.serial(async () => {
        for (const id of this.externalPlans) this.lastKeys.delete(id);
        this.externalPlans.clear();
        await this.tick(new Date(), 'reapply');
      });
    }, REASSERT_DELAY);
  }

  // ---------------------------------------------------------------- 2.1 : reprise de la main après un délai

  getHolds() {
    const h = this.homey.settings.get(SETTING_HOLDS);
    return h && typeof h === 'object' ? h : {};
  }

  saveHolds(holds) {
    for (const k of Object.keys(holds)) if (!Object.keys(holds[k]).length) delete holds[k];
    this.homey.settings.set(SETTING_HOLDS, holds);
  }

  /** Fin de la prise en main de cet appareil par ce programme (ms), ou null. */
  heldUntil(planId, deviceId) {
    const t = (this.getHolds()[planId] || {})[deviceId];
    return t && t > Date.now() ? t : null;
  }

  isHeld(deviceId) {
    return Object.keys(this.getHolds()).some(planId => this.heldUntil(planId, deviceId));
  }

  /**
   * Appareil pris en main : les programmes « délai » ne le commandent plus pendant leur délai.
   * plans = null : relance le délai des prises en main en cours (nouveau réglage manuel).
   * Renvoie l'heure de reprise la plus proche (ms).
   */
  holdDevice(deviceId, plans, silent = false) {
    const now = Date.now();
    const holds = this.getHolds();
    const list = plans || this.getPlans().filter(p => p.external === 'delay' && this.heldUntil(p.id, deviceId));
    let first = null;
    let changed = false;
    for (const plan of list) {
      const until = now + plan.externalDelay * 60000;
      const cur = (holds[plan.id] || {})[deviceId];
      if (!cur || until - cur >= HOLD_REFRESH) {
        (holds[plan.id] || (holds[plan.id] = {}))[deviceId] = until;
        changed = true;
      }
      first = first === null ? until : Math.min(first, until);
    }
    if (changed) this.saveHolds(holds);
    if (changed && silent) this.notifyWidgets();
    return first;
  }

  /** Supprime les prises en main d'un programme (toutes, ou d'un appareil). */
  releaseHolds(planId = null, deviceId = null) {
    const holds = this.getHolds();
    let changed = false;
    for (const pid of Object.keys(holds)) {
      if (planId && pid !== planId) continue;
      for (const did of Object.keys(holds[pid])) {
        if (deviceId && did !== deviceId) continue;
        delete holds[pid][did];
        changed = true;
      }
    }
    if (changed) this.saveHolds(holds);
  }

  /** Programmes supprimés, appareils retirés, mode changé : les prises en main correspondantes tombent. */
  pruneHolds() {
    const holds = this.getHolds();
    const plans = new Map(this.getPlans().map(p => [p.id, p]));
    let changed = false;
    for (const pid of Object.keys(holds)) {
      const plan = plans.get(pid);
      for (const did of Object.keys(holds[pid])) {
        if (!plan || !plan.enabled || plan.external !== 'delay' || !plan.devices.includes(did)) {
          delete holds[pid][did];
          changed = true;
        }
      }
    }
    if (changed) this.saveHolds(holds);
  }

  /** Délais écoulés : le programme reprend la main et envoie la commande prévue maintenant. */
  async resumeHolds(date, home) {
    const holds = this.getHolds();
    const now = Date.now();
    const due = [];
    for (const pid of Object.keys(holds)) {
      for (const did of Object.keys(holds[pid])) if (holds[pid][did] <= now) due.push([pid, did]);
    }
    if (!due.length) return;
    for (const [pid, did] of due) delete holds[pid][did];
    this.saveHolds(holds);
    const plans = this.getPlans();
    for (const [pid, did] of due) {
      const plan = plans.find(p => p.id === pid);
      if (!plan || !plan.enabled || !plan.devices.includes(did) || !this.inPeriod(plan, date)) continue;
      // garde-fou partagé avec « Remettre l'état prévu » : un Flow qui se bat avec le programme finit par gagner
      const recent = (this.reasserts.get(did) || []).filter(t => now - t < HOUR);
      const device = this.devicesCache[did];
      const name = device ? device.name : did;
      if (recent.length >= REASSERT_MAX) {
        this.log(`${name} : déjà ${recent.length} reprises cette heure, on laisse faire`);
        await this.onGuard(did, name, recent.length + 1, this.flows ? this.flows.flowsFor(did) : []);
        continue;
      }
      recent.push(now);
      this.reasserts.set(did, recent);
      const st = this.desired(plan, date, home);
      this.log(`[${plan.name}] ${name} : délai écoulé, le programme reprend la main`);
      await this.applyState(plan, st, 'resume', [did]);
    }
  }

  notifyExternalEnabled() {
    return this.homey.settings.get(SETTING_NOTIFY_EXTERNAL) !== false;
  }

  /** Garde-fou atteint : une entrée de journal et une notification au plus par appareil et par heure. */
  async onGuard(deviceId, name, count, flows) {
    const now = Date.now();
    const last = this.guardNotified.get(deviceId);
    if (last && now - last < HOUR) return;
    this.guardNotified.set(deviceId, now);
    this.addHistory({
      kind: 'guard', plan: '—', device: name, label: `${count}×`, reason: 'guard', ok: false,
      error: this.homey.__('notification.guard_short'), flows,
    });
    if (!this.notifyExternalEnabled()) return;
    const base = this.homey.__('notification.external_guard', { name, count });
    const hint = flows.length
      ? this.homey.__('notification.external_flows', { flows: flows.join(', ') })
      : this.homey.__('notification.external_hint');
    await this.homey.notifications.createNotification({ excerpt: `${base} ${hint}` });
  }

  /** Nouveaux Flows qui pilotent un appareil d'un programme : journal + notification. */
  async onFlowConflicts(list, previous) {
    this.notifyWidgets();
    if (!previous) return; // premier passage au démarrage : pas de notification
    const before = new Set(previous.map(f => f.id));
    for (const f of list.filter(x => !before.has(x.id))) {
      const names = f.devices.map(d => d.name).join(', ');
      this.addHistory({
        kind: 'conflict', plan: [...new Set(f.devices.flatMap(d => d.plans))].join(', '), device: names,
        label: f.name, reason: 'conflict', ok: false, error: this.homey.__('notification.conflict_short'),
      });
      if (this.notifyExternalEnabled()) {
        await this.homey.notifications.createNotification({
          excerpt: this.homey.__('notification.flow_conflict', { flow: f.name, devices: names }),
        }).catch(err => this.error(err));
      }
    }
  }

  getMode() {
    const m = this.homey.settings.get(SETTING_MODE);
    return ['auto', 'home', 'away'].includes(m) ? m : 'auto';
  }

  /** Users known to Homey and whether they are home (Homey presence). */
  async getUsers() {
    try {
      const users = await this.api.users.getUsers();
      return Object.values(users || {})
        .filter(u => u && typeof u.present === 'boolean')
        .map(u => ({ name: u.name, present: u.present }));
    } catch (err) {
      this.error('users', err.message || err);
      return [];
    }
  }

  /**
   * Is somebody home? Mode 'home' / 'away' forces the answer; in 'auto' mode Homey presence is used
   * (nobody home = every user with presence information is away; no information = considered home).
   */
  async isHome() {
    const mode = this.getMode();
    let home = true;
    if (mode === 'away') home = false;
    else if (mode === 'auto') {
      const users = await this.getUsers();
      home = users.length === 0 || users.some(u => u.present);
    }
    if (this.lastHome !== undefined && this.lastHome !== home) {
      this.log(home ? 'Somebody is home' : 'Nobody is home');
      this.notifyWidgets();
    }
    this.lastHome = home;
    return home;
  }

  /** Plans, with the dates of named seasons (printemps, été…) taken from the settings. */
  getPlans() {
    const seasons = this.homey.settings.get(SETTING_SEASONS);
    return normalizePlans(this.homey.settings.get(SETTING_PLANS) || [])
      .map(p => (p.season && p.season.preset ? { ...p, season: resolveSeason(p.season, seasons) } : p));
  }

  savePlans(plans) {
    this.homey.settings.set(SETTING_PLANS, normalizePlans(plans));
  }

  getPause() {
    return this.homey.settings.get(SETTING_PAUSE) || { paused: false, until: null };
  }

  isPaused() {
    const p = this.getPause();
    if (!p.paused) return false;
    if (p.until && new Date(p.until).getTime() <= Date.now()) return false;
    return true;
  }

  /** Tell dashboard widgets to refresh (debounced). */
  notifyWidgets() {
    if (this.widgetTimer) this.homey.clearTimeout(this.widgetTimer);
    this.widgetTimer = this.homey.setTimeout(() => {
      try {
        this.homey.api.realtime('gs-update', { t: Date.now() });
      } catch (err) {
        this.error('realtime', err);
      }
    }, 400);
  }

  addHistory(item) {
    const list = this.homey.settings.get(SETTING_HISTORY) || [];
    list.unshift({ t: new Date().toISOString(), ...item });
    this.homey.settings.set(SETTING_HISTORY, list.slice(0, HISTORY_MAX));
  }

  // ---------------------------------------------------------------- scheduler loop

  scheduleTick() {
    const delay = 60000 - (Date.now() % 60000) + 500; // half a second after each new minute
    this.timer = this.homey.setTimeout(() => {
      this.timers.check().catch(err => this.error('timers', err.message || err)); // même en vacances
      this.serial(() => this.tick()).finally(() => this.scheduleTick());
    }, delay);
  }

  async tick(date = new Date(), why = null) {
    this.lastTick = date.toISOString();
    const pause = this.getPause();
    if (pause.paused && pause.until && new Date(pause.until).getTime() <= Date.now()) {
      this.log('Pause expired, resuming');
      this.homey.settings.set(SETTING_PAUSE, { paused: false, until: null }); // -> onPauseChanged
      return;
    }
    if (this.isPaused()) return;

    await this.refreshContext();
    const home = await this.isHome();
    await this.resumeHolds(date, home);
    for (const plan of this.getPlans()) {
      if (!plan.enabled) continue;
      if (!this.inPeriod(plan, date)) {
        if (this.lastKeys.has(plan.id)) this.forget(plan);
        this.lastKeys.delete(plan.id); // re-applied as soon as its season starts
        continue;
      }
      const st = this.desired(plan, date, home);
      // un programme prioritaire qui prend ou rend la main oblige aussi à réappliquer celui-ci
      const ov = this.overrideKey(plan, date);
      const ovChanged = (this.lastOverrides.get(plan.id) || '') !== ov;
      this.lastOverrides.set(plan.id, ov);
      if (this.lastKeys.get(plan.id) !== st.key || ovChanged) await this.applyState(plan, st, why || st.reason);
    }
  }

  /** Le programme ne commande plus ses appareils : un changement manuel n'est plus « hors programme ». */
  forget(plan) {
    for (const id of plan.devices) delete this.expected[id];
  }

  /** Re-apply the desired state of every enabled plan (or one plan). */
  async applyNow(planId = null) {
    return this.serial(async () => {
      if (this.isPaused()) return;
      await this.refreshContext(true);
      const home = await this.isHome();
      for (const plan of this.getPlans()) {
        if (!plan.enabled || (planId && plan.id !== planId) || !this.inPeriod(plan, new Date())) continue;
        this.releaseHolds(plan.id); // « Revenir au programme » : fin de la prise en main
        await this.applyState(plan, this.desired(plan, new Date(), home), 'manual');
      }
    });
  }

  /**
   * Send an action to one device, using the capabilities it really has.
   * action: { on, level } for switches/lights, { blind, value } for blinds.
   */
  async applyToDevice(deviceId, action, { invert = false, track = false } = {}) {
    const device = await this.api.devices.getDevice({ id: deviceId });
    const caps = Array.isArray(device.capabilities) ? device.capabilities : [];
    const set = (capabilityId, value) => this.api.devices.setCapabilityValue({ deviceId, capabilityId, value });

    if (action.blind) {
      const { blind, value } = action;
      if (track && blind !== 'tilt') delete this.expected[deviceId];
      // 2.1 : valeur attendue notée pour reconnaître ensuite un mouvement manuel (pas pour les lames)
      const setB = (cap, v) => { if (track && cap !== 'windowcoverings_tilt_set') this.expect(deviceId, cap, v, BLIND_ECHO_DELAY); return set(cap, v); };
      if (blind === 'tilt') {
        if (!caps.includes('windowcoverings_tilt_set')) throw new Error(this.homey.__('error.no_tilt', { name: device.name }));
        await setB('windowcoverings_tilt_set', value / 100);
      } else if (blind === 'position') {
        // 100 % = fully open (max light), 0 % = closed
        const v = (invert ? 100 - value : value) / 100;
        if (caps.includes('windowcoverings_set')) {
          await setB('windowcoverings_set', v);
        } else if (caps.includes('dim')) {
          await setB('dim', v); // e.g. Fibaro Roller Shutter: position exposed as `dim`
        } else if (caps.includes('windowcoverings_closed') && (value === 0 || value === 100)) {
          await setB('windowcoverings_closed', value === 0);
        } else {
          throw new Error(this.homey.__('error.no_position', { name: device.name }));
        }
      } else if (caps.includes('windowcoverings_state')) {
        await setB('windowcoverings_state', blind); // 'up' | 'down'
      } else if (caps.includes('windowcoverings_set')) {
        await setB('windowcoverings_set', (blind === 'up') !== invert ? 1 : 0);
      } else if (caps.includes('dim')) {
        await setB('dim', (blind === 'up') !== invert ? 1 : 0);
      } else if (caps.includes('windowcoverings_closed')) {
        await setB('windowcoverings_closed', blind === 'down'); // true = closed
      } else {
        throw new Error(this.homey.__('error.not_blind', { name: device.name }));
      }
      return device;
    }

    const hasOnOff = caps.includes('onoff');
    const hasDim = caps.includes('dim');
    if (!hasOnOff && !hasDim) throw new Error(this.homey.__('error.no_onoff', { name: device.name }));
    // la valeur attendue est notée AVANT l'envoi : l'appareil peut répondre très vite
    const send = (cap, value) => { if (track) this.expect(deviceId, cap, value); return set(cap, value); };
    if (track && this.expected[deviceId]) delete this.expected[deviceId].dim; // intensité non imposée
    if (action.on) {
      if (hasOnOff) await send('onoff', true);
      if (action.level && hasDim) await send('dim', action.level / 100);
      else if (!hasOnOff) await send('dim', 1);
    } else if (hasOnOff) {
      await send('onoff', false);
    } else {
      await send('dim', 0);
    }
    return device;
  }

  /** only : liste d'appareils (reprise après un délai) ; sinon tous ceux du programme, sauf ceux pris en main. */
  async applyState(plan, st, reason, only = null) {
    if (!only) this.lastKeys.set(plan.id, st.key);
    const { action } = st;
    if (!action) { // blind plan without any event, or « ne rien commander » (alerte, habitants…)
      if (only) return;
      this.forget(plan);
      if (reason !== 'schedule') this.addHistory({ plan: plan.name, device: '—', label: '—', reason, ok: true, detail: this.reasonDetail(st) });
      return;
    }
    const value = actionIsOn(action);
    const label = actionLabel(action, this.lang());
    const detail = this.reasonDetail(st);
    this.log(`[${plan.name}] ${label} (${reason}${detail ? ` : ${detail}` : ''})`);

    let sentAny = false;
    for (const deviceId of only || plan.devices) {
      let name = plan.name;
      const prio = this.priorityOverride(plan, deviceId);
      if (prio) { // canicule ou habitants : le programme prioritaire commande cet appareil
        this.log(`[${plan.name}] ${deviceId} : « ${prio.plan.name} » a la priorité (${prio.why})`);
        continue;
      }
      const held = only ? null : this.heldUntil(plan.id, deviceId);
      if (held) { // pris en main : la commande prévue attendra la fin du délai
        const device = this.devicesCache[deviceId];
        this.addHistory({
          kind: 'hold', plan: plan.name, device: device ? device.name : deviceId, on: value, label, reason: 'held', ok: true,
          until: new Date(held).toISOString(),
        });
        continue;
      }
      sentAny = true;
      try {
        const device = await this.applyToDevice(deviceId, action, { invert: plan.invert, track: true });
        name = device.name;
        this.addHistory({
          plan: plan.name, device: name, on: value, label, reason, ok: true, detail,
        });
        await this.triggerSwitched.trigger({ plan: plan.name, device: name, state: value, action: label })
          .catch(err => this.error('trigger', err));
      } catch (err) {
        const msg = err.message || String(err);
        this.error(`Cannot switch ${name}:`, msg);
        this.addHistory({ plan: plan.name, device: name, on: value, label, reason, ok: false, error: msg });
      }
    }

    if (plan.notify && sentAny) {
      const excerpt = this.homey.__('notification.switched', { plan: plan.name, state: label });
      await this.homey.notifications.createNotification({ excerpt }).catch(err => this.error(err));
    }
  }

  /** Précision pour le journal : alerte météo en cause, état des habitants attendu. */
  reasonDetail(st) {
    if (st.reason === 'weather' && st.alert) {
      const a = st.alert;
      return `${this.homey.__(`phenomenon.${a.phenomenon}`)} · ${this.homey.__(`level.${a.level}`)}${a.beginText ? ` · ${a.beginText} → ${a.endText}` : ''}`;
    }
    return null;
  }

  async onPlansChanged() {
    const plans = this.getPlans();
    const ids = new Set(plans.map(p => p.id));
    for (const id of [...this.planHashes.keys()]) {
      if (!ids.has(id)) { this.planHashes.delete(id); this.lastKeys.delete(id); }
    }
    for (const plan of plans) {
      const hash = JSON.stringify(plan);
      if (this.planHashes.get(plan.id) !== hash) {
        // Plan created or edited: apply its desired state right away.
        this.planHashes.set(plan.id, hash);
        this.lastKeys.delete(plan.id);
      }
    }
    this.pruneHolds();
    await this.refreshContext(true);
    if (this.flows) this.flows.scanSoon(2000);
    await this.tick();
  }

  async onPauseChanged() {
    if (!this.isPaused()) {
      // Back from holidays: put every device in the state expected by its plan.
      this.releaseHolds();
      this.lastKeys.clear();
      await this.tick();
    }
  }

  // ---------------------------------------------------------------- flow cards

  registerFlowCards() {
    this.triggerSwitched = this.homey.flow.getTriggerCard('plan_switched');

    const planAutocomplete = async query => this.getPlans()
      .filter(p => p.name.toLowerCase().includes((query || '').toLowerCase()))
      .map(p => ({ id: p.id, name: p.name, description: p.enabled ? '✓' : '✗' }));

    const setEnabled = async (planId, enabled) => {
      const plans = this.getPlans();
      const plan = plans.find(p => p.id === planId);
      if (!plan) throw new Error(this.homey.__('error.plan_not_found'));
      plan.enabled = enabled;
      this.savePlans(plans);
    };

    const enableCard = this.homey.flow.getActionCard('enable_plan');
    enableCard.registerArgumentAutocompleteListener('plan', planAutocomplete);
    enableCard.registerRunListener(async args => setEnabled(args.plan.id, true));

    const disableCard = this.homey.flow.getActionCard('disable_plan');
    disableCard.registerArgumentAutocompleteListener('plan', planAutocomplete);
    disableCard.registerRunListener(async args => setEnabled(args.plan.id, false));

    this.homey.flow.getActionCard('apply_plans').registerRunListener(async () => this.applyNow());

    this.homey.flow.getActionCard('pause_scheduler')
      .registerRunListener(async () => this.homey.settings.set(SETTING_PAUSE, { paused: true, until: null }));

    this.homey.flow.getActionCard('pause_scheduler_days')
      .registerRunListener(async args => {
        const until = new Date(Date.now() + Number(args.days) * 86400000).toISOString();
        this.homey.settings.set(SETTING_PAUSE, { paused: true, until });
      });

    this.homey.flow.getActionCard('resume_scheduler')
      .registerRunListener(async () => this.homey.settings.set(SETTING_PAUSE, { paused: false, until: null }));

    const enabledCond = this.homey.flow.getConditionCard('plan_enabled');
    enabledCond.registerArgumentAutocompleteListener('plan', planAutocomplete);
    enabledCond.registerRunListener(async args => {
      const plan = this.getPlans().find(p => p.id === args.plan.id);
      return !!(plan && plan.enabled);
    });

    this.homey.flow.getConditionCard('scheduler_paused').registerRunListener(async () => this.isPaused());

    // Dashboard widget: choose the device whose schedules are shown
    try {
      this.homey.dashboards.getWidget('programmes').registerSettingAutocompleteListener('device', async query => {
        const q = String(query || '').toLowerCase();
        const plans = this.getPlans();
        const devices = await this.apiGetDevices();
        const used = devices.filter(d => plans.some(p => p.devices.includes(d.id)));
        return [{ id: '', name: this.homey.__('widget.allDevices') }]
          .concat(used.map(d => {
            const n = plans.filter(p => p.devices.includes(d.id)).length;
            return { id: d.id, name: d.name, description: `${d.zone ? `${d.zone} · ` : ''}${this.homey.__(n > 1 ? 'widget.schedulesMany' : 'widget.schedulesOne', { n })}` };
          }))
          .filter(x => !q || `${x.name} ${x.description || ''}`.toLowerCase().includes(q));
      });
    } catch (err) {
      this.error('widget autocomplete', err.message || err);
    }

    this.homey.flow.getActionCard('set_mode')
      .registerRunListener(async args => this.homey.settings.set(SETTING_MODE, args.mode));
    this.homey.flow.getConditionCard('somebody_home').registerRunListener(async () => this.isHome());

    this.registerTimerCards();
  }

  // ---------------------------------------------------------------- 2.2 : minuteries

  /** Appareils avec minuterie, pour les cartes Flow. */
  async timerAutocomplete(query) {
    const q = String(query || '').toLowerCase();
    const devices = await this.apiGetDevices().catch(() => []);
    return this.timers.list().map(t => {
      const d = devices.find(x => x.id === t.deviceId);
      return { id: t.deviceId, name: d ? d.name : this.timers.nameOf(t.deviceId), description: d && d.zone ? d.zone : '' };
    }).filter(x => !q || `${x.name} ${x.description}`.toLowerCase().includes(q));
  }

  registerTimerCards() {
    const auto = query => this.timerAutocomplete(query);
    const sameDevice = (args, state) => !!(args.device && state && args.device.id === state.deviceId);

    this.triggerTimerStarted = this.homey.flow.getTriggerCard('timer_started');
    this.triggerTimerStarted.registerArgumentAutocompleteListener('device', auto);
    this.triggerTimerStarted.registerRunListener(async (args, state) => sameDevice(args, state));
    this.triggerTimerFinished = this.homey.flow.getTriggerCard('timer_finished');
    this.triggerTimerFinished.registerArgumentAutocompleteListener('device', auto);
    this.triggerTimerFinished.registerRunListener(async (args, state) => sameDevice(args, state));

    const modeCond = this.homey.flow.getConditionCard('timer_mode_is_on');
    modeCond.registerArgumentAutocompleteListener('device', auto);
    modeCond.registerRunListener(async args => {
      const t = this.timers.get(args.device.id);
      return !!(t && t.enabled);
    });
    const runCond = this.homey.flow.getConditionCard('timer_is_running');
    runCond.registerArgumentAutocompleteListener('device', auto);
    runCond.registerRunListener(async args => this.timers.isRunning(args.device.id) && this.timers.isOn(args.device.id));

    const onFor = this.homey.flow.getActionCard('turn_on_for');
    onFor.registerArgumentAutocompleteListener('device', auto);
    onFor.registerRunListener(async args => this.timers.turnOnFor(args.device.id, args.duration));
    const dur = this.homey.flow.getActionCard('set_timer_duration');
    dur.registerArgumentAutocompleteListener('device', auto);
    dur.registerRunListener(async args => this.timers.setDuration(args.device.id, args.duration));
    const mode = this.homey.flow.getActionCard('set_timer_mode');
    mode.registerArgumentAutocompleteListener('device', auto);
    mode.registerRunListener(async args => this.timers.setMode(args.device.id, args.mode === 'on'));

    // Widget « Minuterie » : minuteries existantes d'abord, puis les autres appareils ON/OFF
    try {
      this.homey.dashboards.getWidget('minuterie').registerSettingAutocompleteListener('device', async query => {
        const q = String(query || '').toLowerCase();
        const devices = (await this.apiGetDevices()).filter(d => d.caps.onoff && !d.caps.blind);
        const has = new Set(this.timers.list().map(t => t.deviceId));
        const item = d => ({
          id: d.id,
          name: d.name,
          description: `${d.zone ? `${d.zone} · ` : ''}${this.homey.__(has.has(d.id) ? 'timer.existing' : 'timer.new')}`,
        });
        return devices.filter(d => has.has(d.id)).map(item)
          .concat(devices.filter(d => !has.has(d.id)).map(item))
          .filter(x => !q || `${x.name} ${x.description}`.toLowerCase().includes(q));
      });
    } catch (err) {
      this.error('widget minuterie autocomplete', err.message || err);
    }
  }

  /** Widget « Minuterie » et page de réglages : état d'une minuterie (créée au besoin). */
  async timerState(deviceId) {
    if (!deviceId) throw new Error(this.homey.__('timer.no_device'));
    await this.timers.ensure(String(deviceId));
    return this.timers.state(String(deviceId));
  }

  /** body : { deviceId, onoff?, timerMode?, duration? } */
  async setTimerState(body = {}) {
    const id = String(body.deviceId || '');
    if (!id) throw new Error(this.homey.__('timer.no_device'));
    await this.timers.ensure(id); // ajout depuis la page de réglages (body = { deviceId } seul)
    if (typeof body.duration === 'number') await this.timers.setDuration(id, body.duration);
    if (typeof body.timerMode === 'boolean') await this.timers.setMode(id, body.timerMode);
    if (typeof body.onoff === 'boolean') await this.timers.setOn(id, body.onoff);
    const override = typeof body.onoff === 'boolean' ? { on: body.onoff } : {};
    return this.timers.state(id, override);
  }

  async removeTimer(deviceId) {
    await this.timers.stop(String(deviceId));
    await this.timers.remove(String(deviceId));
    return { ok: true };
  }

  // ---------------------------------------------------------------- settings page API

  async apiGetDevices() {
    const [devices, zones] = await Promise.all([this.api.devices.getDevices(), this.api.zones.getZones()]);
    return Object.values(devices)
      .filter(d => Array.isArray(d.capabilities)
        && (d.capabilities.includes('onoff') || d.capabilities.includes('dim') || d.capabilities.some(c => BLIND_CAPS.includes(c))))
      .map(d => {
        const caps = d.capabilities;
        const cls = d.virtualClass || d.class;
        const coverClass = COVER_CLASSES.includes(cls) ? cls : null;
        const hasBlindCaps = caps.some(c => BLIND_CAPS.includes(c));
        // A covering whose position is exposed as `dim` (Fibaro Roller Shutter...) is a blind, not a light
        const blind = hasBlindCaps || (!!coverClass && caps.includes('dim'));
        return {
        id: d.id,
        name: d.name,
        zone: (zones[d.zone] && zones[d.zone].name) || '',
        on: d.capabilitiesObj && d.capabilitiesObj.onoff ? d.capabilitiesObj.onoff.value : null,
        caps: {
          onoff: d.capabilities.includes('onoff'),
          dim: d.capabilities.includes('dim'),
          blind,
          position: caps.includes('windowcoverings_set') || (blind && caps.includes('dim')),
          tilt: caps.includes('windowcoverings_tilt_set'),
          cover: coverClass, // class key, translated by the settings page (null = generic blind)
        },
        };
      })
      .sort((a, b) => (a.zone + a.name).localeCompare(b.zone + b.name));
  }

  /** body: { deviceId, action } — or the older { deviceId, on } */
  async apiTestDevice({ deviceId, action, on, invert }) {
    const act = action && typeof action === 'object' ? action : { on: !!on, level: null };
    const label = actionLabel(act, this.lang());
    try {
      const device = await this.applyToDevice(String(deviceId), act, { invert: !!invert });
      this.addHistory({ plan: '—', device: device.name, on: actionIsOn(act), label, reason: 'test', ok: true });
      return { ok: true };
    } catch (err) {
      const msg = err.message || String(err);
      this.addHistory({ plan: '—', device: String(deviceId), on: actionIsOn(act), label, reason: 'test', ok: false, error: msg });
      return { ok: false, error: msg };
    }
  }

  // ---------------------------------------------------------------- dashboard widget API

  /** Compact status for the dashboard widget. */
  async widgetStatus() {
    const st = await this.apiGetStatus();
    const plans = this.getPlans();
    let devices = {};
    let zones = {};
    try {
      [devices, zones] = await Promise.all([this.api.devices.getDevices(), this.api.zones.getZones()]);
    } catch (err) {
      this.error('widget devices', err.message || err);
    }
    const devInfo = id => {
      const d = devices[id];
      return { id, name: d ? d.name : '?', zone: d && zones[d.zone] ? zones[d.zone].name : '' };
    };
    return {
      paused: st.paused,
      pause: st.pause,
      now: st.now,
      mode: st.mode,
      home: st.home,
      plans: st.plans.map(s => {
        const p = plans.find(x => x.id === s.id);
        return {
          ...s,
          name: p.name,
          kind: p.kind,
          dim: p.kind !== 'blind' && p.periods.some(r => r.level),
          season: p.season,
          heat: p.heat,
          devices: p.devices.map(devInfo),
        };
      }),
    };
  }

  async setPlanEnabled(planId, enabled) {
    const plans = this.getPlans();
    const plan = plans.find(p => p.id === planId);
    if (!plan) throw new Error(this.homey.__('error.plan_not_found'));
    plan.enabled = !!enabled;
    this.savePlans(plans);
    return { ok: true };
  }

  async setPause(paused, days = null) {
    const until = paused && days ? new Date(Date.now() + Number(days) * 86400000).toISOString() : null;
    this.homey.settings.set(SETTING_PAUSE, { paused: !!paused, until });
    return { ok: true };
  }

  async apiGetStatus() {
    const date = new Date();
    const tz = this.tz();
    const local = getLocalTime(date, tz);
    await this.refreshContext();
    const home = await this.isHome();
    const conflicts = this.flows ? this.flows.status() : { conflicts: [] };
    return {
      timezone: tz,
      now: { day: local.day, time: formatMinutes(local.minutes) },
      lastTick: this.lastTick,
      lastError: this.lastError,
      paused: this.isPaused(),
      pause: this.getPause(),
      mode: this.getMode(),
      home,
      users: await this.getUsers(),
      history: this.homey.settings.get(SETTING_HISTORY) || [],
      notifyExternal: this.notifyExternalEnabled(),
      context: {
        userplan: { users: this.ctx.users },
        seasonplan: {
          season: this.ctx.season,
          heatwave: this.ctx.heatwave,
          device: this.ctx.seasonDevice || null,
          alerts: this.ctx.alerts ? this.ctx.alerts.filter(a => a.end > date.getTime()).slice(0, 6) : null,
          alertsError: this.ctx.alertsError,
        },
      },
      flows: conflicts,
      // 2.2 : minuteries
      timers: this.timers ? this.timers.states().map(t => {
        const end = t.timerEnd ? getLocalTime(new Date(t.timerEnd), tz) : null;
        return { ...t, endTime: end ? formatMinutes(end.minutes) : null };
      }) : [],
      plans: this.getPlans().map(plan => {
        const cur = planState(plan, date, tz);
        const next = planNext(plan, date, tz);
        const nl = next ? getLocalTime(next.at, tz) : null;
        const period = this.periodCheck(plan, date);
        const want = period.ok ? this.desired(plan, date, home) : null;
        const suspended = want && want.reason !== 'schedule' ? want.reason : null;
        const holds = plan.devices.map(id => [id, this.heldUntil(plan.id, id)]).filter(([, t]) => t).map(([id, t]) => {
          const l = getLocalTime(new Date(t), tz);
          const d = this.devicesCache[id];
          return { id, device: d ? d.name : id, until: new Date(t).toISOString(), day: l.day, time: formatMinutes(l.minutes) };
        });
        return {
          id: plan.id,
          enabled: plan.enabled,
          inSeason: period.ok,
          outReason: period.why, // 'season' | 'heat'
          suspended, // 'weather' | 'away' | 'occupants'
          suspendedLabel: suspended ? actionLabel(want.action, this.lang()) : null,
          alert: suspended === 'weather' ? want.alert : null,
          occupants: plan.occupants && plan.occupants.enabled ? C.occupantsMet(plan.occupants, this.ctx.users) : undefined,
          conflicts: (conflicts.conflicts || []).filter(f => f.devices.some(d => plan.devices.includes(d.id))).map(f => f.name),
          on: actionIsOn(cur.action),
          label: actionLabel(cur.action, this.lang()),
          awayNow: suspended === 'away', // suspended because nobody is home
          holds, // 2.1 : appareils pris en main, le programme reprend la main à holds[].time
          heatOverride: [...new Set(plan.devices.map(id => this.heatOverride(plan, id)).filter(Boolean).map(o => o.name))],
          // 2.1 : programmes prioritaires en ce moment sur les appareils de celui-ci (canicule, habitants)
          overriddenBy: [...new Map(plan.devices.map(id => this.priorityOverride(plan, id)).filter(Boolean)
            .map(o => [o.plan.id, { name: o.plan.name, why: o.why }])).values()],
          next: next ? {
            on: actionIsOn(next.action), label: actionLabel(next.action, this.lang()), day: nl.day, time: formatMinutes(nl.minutes),
          } : null,
        };
      }),
    };
  }

}

module.exports = GlobalSchedulerApp;
