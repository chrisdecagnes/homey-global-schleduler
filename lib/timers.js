'use strict';

/*
 * 2.2 : minuteries (reprend l'appli HeatingSdb).
 *
 * Une minuterie est attachée à un appareil réel qui a une commande ON/OFF (ex. le module du radiateur
 * de la salle de bain). Quand le mode minuterie est actif, chaque passage à ON (interrupteur mural,
 * appli Homey, widget, Flow, programme Global Scheduler…) lance un décompte ; à la fin, l'appareil
 * est éteint. La minuterie passe avant les programmes : elle éteint l'appareil même si un programme
 * le voulait allumé (le programme reprend la main à son prochain changement d'état).
 *
 * Réglages :
 *   timers      [{ deviceId, enabled, duration }]  configuration (modifiable par la page de réglages)
 *   timer_ends  { deviceId: ms }                   décomptes en cours (survivent à un redémarrage)
 */

const SETTING_TIMERS = 'timers';
const SETTING_ENDS = 'timer_ends';
const DEFAULT_DURATION = 30; // minutes
const MIN_DURATION = 5;
const MAX_DURATION = 180;
const MAX_ONE_OFF = 720; // « Allumer pendant X min » (carte Flow)

const clampDuration = minutes => {
  const v = Math.round((Number(minutes) || DEFAULT_DURATION) / 5) * 5;
  return Math.min(MAX_DURATION, Math.max(MIN_DURATION, v));
};

function normalizeTimers(raw) {
  const seen = new Set();
  return (Array.isArray(raw) ? raw : [])
    .filter(t => t && typeof t.deviceId === 'string' && t.deviceId && !seen.has(t.deviceId) && seen.add(t.deviceId))
    .map(t => ({ deviceId: t.deviceId, enabled: t.enabled !== false, duration: clampDuration(t.duration) }));
}

class TimerManager {

  /**
   * @param {object} app  l'application (homey, api, devicesCache, expect(), addHistory(), notifyWidgets(), log(), error())
   */
  constructor(app) {
    this.app = app;
    this.homey = app.homey;
    this.handles = {}; // deviceId -> timeout de fin
    this.instances = {}; // deviceId -> écoute de onoff
    this.names = {}; // deviceId -> nom (journal, cartes Flow)
  }

  // ---------------------------------------------------------------- configuration

  list() {
    return normalizeTimers(this.homey.settings.get(SETTING_TIMERS));
  }

  get(deviceId) {
    return this.list().find(t => t.deviceId === deviceId) || null;
  }

  saveList(list) {
    this.homey.settings.set(SETTING_TIMERS, normalizeTimers(list)); // -> sync()
  }

  getEnds() {
    const e = this.homey.settings.get(SETTING_ENDS);
    return e && typeof e === 'object' ? { ...e } : {};
  }

  setEnd(deviceId, end) {
    const ends = this.getEnds();
    if (end) ends[deviceId] = end;
    else delete ends[deviceId];
    this.homey.settings.set(SETTING_ENDS, ends);
  }

  endOf(deviceId) {
    const e = this.getEnds()[deviceId];
    return typeof e === 'number' ? e : null;
  }

  isRunning(deviceId) {
    const e = this.endOf(deviceId);
    return !!(e && e > Date.now());
  }

  /** Ajoute une minuterie (mode actif, 30 min) si l'appareil n'en a pas encore. */
  async ensure(deviceId) {
    if (this.get(deviceId)) return this.get(deviceId);
    const device = await this.app.api.devices.getDevice({ id: deviceId });
    if (!device || !Array.isArray(device.capabilities) || !device.capabilities.includes('onoff')) {
      throw new Error(this.homey.__('timer.no_onoff', { name: device ? device.name : deviceId }));
    }
    const list = this.list();
    list.push({ deviceId, enabled: true, duration: DEFAULT_DURATION });
    this.saveList(list);
    await this.sync();
    return this.get(deviceId);
  }

  async remove(deviceId) {
    this.saveList(this.list().filter(t => t.deviceId !== deviceId));
    await this.sync();
  }

  // ---------------------------------------------------------------- démarrage et écoute

  async init() {
    await this.sync(true);
  }

  /** Écoute les appareils des minuteries, reprend ou termine les décomptes, oublie les minuteries supprimées. */
  sync(starting = false) {
    // un seul passage à la fois (la page de réglages et une commande peuvent écrire en même temps)
    this.syncQueue = (this.syncQueue || Promise.resolve()).then(() => this.doSync(starting))
      .catch(err => this.app.error('timers', err.message || err));
    return this.syncQueue;
  }

  async doSync(starting) {
    const list = this.list();
    const ids = new Set(list.map(t => t.deviceId));
    for (const id of Object.keys(this.instances)) if (!ids.has(id)) this.unwatch(id);
    const ends = this.getEnds();
    let changed = false;
    for (const id of Object.keys(ends)) {
      if (!ids.has(id)) { delete ends[id]; this.clearHandle(id); changed = true; }
    }
    if (changed) this.homey.settings.set(SETTING_ENDS, ends);

    for (const t of list) {
      if (!this.instances[t.deviceId]) await this.watch(t.deviceId);
      const end = this.endOf(t.deviceId);
      if (end) {
        if (end <= Date.now()) await this.finish(t.deviceId, 'late');
        else this.schedule(t.deviceId, end);
      } else if (starting && t.enabled && this.isOn(t.deviceId)) {
        // allumé pendant que l'app ne tournait pas : on ne le laisse pas chauffer sans fin
        await this.start(t.deviceId, t.duration, 'start');
      }
    }
  }

  async watch(deviceId) {
    try {
      const device = await this.app.api.devices.getDevice({ id: deviceId });
      if (!device || typeof device.makeCapabilityInstance !== 'function') return;
      this.names[deviceId] = device.name;
      this.instances[deviceId] = device.makeCapabilityInstance('onoff', value => {
        this.onOnOff(deviceId, value).catch(err => this.app.error('timer', err.message || err));
      });
    } catch (err) {
      this.app.error(`timer watch ${deviceId}`, err.message || err);
    }
  }

  unwatch(deviceId) {
    const inst = this.instances[deviceId];
    try { if (inst && typeof inst.destroy === 'function') inst.destroy(); } catch (e) { /* ignoré */ }
    delete this.instances[deviceId];
    this.clearHandle(deviceId);
  }

  destroy() {
    for (const id of Object.keys(this.instances)) this.unwatch(id);
    for (const id of Object.keys(this.handles)) this.clearHandle(id);
  }

  isOn(deviceId) {
    const inst = this.instances[deviceId];
    if (inst && typeof inst.value === 'boolean') return inst.value;
    const d = (this.app.devicesCache || {})[deviceId];
    const o = d && d.capabilitiesObj && d.capabilitiesObj.onoff;
    return !!(o && o.value);
  }

  nameOf(deviceId) {
    const d = (this.app.devicesCache || {})[deviceId];
    return this.names[deviceId] || (d && d.name) || deviceId;
  }

  /** L'appareil a changé d'état, quelle qu'en soit l'origine (y compris nos propres commandes). */
  async onOnOff(deviceId, value) {
    const t = this.get(deviceId);
    if (!t) return;
    if (value) {
      if (this.isRunning(deviceId)) return; // déjà en cours (écho de notre commande)
      if (t.enabled) await this.start(deviceId, t.duration, 'on');
    } else if (this.endOf(deviceId)) {
      this.clearHandle(deviceId);
      this.setEnd(deviceId, null); // éteint avant la fin : plus rien à faire
      this.emit(deviceId);
    } else {
      this.emit(deviceId);
    }
  }

  // ---------------------------------------------------------------- décompte

  async start(deviceId, minutes, why = 'on') {
    const end = Date.now() + minutes * 60000;
    this.setEnd(deviceId, end);
    this.schedule(deviceId, end);
    const name = this.nameOf(deviceId);
    this.app.log(`[minuterie] ${name} : ${minutes} min`);
    this.app.addHistory({
      kind: 'timer', plan: '—', device: name, on: true, label: `⏲ ${minutes} min`, reason: 'timer_start', ok: true,
      until: new Date(end).toISOString(),
    });
    if (this.app.triggerTimerStarted) {
      this.app.triggerTimerStarted.trigger({ device: name, duration: minutes }, { deviceId }).catch(err => this.app.error('trigger', err));
    }
    this.emit(deviceId);
    return why;
  }

  /** Fin du décompte : l'appareil est éteint (même si un programme le voulait allumé). */
  async finish(deviceId, why = 'end') {
    this.clearHandle(deviceId);
    this.setEnd(deviceId, null);
    const name = this.nameOf(deviceId);
    let ok = true;
    let error;
    try {
      await this.send(deviceId, false);
    } catch (err) {
      ok = false;
      error = err.message || String(err);
      this.app.error(`[minuterie] ${name}`, error);
    }
    this.app.log(`[minuterie] ${name} : terminée${why === 'late' ? ' (pendant un redémarrage)' : ''}, éteint`);
    this.app.addHistory({ kind: 'timer', plan: '—', device: name, on: false, label: 'OFF', reason: 'timer_end', ok, error });
    if (ok && this.app.triggerTimerFinished) {
      this.app.triggerTimerFinished.trigger({ device: name }, { deviceId }).catch(err => this.app.error('trigger', err));
    }
    this.emit(deviceId);
  }

  async stop(deviceId) {
    this.clearHandle(deviceId);
    if (this.endOf(deviceId)) this.setEnd(deviceId, null);
  }

  schedule(deviceId, end) {
    this.clearHandle(deviceId);
    const delay = Math.max(0, end - Date.now());
    this.handles[deviceId] = this.homey.setTimeout(() => {
      delete this.handles[deviceId];
      this.finish(deviceId).catch(err => this.app.error('timer', err.message || err));
    }, delay);
  }

  clearHandle(deviceId) {
    if (this.handles[deviceId]) this.homey.clearTimeout(this.handles[deviceId]);
    delete this.handles[deviceId];
  }

  /** Filet de sécurité appelé chaque minute : un décompte dont le timeout aurait été perdu. */
  async check() {
    const now = Date.now();
    for (const [id, end] of Object.entries(this.getEnds())) {
      if (typeof end === 'number' && end <= now && !this.handles[id]) await this.finish(id, 'late');
    }
  }

  /**
   * Commande l'appareil. La valeur est d'abord signalée au moteur des programmes : ce n'est pas
   * un « changement hors programme », et elle ne déclenche ni remise en état ni prise en main.
   */
  async send(deviceId, on) {
    if (typeof this.app.expect === 'function') this.app.expect(deviceId, 'onoff', on);
    await this.app.api.devices.setCapabilityValue({ deviceId, capabilityId: 'onoff', value: on });
  }

  // ---------------------------------------------------------------- commandes (widget, cartes Flow, réglages)

  async setOn(deviceId, on) {
    const t = await this.ensure(deviceId);
    if (on) {
      if (t.enabled && !this.isRunning(deviceId)) await this.start(deviceId, t.duration, 'manual');
    } else {
      await this.stop(deviceId);
    }
    await this.send(deviceId, !!on);
    this.emit(deviceId, { on: !!on });
  }

  /** Allumer pendant X minutes, que le mode minuterie soit actif ou non (la durée enregistrée ne change pas). */
  async turnOnFor(deviceId, minutes) {
    await this.ensure(deviceId);
    const m = Math.min(MAX_ONE_OFF, Math.max(1, Math.round(Number(minutes) || 0)));
    await this.start(deviceId, m, 'flow');
    await this.send(deviceId, true);
    this.emit(deviceId, { on: true });
  }

  async setMode(deviceId, enabled) {
    await this.ensure(deviceId);
    this.update(deviceId, { enabled: !!enabled });
    if (this.isOn(deviceId)) {
      if (enabled && !this.isRunning(deviceId)) await this.start(deviceId, this.get(deviceId).duration, 'mode');
      if (!enabled) await this.stop(deviceId);
    }
    this.emit(deviceId);
  }

  /** Nouvelle durée : un décompte en cours repart de maintenant avec cette durée. */
  async setDuration(deviceId, minutes) {
    await this.ensure(deviceId);
    const duration = clampDuration(minutes);
    this.update(deviceId, { duration });
    const t = this.get(deviceId);
    if (t.enabled && this.isRunning(deviceId)) await this.start(deviceId, duration, 'duration');
    this.emit(deviceId);
  }

  update(deviceId, patch) {
    this.saveList(this.list().map(t => (t.deviceId === deviceId ? { ...t, ...patch } : t)));
  }

  // ---------------------------------------------------------------- état

  state(deviceId, override = {}) {
    const t = this.get(deviceId) || { deviceId, enabled: true, duration: DEFAULT_DURATION };
    const on = 'on' in override ? override.on : this.isOn(deviceId);
    const end = this.endOf(deviceId);
    return {
      id: deviceId,
      deviceId,
      name: this.nameOf(deviceId),
      configured: !!this.get(deviceId),
      onoff: on,
      timerMode: t.enabled,
      duration: t.duration,
      timerEnd: on && end && end > Date.now() ? end : null,
      serverNow: Date.now(),
    };
  }

  states() {
    return this.list().map(t => this.state(t.deviceId));
  }

  emit(deviceId, override = {}) {
    try {
      this.homey.api.realtime('gs-timer', this.state(deviceId, override));
    } catch (err) {
      this.app.error('realtime', err);
    }
    if (typeof this.app.notifyWidgets === 'function') this.app.notifyWidgets();
  }

}

module.exports = {
  TimerManager, normalizeTimers, clampDuration, SETTING_TIMERS, SETTING_ENDS, DEFAULT_DURATION, MIN_DURATION, MAX_DURATION,
};
