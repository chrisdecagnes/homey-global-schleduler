'use strict';

const Homey = require('homey');
const { HomeyAPI } = require('homey-api');
const {
  planState, planNext, normalizePlans, inSeason, formatMinutes, getLocalTime, actionLabel, actionIsOn,
} = require('./lib/schedule');

const BLIND_CAPS = ['windowcoverings_set', 'windowcoverings_state', 'windowcoverings_tilt_set', 'windowcoverings_closed'];
// Homey device classes of window coverings -> French label shown in the settings page
const COVER_CLASSES = {
  windowcoverings: 'volet roulant', blinds: 'store', sunshade: 'store banne', curtain: 'rideau',
};

const SETTING_PLANS = 'plans';
const SETTING_PAUSE = 'pause'; // { paused: bool, until: ISO string | null }
const SETTING_HISTORY = 'history';
const HISTORY_MAX = 40;

class GlobalSchedulerApp extends Homey.App {

  async onInit() {
    this.lastKeys = new Map(); // planId -> key of the last applied transition
    this.planHashes = new Map(); // planId -> JSON of the plan, to detect edits
    this.timer = null;
    this.queue = Promise.resolve(); // serialises ticks / applies
    this.lastTick = null;
    this.lastError = null;

    this.api = await HomeyAPI.createAppAPI({ homey: this.homey });
    this.registerFlowCards();

    // Migrate v1 plans (entries) to v2 (periods) once
    const raw = this.homey.settings.get(SETTING_PLANS);
    if (Array.isArray(raw) && raw.some(p => p && !Array.isArray(p.periods))) {
      this.log('Migrating plans to v2 format');
      this.homey.settings.set(SETTING_PLANS, normalizePlans(raw));
    }

    this.homey.settings.on('set', key => {
      if (key === SETTING_PLANS) this.serial(() => this.onPlansChanged());
      if (key === SETTING_PAUSE) this.serial(() => this.onPauseChanged());
      if ([SETTING_PLANS, SETTING_PAUSE, SETTING_HISTORY].includes(key)) this.notifyWidgets();
    });

    await this.serial(async () => {
      for (const plan of this.getPlans()) {
        this.planHashes.set(plan.id, JSON.stringify(plan));
        if (!plan.enabled || !inSeason(plan, new Date(), this.tz())) continue;
        const st = this.state(plan);
        if (plan.applyOnStart && !this.isPaused()) await this.applyState(plan, st, 'démarrage');
        else this.lastKeys.set(plan.id, st.key);
      }
    });

    this.scheduleTick();
    this.log('Global Scheduler started, time zone', this.tz());
  }

  async onUninit() {
    if (this.timer) this.homey.clearTimeout(this.timer);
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
      this.lastError = `Fuseau horaire invalide, UTC utilisé (${err.message})`;
      return 'UTC';
    }
  }

  state(plan, date = new Date()) {
    return planState(plan, date, this.tz());
  }

  getPlans() {
    return normalizePlans(this.homey.settings.get(SETTING_PLANS) || []);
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
      this.serial(() => this.tick()).finally(() => this.scheduleTick());
    }, delay);
  }

  async tick(date = new Date()) {
    this.lastTick = date.toISOString();
    const pause = this.getPause();
    if (pause.paused && pause.until && new Date(pause.until).getTime() <= Date.now()) {
      this.log('Pause expired, resuming');
      this.homey.settings.set(SETTING_PAUSE, { paused: false, until: null }); // -> onPauseChanged
      return;
    }
    if (this.isPaused()) return;

    for (const plan of this.getPlans()) {
      if (!plan.enabled) continue;
      if (!inSeason(plan, date, this.tz())) {
        this.lastKeys.delete(plan.id); // re-applied as soon as its season starts
        continue;
      }
      const st = this.state(plan, date);
      if (this.lastKeys.get(plan.id) !== st.key) await this.applyState(plan, st, 'programme');
    }
  }

  /** Re-apply the desired state of every enabled plan (or one plan). */
  async applyNow(planId = null) {
    return this.serial(async () => {
      if (this.isPaused()) return;
      for (const plan of this.getPlans()) {
        if (!plan.enabled || (planId && plan.id !== planId) || !inSeason(plan, new Date(), this.tz())) continue;
        await this.applyState(plan, this.state(plan), 'manuel');
      }
    });
  }

  /**
   * Send an action to one device, using the capabilities it really has.
   * action: { on, level } for switches/lights, { blind, value } for blinds.
   */
  async applyToDevice(deviceId, action, { invert = false } = {}) {
    const device = await this.api.devices.getDevice({ id: deviceId });
    const caps = Array.isArray(device.capabilities) ? device.capabilities : [];
    const set = (capabilityId, value) => this.api.devices.setCapabilityValue({ deviceId, capabilityId, value });

    if (action.blind) {
      const { blind, value } = action;
      if (blind === 'tilt') {
        if (!caps.includes('windowcoverings_tilt_set')) throw new Error(`${device.name} : pas de réglage d'inclinaison des lames`);
        await set('windowcoverings_tilt_set', value / 100);
      } else if (blind === 'position') {
        // 100 % = fully open (max light), 0 % = closed
        const v = (invert ? 100 - value : value) / 100;
        if (caps.includes('windowcoverings_set')) {
          await set('windowcoverings_set', v);
        } else if (caps.includes('dim')) {
          await set('dim', v); // e.g. Fibaro Roller Shutter: position exposed as `dim`
        } else if (caps.includes('windowcoverings_closed') && (value === 0 || value === 100)) {
          await set('windowcoverings_closed', value === 0);
        } else {
          throw new Error(`${device.name} : pas de réglage de position en % (seulement ouvert / fermé)`);
        }
      } else if (caps.includes('windowcoverings_state')) {
        await set('windowcoverings_state', blind); // 'up' | 'down'
      } else if (caps.includes('windowcoverings_set')) {
        await set('windowcoverings_set', (blind === 'up') !== invert ? 1 : 0);
      } else if (caps.includes('dim')) {
        await set('dim', (blind === 'up') !== invert ? 1 : 0);
      } else if (caps.includes('windowcoverings_closed')) {
        await set('windowcoverings_closed', blind === 'down'); // true = closed
      } else {
        throw new Error(`${device.name} n'est pas un store / volet`);
      }
      return device;
    }

    const hasOnOff = caps.includes('onoff');
    const hasDim = caps.includes('dim');
    if (!hasOnOff && !hasDim) throw new Error(`${device.name} n'a pas de commande ON/OFF`);
    if (action.on) {
      if (hasOnOff) await set('onoff', true);
      if (action.level && hasDim) await set('dim', action.level / 100);
      else if (!hasOnOff) await set('dim', 1);
    } else if (hasOnOff) {
      await set('onoff', false);
    } else {
      await set('dim', 0);
    }
    return device;
  }

  async applyState(plan, st, reason) {
    this.lastKeys.set(plan.id, st.key);
    const { action } = st;
    if (!action) return; // blind plan without any event
    const value = actionIsOn(action);
    const label = actionLabel(action);
    this.log(`[${plan.name}] ${label} (${reason})`);

    for (const deviceId of plan.devices) {
      let name = plan.name;
      try {
        const device = await this.applyToDevice(deviceId, action, { invert: plan.invert });
        name = device.name;
        this.addHistory({ plan: plan.name, device: name, on: value, label, reason, ok: true });
        await this.triggerSwitched.trigger({ plan: plan.name, device: name, state: value, action: label })
          .catch(err => this.error('trigger', err));
      } catch (err) {
        const msg = err.message || String(err);
        this.error(`Cannot switch ${name}:`, msg);
        this.addHistory({ plan: plan.name, device: name, on: value, label, reason, ok: false, error: msg });
      }
    }

    if (plan.notify) {
      const excerpt = this.homey.__('notification.switched', { plan: plan.name, state: label });
      await this.homey.notifications.createNotification({ excerpt }).catch(err => this.error(err));
    }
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
    await this.tick();
  }

  async onPauseChanged() {
    if (!this.isPaused()) {
      // Back from holidays: put every device in the state expected by its plan.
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
  }

  // ---------------------------------------------------------------- settings page API

  async apiGetDevices() {
    const [devices, zones] = await Promise.all([this.api.devices.getDevices(), this.api.zones.getZones()]);
    return Object.values(devices)
      .filter(d => Array.isArray(d.capabilities)
        && (d.capabilities.includes('onoff') || d.capabilities.includes('dim') || d.capabilities.some(c => BLIND_CAPS.includes(c))))
      .map(d => {
        const caps = d.capabilities;
        const coverClass = COVER_CLASSES[d.virtualClass || d.class] || null;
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
          cover: coverClass || (blind ? 'volet / store' : null),
        },
        };
      })
      .sort((a, b) => (a.zone + a.name).localeCompare(b.zone + b.name));
  }

  /** body: { deviceId, action } — or the older { deviceId, on } */
  async apiTestDevice({ deviceId, action, on, invert }) {
    const act = action && typeof action === 'object' ? action : { on: !!on, level: null };
    const label = actionLabel(act);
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
    return {
      paused: st.paused,
      pause: st.pause,
      now: st.now,
      plans: st.plans.map(s => {
        const p = plans.find(x => x.id === s.id);
        return {
          ...s,
          name: p.name,
          kind: p.kind,
          dim: p.kind !== 'blind' && p.periods.some(r => r.level),
          season: p.season,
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
    return {
      timezone: tz,
      now: { day: local.day, time: formatMinutes(local.minutes) },
      lastTick: this.lastTick,
      lastError: this.lastError,
      paused: this.isPaused(),
      pause: this.getPause(),
      history: this.homey.settings.get(SETTING_HISTORY) || [],
      plans: this.getPlans().map(plan => {
        const cur = planState(plan, date, tz);
        const next = planNext(plan, date, tz);
        const nl = next ? getLocalTime(next.at, tz) : null;
        return {
          id: plan.id,
          enabled: plan.enabled,
          inSeason: inSeason(plan, date, tz),
          on: actionIsOn(cur.action),
          label: actionLabel(cur.action),
          next: next ? {
            on: actionIsOn(next.action), label: actionLabel(next.action), day: nl.day, time: formatMinutes(nl.minutes),
          } : null,
        };
      }),
    };
  }

}

module.exports = GlobalSchedulerApp;
