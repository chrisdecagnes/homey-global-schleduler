'use strict';

const { EventEmitter } = require('events');

/**
 * Flows en conflit (repris de ThermoPlan) : Flows actifs (standard ou avancés) dont une carte
 * d'action pilote un appareil que GlobalScheduler pilote aussi. Ces Flows peuvent
 * allumer, éteindre ou bouger un appareil derrière GlobalScheduler (cas réel : d'anciens Flows
 * d'été qui coupaient la clim en plein hiver).
 *
 * Événement « change » (liste, liste précédente | null au premier passage) quand la liste change.
 */
const DEVICE_RE = /^homey:device:([^:]+)(?::(.+))?$/;
const SCAN_DELAY = 5000;
const SCAN_INTERVAL = 60 * 60 * 1000;

/**
 * Appareil et carte visés par une carte d'action de Flow, ou null.
 * Formats rencontrés : id « homey:device:<id>:<carte> », ou ownerUri / uri
 * « homey:device:<id> » + id « <carte> ».
 */
function cardTarget(card) {
  if (!card || typeof card !== 'object') return null;
  const id = typeof card.id === 'string' ? card.id : '';
  const m = DEVICE_RE.exec(id);
  if (m && m[2]) return { deviceId: m[1], card: m[2] };
  const owner = card.ownerUri || card.uri || '';
  const o = DEVICE_RE.exec(owner);
  if (o && id && !id.includes(':')) return { deviceId: o[1], card: id };
  if (o && m && !m[2]) return { deviceId: o[1], card: id };
  return null;
}

/** Cartes d'action d'un Flow standard ou avancé. */
function actionCards(flow, advanced) {
  if (advanced) {
    return Object.values(flow.cards || {}).filter((c) => c && c.type === 'action');
  }
  return Array.isArray(flow.actions) ? flow.actions : [];
}

/**
 * Liste des conflits : un élément par Flow, avec les appareils pilotés touchés.
 * @param {object} flows    Flows standard (objet ou tableau)
 * @param {object} advanced Flows avancés (objet ou tableau)
 * @param {Map<string,{name:string, plans:string[]}>} controlled appareils pilotés par GlobalScheduler
 */
function findConflicts(flows, advanced, controlled) {
  const out = [];
  const scan = (list, isAdvanced) => {
    for (const flow of Object.values(list || {})) {
      if (!flow || flow.enabled === false) continue;
      const hits = new Map(); // id appareil -> cartes
      for (const card of actionCards(flow, isAdvanced)) {
        const target = cardTarget(card);
        if (!target || !controlled.has(target.deviceId)) continue;
        if (!hits.has(target.deviceId)) hits.set(target.deviceId, new Set());
        hits.get(target.deviceId).add(target.card);
      }
      if (!hits.size) continue;
      out.push({
        id: flow.id,
        name: flow.name,
        advanced: isAdvanced,
        devices: [...hits.entries()].map(([id, cards]) => ({
          id, name: controlled.get(id).name, plans: controlled.get(id).plans, cards: [...cards].sort(),
        })).sort((a, b) => a.name.localeCompare(b.name)),
      });
    }
  };
  scan(flows, false);
  scan(advanced, true);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

class FlowWatcher extends EventEmitter {

  /**
   * @param {object} opts
   * @param {object} opts.homey
   * @param {object} opts.api        homey-api (null : désactivé)
   * @param {function} opts.controlled () => Map des appareils pilotés
   * @param {function} [opts.log]
   */
  constructor({
    homey, api, controlled, log,
  }) {
    super();
    this.homey = homey;
    this.api = api;
    this.controlled = controlled;
    this.log = log || (() => {});
    this.conflicts = [];
    this.scannedAt = null;
    this.error = null;
    this.timer = null;
  }

  async init() {
    if (!this.api || !this.api.flow) return;
    try {
      await this.api.flow.connect();
      ['flow', 'advancedflow'].forEach((type) => ['create', 'update', 'delete'].forEach((ev) => {
        this.api.flow.on(`${type}.${ev}`, () => this.scanSoon());
      }));
    } catch (e) {
      this.log('Flows : abonnement impossible', e.message);
    }
    this.homey.setInterval(() => this.scan().catch(() => {}), SCAN_INTERVAL);
    this.scanSoon();
  }

  scanSoon(delay = SCAN_DELAY) {
    if (this.timer) return;
    this.timer = this.homey.setTimeout(() => {
      this.timer = null;
      this.scan().catch(() => {});
    }, delay);
  }

  async scan() {
    if (!this.api || !this.api.flow) return this.conflicts;
    try {
      const [flows, advanced] = await Promise.all([
        this.api.flow.getFlows(),
        typeof this.api.flow.getAdvancedFlows === 'function' ? this.api.flow.getAdvancedFlows() : {},
      ]);
      const next = findConflicts(flows, advanced, this.controlled());
      const first = this.scannedAt == null;
      const previous = this.conflicts;
      const changed = first || JSON.stringify(next) !== JSON.stringify(previous);
      this.conflicts = next;
      this.scannedAt = Date.now();
      this.error = null;
      if (changed) {
        this.log(next.length ? `Flows en conflit : ${next.map((f) => f.name).join(', ')}` : 'Aucun Flow en conflit');
        // premier passage : previous = null (pas de notification au démarrage de l'app)
        this.emit('change', next, first ? null : previous);
      }
    } catch (e) {
      this.error = e.message;
      this.log('Flows : lecture impossible', e.message);
    }
    return this.conflicts;
  }

  /** Noms des Flows en conflit qui pilotent un appareil donné. */
  flowsFor(deviceId) {
    return this.conflicts.filter((f) => f.devices.some((d) => d.id === deviceId)).map((f) => f.name);
  }

  status() {
    return { conflicts: this.conflicts, scannedAt: this.scannedAt, error: this.error };
  }

  destroy() {
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.timer = null;
  }

}

module.exports = {
  FlowWatcher, findConflicts, cardTarget,
};
