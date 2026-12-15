'use strict';

/**
 * 2.0 — Contexte venant des applications compagnons (fonctions pures, testables) :
 *  - UserPlan   : état de chaque habitant (télétravail, présent, endormi, congés) ;
 *  - SeasonPlan : saison réelle + canicule, et alertes météo (vigilance Météo-France
 *                 et prévisions locales).
 *
 * Champs ajoutés au programme :
 *  plan.occupants = { enabled, users: [ids appareils UserPlan] (vide = tout le monde),
 *                     state: 'telework'|'present'|'away'|'asleep'|'awake'|'holiday',
 *                     match: 'any'|'all', action: 'none'|'off' (prises) / 'none'|'up'|'down' (stores) }
 *     → le programme ne tourne que si la condition est remplie ; sinon « action ».
 *  plan.season    = { source: 'seasonplan', seasons: ['printemps', 'ete'…] } (en plus des dates fixes)
 *  plan.heat      = 'any' | 'only' (seulement en canicule) | 'never' (jamais en canicule)
 *  plan.weather   = { enabled, phenomena: ['wind'…], level: 'any'|'yellow'|'orange',
 *                     lead: minutes d'avance, action: 'up'|'down'|'none' (stores) / 'off'|'on'|'none' (prises) }
 *     → pendant une alerte (et « lead » minutes avant), l'action de protection remplace le programme.
 *  plan.external  = 'respect' (défaut) | 'reapply' : changement fait hors GlobalScheduler.
 */

const OCC_STATES = ['telework', 'present', 'away', 'asleep', 'awake', 'holiday'];
const WEATHER_PHENOMENA = ['wind', 'rain', 'storm', 'snow', 'heat', 'cold', 'frost', 'flood', 'waves'];
const WEATHER_LEVELS = ['any', 'yellow', 'orange', 'red'];
const LEVEL_RANK = { info: 1, yellow: 2, orange: 3, red: 4 };
const HEAT_MODES = ['any', 'only', 'never'];
const SEASON_KEYS = ['printemps', 'ete', 'automne', 'hiver'];
// saisons SeasonPlan → saisons GlobalScheduler
const SEASONPLAN_MAP = {
  spring: 'printemps', summer: 'ete', autumn: 'automne', winter: 'hiver',
};

function normOccupants(o, blind) {
  const actions = blind ? ['none', 'up', 'down'] : ['none', 'off'];
  const def = blind ? 'none' : 'off';
  if (!o || typeof o !== 'object') {
    return {
      enabled: false, users: [], state: 'present', match: 'any', action: def,
    };
  }
  return {
    enabled: !!o.enabled,
    users: Array.isArray(o.users) ? [...new Set(o.users.map(String))] : [],
    state: OCC_STATES.includes(o.state) ? o.state : 'present',
    match: o.match === 'all' ? 'all' : 'any',
    action: actions.includes(o.action) ? o.action : def,
  };
}

/** Un habitant est-il dans l'état demandé ? (u = { telework, present, asleep, holiday }) */
function userIs(u, state) {
  switch (state) {
    case 'telework': return !!u.telework;
    case 'present': return u.present !== false;
    case 'away': return u.present === false;
    case 'asleep': return !!u.asleep;
    case 'awake': return u.present !== false && !u.asleep;
    case 'holiday': return !!u.holiday;
    default: return false;
  }
}

/**
 * Condition « habitants » remplie ?
 * @param {object} occ    plan.occupants normalisé
 * @param {Array|null} users habitants UserPlan [{ id, name, telework, present, asleep, holiday }] ; null = UserPlan absent
 * @returns {boolean|null} null = impossible à évaluer (UserPlan absent ou habitants introuvables) → le programme tourne
 */
function occupantsMet(occ, users) {
  if (!occ || !occ.enabled) return true;
  if (!Array.isArray(users) || !users.length) return null;
  const list = occ.users.length ? users.filter(u => occ.users.includes(u.id)) : users;
  if (!list.length) return null;
  return occ.match === 'all' ? list.every(u => userIs(u, occ.state)) : list.some(u => userIs(u, occ.state));
}

/** Action quand la condition « habitants » n'est pas remplie (null = ne plus rien commander). */
function occupantsAction(plan) {
  const o = plan && plan.occupants;
  if (!o || !o.enabled || o.action === 'none') return null;
  if (o.action === 'off') return { on: false, level: null };
  return { blind: o.action, value: null };
}

/** plan.season étendu à la source SeasonPlan ; null = toute l'année. */
function normSeasonSource(s) {
  if (!s || typeof s !== 'object' || s.source !== 'seasonplan') return null;
  const seasons = Array.isArray(s.seasons) ? SEASON_KEYS.filter(k => s.seasons.includes(k)) : [];
  return seasons.length ? { source: 'seasonplan', seasons } : null;
}

function normHeat(h) {
  return HEAT_MODES.includes(h) ? h : 'any';
}

function normWeather(w, blind) {
  const actions = blind ? ['up', 'down', 'none'] : ['off', 'on', 'none'];
  const def = blind ? 'up' : 'off';
  if (!w || typeof w !== 'object') {
    return {
      enabled: false, phenomena: ['wind'], level: 'any', lead: 30, action: def,
    };
  }
  const phenomena = Array.isArray(w.phenomena) ? WEATHER_PHENOMENA.filter(p => w.phenomena.includes(p)) : [];
  const lead = Math.round(Number(w.lead));
  return {
    enabled: !!w.enabled && phenomena.length > 0,
    phenomena: phenomena.length ? phenomena : ['wind'],
    level: WEATHER_LEVELS.includes(w.level) ? w.level : 'any',
    lead: Number.isFinite(lead) ? Math.min(360, Math.max(0, lead)) : 30,
    action: actions.includes(w.action) ? w.action : def,
  };
}

/** Saison SeasonPlan ('summer'…) → clé GlobalScheduler ('ete'…), ou null. */
function mapSeason(v) {
  if (SEASON_KEYS.includes(v)) return v;
  return SEASONPLAN_MAP[v] || null;
}

/**
 * Période de la saison / canicule respectée ?
 * @param {object} plan
 * @param {object} ctx { season: 'ete'|null (SeasonPlan), heatwave: bool|null }
 * @param {function} datesInSeason (key) => bool : repli sur les dates des saisons quand SeasonPlan est absent
 * @returns {{ ok: boolean, why: string|null }}
 */
function contextSeasonOk(plan, ctx, datesInSeason) {
  const c = ctx || {};
  const src = plan && plan.seasonSource;
  if (src) {
    const current = c.season || null;
    const ok = current ? src.seasons.includes(current) : src.seasons.some(k => datesInSeason(k));
    if (!ok) return { ok: false, why: 'season' };
  }
  const heat = (plan && plan.heat) || 'any';
  if (heat === 'only' && c.heatwave !== true) return { ok: false, why: 'heat' };
  if (heat === 'never' && c.heatwave === true) return { ok: false, why: 'heat' };
  return { ok: true, why: null };
}

/**
 * Alerte météo qui concerne le programme maintenant (début − avance ≤ maintenant < fin), ou null.
 * alerts = liste SeasonPlan [{ id, phenomenon, level: info|yellow|orange|red, begin, end (ms) }].
 */
function weatherAlert(plan, alerts, nowMs) {
  const w = plan && plan.weather;
  if (!w || !w.enabled || !Array.isArray(alerts)) return null;
  const min = w.level === 'any' ? 1 : LEVEL_RANK[w.level] || 1;
  const lead = (w.lead || 0) * 60000;
  const hits = alerts.filter(a => a && w.phenomena.includes(a.phenomenon)
    && (LEVEL_RANK[a.level] || 0) >= min
    && Number(a.begin) - lead <= nowMs && nowMs < Number(a.end));
  if (!hits.length) return null;
  hits.sort((a, b) => (LEVEL_RANK[b.level] || 0) - (LEVEL_RANK[a.level] || 0) || a.begin - b.begin);
  return hits[0];
}

/** Action de protection pendant une alerte (null = ne plus rien commander). */
function weatherAction(plan) {
  const w = plan && plan.weather;
  if (!w || !w.enabled || w.action === 'none') return null;
  if (w.action === 'off') return { on: false, level: null };
  if (w.action === 'on') return { on: true, level: null };
  return { blind: w.action, value: null };
}

/**
 * Lit les habitants UserPlan dans la liste des appareils Homey (homey-api).
 * @returns {Array|null} null si UserPlan n'est pas installé / n'a aucun habitant
 */
function readUserPlanDevices(devices) {
  const out = [];
  for (const d of Object.values(devices || {})) {
    if (!d || !Array.isArray(d.capabilities) || !d.capabilities.includes('userplan_present')) continue;
    const v = cap => (d.capabilitiesObj && d.capabilitiesObj[cap] ? d.capabilitiesObj[cap].value : null);
    out.push({
      id: d.id,
      name: d.name,
      telework: v('userplan_telework') === true,
      present: v('userplan_present') !== false,
      asleep: v('userplan_asleep') === true,
      holiday: v('userplan_holiday') === true,
    });
  }
  return out.length ? out.sort((a, b) => a.name.localeCompare(b.name)) : null;
}

/** Lit l'appareil « Saison » SeasonPlan : { season, heatwave, device } ou null. */
function readSeasonPlanDevice(devices) {
  for (const d of Object.values(devices || {})) {
    if (!d || !Array.isArray(d.capabilities) || !d.capabilities.includes('seasonplan_season')) continue;
    const v = cap => (d.capabilitiesObj && d.capabilitiesObj[cap] ? d.capabilitiesObj[cap].value : null);
    return { season: mapSeason(v('seasonplan_season')), heatwave: v('seasonplan_heatwave') === true, device: d.name };
  }
  return null;
}

module.exports = {
  OCC_STATES,
  WEATHER_PHENOMENA,
  WEATHER_LEVELS,
  HEAT_MODES,
  normOccupants,
  userIs,
  occupantsMet,
  occupantsAction,
  normSeasonSource,
  normHeat,
  normWeather,
  mapSeason,
  contextSeasonOk,
  weatherAlert,
  weatherAction,
  readUserPlanDevices,
  readSeasonPlanDevice,
};
