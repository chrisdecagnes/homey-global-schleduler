'use strict';

const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/context');
const { normalizePlans } = require('../lib/schedule');
const { findConflicts } = require('../lib/flows');

const users = [
  { id: 'a', name: 'Alice', telework: true, present: true, asleep: false, holiday: false },
  { id: 'b', name: 'Bob', telework: false, present: false, asleep: false, holiday: true },
];

test('occupants: any / all / named users', () => {
  const o = C.normOccupants({ enabled: true, state: 'telework' }, false);
  assert.strictEqual(C.occupantsMet(o, users), true);
  assert.strictEqual(C.occupantsMet({ ...o, match: 'all' }, users), false);
  assert.strictEqual(C.occupantsMet({ ...o, users: ['b'] }, users), false);
  assert.strictEqual(C.occupantsMet({ ...o, state: 'away', users: ['b'] }, users), true);
  assert.strictEqual(C.occupantsMet({ ...o, state: 'awake', users: ['a'] }, users), true);
  assert.strictEqual(C.occupantsMet({ ...o, state: 'holiday' }, users), true);
});

test('occupants: UserPlan missing or disabled option → no constraint', () => {
  const o = C.normOccupants({ enabled: true, state: 'telework' }, false);
  assert.strictEqual(C.occupantsMet(o, null), null);
  assert.strictEqual(C.occupantsMet({ ...o, users: ['zz'] }, users), null);
  assert.strictEqual(C.occupantsMet(C.normOccupants(null), users), true);
  assert.deepStrictEqual(C.occupantsAction({ occupants: o }), { on: false, level: null });
  assert.deepStrictEqual(C.occupantsAction({ occupants: C.normOccupants({ enabled: true, action: 'up' }, true) }), { blind: 'up', value: null });
});

test('season source + heatwave', () => {
  const plan = { seasonSource: C.normSeasonSource({ source: 'seasonplan', seasons: ['ete', 'xx'] }), heat: 'any' };
  assert.deepStrictEqual(plan.seasonSource, { source: 'seasonplan', seasons: ['ete'] });
  const dates = k => k === 'hiver';
  assert.strictEqual(C.contextSeasonOk(plan, { season: 'ete' }, dates).ok, true);
  assert.strictEqual(C.contextSeasonOk(plan, { season: 'automne' }, dates).ok, false);
  assert.strictEqual(C.contextSeasonOk(plan, { season: null }, dates).ok, false); // repli sur les dates : hiver
  assert.deepStrictEqual(C.contextSeasonOk({ heat: 'only' }, { heatwave: false }, dates), { ok: false, why: 'heat' });
  assert.strictEqual(C.contextSeasonOk({ heat: 'only' }, { heatwave: true }, dates).ok, true);
  assert.strictEqual(C.contextSeasonOk({ heat: 'never' }, { heatwave: true }, dates).ok, false);
  assert.strictEqual(C.contextSeasonOk({ heat: 'never' }, { heatwave: null }, dates).ok, true);
  assert.strictEqual(C.mapSeason('summer'), 'ete');
});

test('weather alerts: phenomenon, level, lead time', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const h = 3600000;
  const alerts = [
    { id: 'fc-wind', phenomenon: 'wind', level: 'info', begin: now + 20 * 60000, end: now + 2 * h },
    { id: 'mf-rain', phenomenon: 'rain', level: 'orange', begin: now - h, end: now + h },
    { id: 'old', phenomenon: 'wind', level: 'red', begin: now - 3 * h, end: now - h },
  ];
  const plan = { weather: C.normWeather({ enabled: true, phenomena: ['wind'], level: 'any', lead: 30 }, true) };
  assert.strictEqual(C.weatherAlert(plan, alerts, now).id, 'fc-wind');
  assert.strictEqual(C.weatherAlert({ weather: { ...plan.weather, lead: 10 } }, alerts, now), null);
  assert.strictEqual(C.weatherAlert({ weather: { ...plan.weather, level: 'yellow' } }, alerts, now), null);
  const rain = { weather: C.normWeather({ enabled: true, phenomena: ['rain', 'wind'], level: 'yellow', lead: 0 }, false) };
  assert.strictEqual(C.weatherAlert(rain, alerts, now).id, 'mf-rain');
  assert.deepStrictEqual(C.weatherAction(plan), { blind: 'up', value: null });
  assert.deepStrictEqual(C.weatherAction(rain), { on: false, level: null });
  assert.strictEqual(C.weatherAlert(plan, null, now), null);
});

test('reading UserPlan / SeasonPlan devices', () => {
  const cap = v => ({ value: v });
  const devices = {
    u1: { id: 'u1', name: 'Zoé', capabilities: ['userplan_present', 'userplan_telework', 'userplan_asleep', 'userplan_holiday'],
      capabilitiesObj: { userplan_present: cap(false), userplan_telework: cap(false), userplan_asleep: cap(false), userplan_holiday: cap(true) } },
    s1: { id: 's1', name: 'Saison', capabilities: ['seasonplan_season', 'seasonplan_heatwave'],
      capabilitiesObj: { seasonplan_season: cap('summer'), seasonplan_heatwave: cap(true) } },
    x: { id: 'x', name: 'Lampe', capabilities: ['onoff'] },
  };
  assert.deepStrictEqual(C.readUserPlanDevices(devices), [{ id: 'u1', name: 'Zoé', telework: false, present: false, asleep: false, holiday: true }]);
  assert.deepStrictEqual(C.readSeasonPlanDevice(devices), { season: 'ete', heatwave: true, device: 'Saison' });
  assert.strictEqual(C.readUserPlanDevices({ x: devices.x }), null);
  assert.strictEqual(C.readSeasonPlanDevice({}), null);
});

test('normalizePlans keeps the 2.0 fields with safe defaults', () => {
  const [p, q] = normalizePlans([
    { id: 'p1', kind: 'blind', periods: [], weather: { enabled: true, phenomena: ['wind', 'bad'], lead: 999, action: 'off' }, external: 'reapply' },
    { id: 'p2', periods: [], occupants: { enabled: true, users: ['a', 'a'], state: 'bad', action: 'up' }, heat: 'only' },
  ]);
  assert.deepStrictEqual(p.weather, { enabled: true, phenomena: ['wind'], level: 'any', lead: 360, action: 'up' });
  assert.strictEqual(p.external, 'reapply');
  assert.deepStrictEqual(q.occupants, { enabled: true, users: ['a'], state: 'present', match: 'any', action: 'off' });
  assert.strictEqual(q.heat, 'only');
  assert.strictEqual(q.seasonSource, null);
  assert.strictEqual(q.external, 'respect');
});

test('Flow conflicts on scheduled devices', () => {
  const controlled = new Map([['d1', { name: 'Chauffe-eau', plans: ['Eau chaude'] }]]);
  const flows = { f1: { id: 'f1', name: 'Vieux Flow', enabled: true, actions: [{ id: 'homey:device:d1:off' }] },
    f2: { id: 'f2', name: 'Inactif', enabled: false, actions: [{ id: 'homey:device:d1:on' }] } };
  const adv = { a1: { id: 'a1', name: 'Avancé', cards: { c: { type: 'action', ownerUri: 'homey:device:d1', id: 'on' } } } };
  const out = findConflicts(flows, adv, controlled);
  assert.deepStrictEqual(out.map(f => f.name), ['Avancé', 'Vieux Flow']);
  assert.deepStrictEqual(out[1].devices[0].plans, ['Eau chaude']);
});
