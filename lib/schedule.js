'use strict';

/**
 * Pure scheduling helpers (no Homey dependency, unit-testable).
 *
 * v2 — one plan per device, schedule expressed as ON periods:
 * {
 *   id: 'p_xxx', name: 'Chauffe-eau', enabled: true,
 *   devices: ['deviceId'],
 *   applyOnStart: true, notify: false,
 *   periods: [
 *     { id: 'r_xxx', days: [0,1,2,3,4], start: '05:30', end: '07:30' },
 *     { id: 'r_yyy', days: [5,6],       start: '22:00', end: '02:00' }  // crosses midnight
 *   ]
 * }
 * Days: 0 = lundi ... 6 = dimanche. A period belongs to the day it STARTS.
 * end <= start means the period ends the next day (end == start = 24 h).
 * Overlapping periods are simply merged: the device is ON if at least one period covers the minute.
 *
 * v3 — plan.kind:
 *   'switch' (default): ON during periods, OFF outside. Optional period.level = intensity 1..100 %
 *                        (lights / devices with the `dim` capability).
 *   'blind'            : roller shutters / blinds. period.startAction is executed at the start,
 *                        period.endAction at the end (type 'none' = nothing). Action types:
 *                        up, down, position (opening %, windowcoverings_set), tilt (slats %, windowcoverings_tilt_set).
 */

const ctx = require('./context');

const WEEK = 7 * 24 * 60;
const WEEKDAYS = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const formatters = new Map();

function parseTime(str) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(str || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return (h * 60 + min) % 1440;
}

function formatMinutes(total) {
  const t = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/** Local day (0=Mon) and minute of day for a Date in a given IANA time zone. */
function getLocalTime(date, timeZone) {
  const key = timeZone || 'UTC';
  let fmt = formatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: key, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    formatters.set(key, fmt);
  }
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  const day = WEEKDAYS[parts.weekday];
  const minutes = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  return { day, minutes, weekMinute: day * 1440 + minutes };
}

// ------------------------------------------------------------------ seasons

const dateFormatters = new Map();

/** Local month (1-12) and day (1-31) in a time zone. */
function getLocalDate(date, timeZone) {
  const key = timeZone || 'UTC';
  let fmt = dateFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', { timeZone: key, month: 'numeric', day: 'numeric' });
    dateFormatters.set(key, fmt);
  }
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return { month: Number(parts.month), day: Number(parts.day) };
}

/** 'MM-DD' -> comparable number MMDD, or null. */
function parseMonthDay(str) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(str || ''));
  if (!m) return null;
  const mo = Number(m[1]);
  const d = Number(m[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return mo * 100 + d;
}

/**
 * Is the plan valid on this date? plan.season = null (all year) or { from: 'MM-DD', to: 'MM-DD' } (inclusive).
 * A season may wrap around the new year (e.g. from 11-01 to 03-31).
 */
function inSeason(plan, date, timeZone) {
  const s = plan && plan.season;
  if (!s) return true;
  const from = parseMonthDay(s.from);
  const to = parseMonthDay(s.to);
  if (from === null || to === null) return true;
  const { month, day } = getLocalDate(date, timeZone);
  const today = month * 100 + day;
  return from <= to ? today >= from && today <= to : today >= from || today <= to;
}

/**
 * Behaviour when nobody is home: { enabled, action }.
 * action: 'none' (just stop commanding) | 'off' (switch off) | 'up' | 'down' (blinds).
 */
function normAway(a, blind) {
  const allowed = blind ? ['none', 'up', 'down'] : ['none', 'off'];
  const def = blind ? 'none' : 'off';
  if (!a || typeof a !== 'object') return { enabled: false, action: def };
  return { enabled: !!a.enabled, action: allowed.includes(a.action) ? a.action : def };
}

/** Action sent when the house becomes empty (null = nothing to send). */
function awayAction(plan) {
  const a = plan && plan.away;
  if (!a || !a.enabled || a.action === 'none') return null;
  if (a.action === 'off') return { on: false, level: null };
  return { blind: a.action, value: null };
}

const fmtMonthDay = n => `${String(Math.floor(n / 100)).padStart(2, '0')}-${String(n % 100).padStart(2, '0')}`;

/**
 * Named seasons (editable in the settings page, key 'seasons').
 * A plan may reference one: plan.season = { preset: 'ete', from, to } — the dates then follow the settings.
 * Defaults = meteorological seasons.
 */
const SEASON_KEYS = ['printemps', 'ete', 'automne', 'hiver'];
const DEFAULT_SEASONS = {
  printemps: { from: '03-01', to: '05-31' },
  ete: { from: '06-01', to: '08-31' },
  automne: { from: '09-01', to: '11-30' },
  hiver: { from: '12-01', to: '02-29' },
};

function normSeason(s) {
  if (!s || typeof s !== 'object') return null;
  const f = parseMonthDay(s.from);
  const t = parseMonthDay(s.to);
  if (f === null || t === null) return null;
  const out = { from: fmtMonthDay(f), to: fmtMonthDay(t) };
  if (SEASON_KEYS.includes(s.preset)) out.preset = s.preset;
  return out;
}

/** Season dates from the settings, completed with the defaults. */
function normSeasons(obj) {
  const out = {};
  for (const k of SEASON_KEYS) {
    const v = obj && obj[k] && normSeason(obj[k]);
    out[k] = v ? { from: v.from, to: v.to } : { ...DEFAULT_SEASONS[k] };
  }
  return out;
}

/** Replace the dates of a named season by the ones set in the settings. */
function resolveSeason(season, seasons) {
  if (!season || !season.preset) return season;
  const s = normSeasons(seasons)[season.preset];
  return { preset: season.preset, from: s.from, to: s.to };
}

/**
 * Weekly map for switch plans: Int16Array(10080), 0 = OFF, n > 0 = ON because of period n-1
 * (a later period wins where periods overlap, so its intensity is used).
 */
function weekArray(plan) {
  const arr = new Int16Array(WEEK);
  const periods = (plan && plan.periods) || [];
  for (let pi = 0; pi < periods.length; pi++) {
    const p = periods[pi];
    const s = parseTime(p.start);
    const e = parseTime(p.end);
    if (s === null || e === null) continue;
    const len = e > s ? e - s : e - s + 1440; // e <= s -> next day
    for (const d of p.days || []) {
      if (!Number.isInteger(d) || d < 0 || d > 6) continue;
      const from = d * 1440 + s;
      for (let i = 0; i < len; i++) arr[(from + i) % WEEK] = pi + 1;
    }
  }
  return arr;
}

/**
 * Desired state now and the moment it started.
 * Returns { on, minutesAgo, key } — `key` changes only when a new ON/OFF transition happens.
 */
function currentState(plan, date, timeZone, arr = weekArray(plan)) {
  const now = getLocalTime(date, timeZone).weekMinute;
  const epochMinute = Math.floor(date.getTime() / 60000);
  const slot = arr[now];
  const on = slot > 0;
  for (let k = 1; k <= WEEK; k++) {
    if (arr[(now - k + WEEK) % WEEK] !== slot) {
      return { on, slot, minutesAgo: k - 1, key: `${epochMinute - (k - 1)}:${slot}` };
    }
  }
  return { on, slot, minutesAgo: null, key: `const:${slot}` }; // never changes
}

/** Next transition strictly after now. Returns { on, minutesUntil, at } or null. */
function nextChange(plan, date, timeZone, arr = weekArray(plan)) {
  const now = getLocalTime(date, timeZone).weekMinute;
  const cur = arr[now];
  for (let k = 1; k <= WEEK; k++) {
    if (arr[(now + k) % WEEK] !== cur) {
      const base = Math.floor(date.getTime() / 60000) * 60000;
      const slot = arr[(now + k) % WEEK];
      return { on: slot > 0, slot, minutesUntil: k, at: new Date(base + k * 60000) };
    }
  }
  return null;
}

/** Convert v1 entries ({days,time,action}) into v2 periods (migration). */
function entriesToPeriods(entries) {
  const evs = [];
  for (const e of entries || []) {
    const t = parseTime(e.time);
    if (t === null) continue;
    for (const d of e.days || []) evs.push({ wm: d * 1440 + t, on: e.action === 'on' });
  }
  if (!evs.length) return [];
  evs.sort((a, b) => a.wm - b.wm);
  const arr = new Int16Array(WEEK);
  let state = evs[evs.length - 1].on;
  let idx = 0;
  for (let m = 0; m < WEEK; m++) {
    while (idx < evs.length && evs[idx].wm === m) { state = evs[idx].on; idx++; }
    arr[m] = state ? 1 : 0;
  }
  return arrayToPeriods(arr);
}

/** Turn a weekly array back into grouped periods. */
function arrayToPeriods(arr) {
  if (arr.every(v => v > 0)) return [{ id: 'r_all', days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' }];
  // start scanning at an OFF minute so circular runs are not split
  let origin = 0;
  while (arr[origin] > 0) origin++;
  const runs = [];
  let runStart = null;
  for (let k = 0; k <= WEEK; k++) {
    const m = (origin + k) % WEEK;
    const v = k < WEEK && arr[m] > 0 ? 1 : 0;
    if (v === 1 && runStart === null) runStart = origin + k;
    if (v === 0 && runStart !== null) {
      // split runs longer than 24h into day-sized chunks
      for (let a = runStart; a < origin + k; a += 1440) {
        const b = Math.min(origin + k, a + 1440);
        runs.push({ day: Math.floor((a % WEEK) / 1440), start: a % 1440, end: b % 1440 });
      }
      runStart = null;
    }
  }
  const groups = new Map();
  for (const r of runs) {
    const k = `${r.start}-${r.end}`;
    if (!groups.has(k)) groups.set(k, { start: r.start, end: r.end, days: [] });
    groups.get(k).days.push(r.day);
  }
  let i = 0;
  return [...groups.values()].map(g => ({
    id: `r_m${i++}`, days: [...new Set(g.days)].sort((a, b) => a - b), start: formatMinutes(g.start), end: formatMinutes(g.end),
  }));
}

// ------------------------------------------------------------------ actions

const BLIND_TYPES = ['up', 'down', 'position', 'tilt'];

/** Intensity in % (1..100) or null = simple ON. */
function normLevel(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : null;
}

/** Blind action { type: up|down|position|tilt|none, value: 0..100 | null }. */
function normBlindAction(a, allowNone) {
  if (!a || typeof a !== 'object') return null;
  if (a.type === 'none') return allowNone ? { type: 'none', value: null } : null;
  if (!BLIND_TYPES.includes(a.type)) return null;
  if (a.type === 'up' || a.type === 'down') return { type: a.type, value: null };
  const n = Math.round(Number(a.value));
  return { type: a.type, value: Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 50 };
}

/** Blind plans are event based: action at the start of a period and (optionally) at its end. */
function blindEvents(plan) {
  const out = [];
  for (const p of (plan && plan.periods) || []) {
    const s = parseTime(p.start);
    const e = parseTime(p.end);
    for (const d of p.days || []) {
      if (!Number.isInteger(d) || d < 0 || d > 6) continue;
      const sa = normBlindAction(p.startAction, false);
      if (s !== null && sa) out.push({ wm: d * 1440 + s, action: { blind: sa.type, value: sa.value }, id: `${p.id}:s:${d}` });
      const ea = normBlindAction(p.endAction, true);
      if (e !== null && ea && ea.type !== 'none') {
        const len = e > s ? e - s : e - s + 1440;
        out.push({ wm: (d * 1440 + s + len) % WEEK, action: { blind: ea.type, value: ea.value }, id: `${p.id}:e:${d}` });
      }
    }
  }
  return out;
}

/** Desired action now: { action, key } (action null = nothing to do). */
function planState(plan, date, timeZone) {
  if (plan.kind !== 'blind') {
    const st = currentState(plan, date, timeZone);
    const period = st.slot > 0 ? plan.periods[st.slot - 1] : null;
    return { action: { on: st.on, level: period ? normLevel(period.level) : null }, key: st.key };
  }
  const now = getLocalTime(date, timeZone).weekMinute;
  const epochMinute = Math.floor(date.getTime() / 60000);
  let best = null;
  for (const ev of blindEvents(plan)) {
    const delta = (now - ev.wm + WEEK) % WEEK;
    if (!best || delta <= best.delta) best = { ev, delta }; // later event in the list wins on ties
  }
  if (!best) return { action: null, key: 'none' };
  return { action: best.ev.action, key: `${best.ev.id}@${epochMinute - best.delta}` };
}

/** Next change: { action, minutesUntil, at } or null. */
function planNext(plan, date, timeZone) {
  if (plan.kind !== 'blind') {
    const n = nextChange(plan, date, timeZone);
    if (!n) return null;
    const period = n.slot > 0 ? plan.periods[n.slot - 1] : null;
    return { action: { on: n.on, level: period ? normLevel(period.level) : null }, minutesUntil: n.minutesUntil, at: n.at };
  }
  const now = getLocalTime(date, timeZone).weekMinute;
  let best = null;
  for (const ev of blindEvents(plan)) {
    let delta = (ev.wm - now + WEEK) % WEEK;
    if (delta === 0) delta = WEEK;
    if (!best || delta < best.delta) best = { ev, delta };
  }
  if (!best) return null;
  const base = Math.floor(date.getTime() / 60000) * 60000;
  return { action: best.ev.action, minutesUntil: best.delta, at: new Date(base + best.delta * 60000) };
}

/** Short label for history / status, in French ('fr') or English (any other language). */
function actionLabel(a, lang = 'fr') {
  if (!a) return '—';
  if (a.blind) {
    if (lang !== 'fr') {
      return { up: 'Up', down: 'Down', position: a.value === 0 ? 'Open 0 % (closed)' : `Open ${a.value} %`, tilt: `Slats ${a.value} %` }[a.blind];
    }
    return { up: 'Haut', down: 'Bas', position: a.value === 0 ? 'Ouverture 0 % (fermé)' : `Ouverture ${a.value} %`, tilt: `Lames ${a.value} %` }[a.blind];
  }
  if (!a.on) return 'OFF';
  return a.level ? `ON ${a.level} %` : 'ON';
}

/** "Active" flag used for the green dot / trigger token. */
function actionIsOn(a) {
  if (!a) return false;
  if (a.blind) return a.blind !== 'down' && !(a.blind === 'position' && a.value === 0);
  return !!a.on;
}

/** Sanitise a plan list (from settings page or older versions). */
function normalizePlans(plans) {
  if (!Array.isArray(plans)) return [];
  return plans
    .filter(p => p && typeof p === 'object' && p.id)
    .map(p => {
      let periods = Array.isArray(p.periods) ? p.periods : entriesToPeriods(p.entries);
      periods = periods
        .filter(r => r && r.id)
        .map(r => ({
          id: String(r.id),
          days: Array.isArray(r.days)
            ? [...new Set(r.days.map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b)
            : [],
          start: formatMinutes(parseTime(r.start) ?? 0),
          end: formatMinutes(parseTime(r.end) ?? 0),
          level: normLevel(r.level),
          startAction: normBlindAction(r.startAction, false) || { type: 'up', value: null },
          endAction: normBlindAction(r.endAction, true) || { type: 'none', value: null },
        }));
      return {
        id: String(p.id),
        name: String(p.name || 'Programme'),
        kind: p.kind === 'blind' ? 'blind' : 'switch',
        enabled: p.enabled !== false,
        applyOnStart: p.applyOnStart !== false,
        notify: !!p.notify,
        invert: !!p.invert, // blinds whose scale is reversed (0 % = open)
        season: normSeason(p.season), // null = all year
        away: normAway(p.away, p.kind === 'blind'), // behaviour when nobody is home
        // 2.0 : applications compagnons UserPlan / SeasonPlan, changements hors GlobalScheduler
        occupants: ctx.normOccupants(p.occupants, p.kind === 'blind'),
        seasonSource: ctx.normSeasonSource(p.seasonSource), // null = dates fixes (season)
        heat: ctx.normHeat(p.heat),
        weather: ctx.normWeather(p.weather, p.kind === 'blind'),
        external: ['reapply', 'delay'].includes(p.external) ? p.external : 'respect',
        // 2.1 : délai (minutes) avant que le programme reprenne la main après un changement manuel
        externalDelay: normDelay(p.externalDelay),
        devices: Array.isArray(p.devices) ? p.devices.map(String) : [],
        periods,
      };
    });
}

/** Délai de reprise en minutes : entier de 1 à 1440 (24 h), 60 par défaut. */
function normDelay(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1) return 60;
  return Math.min(n, 1440);
}

module.exports = {
  normDelay,
  WEEK, parseTime, formatMinutes, getLocalTime, weekArray, currentState, nextChange,
  entriesToPeriods, arrayToPeriods, normalizePlans,
  getLocalDate, parseMonthDay, inSeason, normSeason, normAway, awayAction,
  SEASON_KEYS, DEFAULT_SEASONS, normSeasons, resolveSeason,
  normLevel, normBlindAction, blindEvents, planState, planNext, actionLabel, actionIsOn,
};
