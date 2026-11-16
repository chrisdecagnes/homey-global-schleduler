'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/schedule');

const TZ = 'Europe/Paris';
const at = iso => new Date(iso); // 2026-11-16 is a Monday, Paris = UTC+1 in November
const plan = {
  id: 'p1', devices: ['d1'],
  periods: [
    { id: 'a', days: [0, 1, 2, 3, 4], start: '06:00', end: '08:30' },
    { id: 'b', days: [5, 6], start: '22:00', end: '02:00' }, // crosses midnight
  ],
};

test('local time Paris winter/summer', () => {
  assert.deepStrictEqual(S.getLocalTime(at('2026-11-16T05:00:00Z'), TZ).weekMinute, 360);
  assert.deepStrictEqual(S.getLocalTime(at('2026-07-06T04:00:00Z'), TZ).weekMinute, 360);
});

test('ON inside a period, OFF outside', () => {
  assert.strictEqual(S.currentState(plan, at('2026-11-16T05:10:00Z'), TZ).on, true);   // lun 06:10
  assert.strictEqual(S.currentState(plan, at('2026-11-16T07:30:00Z'), TZ).on, false);  // lun 08:30 = fin
  assert.strictEqual(S.currentState(plan, at('2026-11-16T04:59:00Z'), TZ).on, false);  // lun 05:59
});

test('midnight crossing: Sunday 22:00 -> Monday 02:00 and Saturday night', () => {
  assert.strictEqual(S.currentState(plan, at('2026-11-16T00:30:00Z'), TZ).on, true);   // lun 01:30 (from dim)
  assert.strictEqual(S.currentState(plan, at('2026-11-22T00:30:00Z'), TZ).on, true);   // dim 01:30 (from sam)
  assert.strictEqual(S.currentState(plan, at('2026-11-16T01:00:00Z'), TZ).on, false);  // lun 02:00
});

test('key stable during a state and changes at transition', () => {
  const k1 = S.currentState(plan, at('2026-11-16T05:01:00Z'), TZ).key;
  const k2 = S.currentState(plan, at('2026-11-16T07:00:00Z'), TZ).key;
  const k3 = S.currentState(plan, at('2026-11-16T07:31:00Z'), TZ).key;
  assert.strictEqual(k1, k2);
  assert.notStrictEqual(k1, k3);
});

test('nextChange', () => {
  const n = S.nextChange(plan, at('2026-11-20T08:00:00Z'), TZ); // ven 09:00
  assert.strictEqual(n.on, true);
  assert.strictEqual(n.minutesUntil, 37 * 60); // sam 22:00
});

test('constant plans', () => {
  assert.strictEqual(S.currentState({ periods: [] }, new Date(), TZ).key, 'const:0');
  const all = { periods: [{ id: 'x', days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' }] };
  assert.deepStrictEqual([S.currentState(all, new Date(), TZ).on, S.nextChange(all, new Date(), TZ)], [true, null]);
});

test('overlapping periods are merged', () => {
  const p = { periods: [{ id: 'a', days: [0], start: '06:00', end: '10:00' }, { id: 'b', days: [0], start: '08:00', end: '09:00' }] };
  assert.strictEqual(S.currentState(p, at('2026-11-16T08:30:00Z'), TZ).on, true); // lun 09:30
});

test('v1 entries migrate to periods', () => {
  const periods = S.entriesToPeriods([
    { id: 'on1', days: [0, 1, 2, 3, 4], time: '06:00', action: 'on' },
    { id: 'off1', days: [0, 1, 2, 3, 4], time: '08:30', action: 'off' },
    { id: 'on2', days: [5, 6], time: '22:00', action: 'on' },
    { id: 'off2', days: [6, 0], time: '02:00', action: 'off' },
  ]);
  const migrated = { periods };
  for (let m = 0; m < S.WEEK; m += 15) {
    const d = new Date(Date.UTC(2026, 10, 15, 23, 0) + m * 60000); // lun 00:00 Paris
    assert.strictEqual(S.currentState(migrated, d, TZ).on, S.currentState(plan, d, TZ).on, `minute ${m}`);
  }
  const n = S.normalizePlans([{ id: 'p', entries: [{ id: 'e', days: [0], time: '07:00', action: 'on' }, { id: 'f', days: [0], time: '08:00', action: 'off' }] }]);
  assert.deepStrictEqual(n[0].periods.map(r => [r.days, r.start, r.end]), [[[0], '07:00', '08:00']]);
});

test('normalize sanitises', () => {
  assert.deepStrictEqual(S.normalizePlans('junk'), []);
  const n = S.normalizePlans([{ id: 'a', periods: [{ id: 'r', days: [3, 3, 9, '1'], start: '7:5', end: '08:00' }] }]);
  assert.deepStrictEqual(n[0].periods[0].days, [1, 3]);
  assert.strictEqual(n[0].enabled, true);
});

test('switch with intensity: level of the active period', () => {
  const p = S.normalizePlans([{ id: 'l', periods: [
    { id: 'a', days: [0], start: '06:00', end: '10:00', level: 40 },
    { id: 'b', days: [0], start: '08:00', end: '09:00', level: 100 }] }])[0];
  assert.deepStrictEqual(S.planState(p, at('2026-11-16T05:30:00Z'), TZ).action, { on: true, level: 40 });   // 06:30
  assert.deepStrictEqual(S.planState(p, at('2026-11-16T07:30:00Z'), TZ).action, { on: true, level: 100 });  // 08:30
  assert.deepStrictEqual(S.planState(p, at('2026-11-16T08:30:00Z'), TZ).action, { on: true, level: 40 });   // 09:30
  assert.deepStrictEqual(S.planState(p, at('2026-11-16T09:30:00Z'), TZ).action, { on: false, level: null }); // 10:30
  assert.strictEqual(S.actionLabel({ on: true, level: 40 }), 'ON 40 %');
});

test('blind: start and end actions, none at end, labels', () => {
  const p = S.normalizePlans([{ id: 'b', kind: 'blind', periods: [
    { id: 'm', days: [0, 1, 2, 3, 4], start: '07:30', end: '21:00', startAction: { type: 'up' }, endAction: { type: 'down' } },
    { id: 'n', days: [5], start: '14:00', end: '16:00', startAction: { type: 'position', value: 30 }, endAction: { type: 'none' } },
    { id: 't', days: [6], start: '12:00', end: '13:00', startAction: { type: 'tilt', value: 45 }, endAction: { type: 'position', value: 100 } }] }])[0];
  const st = d => S.planState(p, at(d), TZ).action;
  assert.deepStrictEqual(st('2026-11-16T07:00:00Z'), { blind: 'up', value: null });       // lun 08:00
  assert.deepStrictEqual(st('2026-11-16T20:30:00Z'), { blind: 'down', value: null });     // lun 21:30
  assert.deepStrictEqual(st('2026-11-21T14:00:00Z'), { blind: 'position', value: 30 });   // sam 15:00
  assert.deepStrictEqual(st('2026-11-21T20:00:00Z'), { blind: 'position', value: 30 });   // sam 21:00 (no end action)
  assert.deepStrictEqual(st('2026-11-22T11:30:00Z'), { blind: 'tilt', value: 45 });       // dim 12:30
  assert.deepStrictEqual(st('2026-11-22T12:30:00Z'), { blind: 'position', value: 100 });  // dim 13:30
  const n = S.planNext(p, at('2026-11-16T07:00:00Z'), TZ);
  assert.deepStrictEqual([n.action.blind, n.minutesUntil], ['down', 13 * 60]);
  assert.strictEqual(S.actionLabel({ blind: 'position', value: 30 }), 'Ouverture 30 %');
  assert.strictEqual(S.actionLabel({ blind: 'tilt', value: 45 }), 'Lames 45 %');
  assert.strictEqual(S.actionLabel({ blind: 'position', value: 0 }), 'Ouverture 0 % (fermé)');
  assert.strictEqual(S.actionLabel({ blind: 'position', value: 100 }), 'Ouverture 100 %');
  // keys: a single weekly event must still fire every week
  const one = S.normalizePlans([{ id: 'o', kind: 'blind', periods: [{ id: 'x', days: [0], start: '08:00', end: '09:00', startAction: { type: 'up' }, endAction: { type: 'none' } }] }])[0];
  assert.notStrictEqual(S.planState(one, at('2026-11-16T08:00:00Z'), TZ).key, S.planState(one, at('2026-11-23T08:00:00Z'), TZ).key);
});

test('seasons: inclusive range, new-year wrap, invalid = all year', () => {
  const summer = { season: { from: '06-01', to: '09-30' } };
  const winter = { season: { from: '11-01', to: '03-31' } };
  assert.strictEqual(S.inSeason(summer, at('2026-07-14T10:00:00Z'), TZ), true);
  assert.strictEqual(S.inSeason(summer, at('2026-05-31T21:30:00Z'), TZ), false); // 31/05 23:30 Paris
  assert.strictEqual(S.inSeason(summer, at('2026-05-31T22:30:00Z'), TZ), true);  // 01/06 00:30 Paris
  assert.strictEqual(S.inSeason(summer, at('2026-09-30T20:00:00Z'), TZ), true);
  assert.strictEqual(S.inSeason(winter, at('2026-12-25T10:00:00Z'), TZ), true);
  assert.strictEqual(S.inSeason(winter, at('2027-02-10T10:00:00Z'), TZ), true);
  assert.strictEqual(S.inSeason(winter, at('2026-07-14T10:00:00Z'), TZ), false);
  assert.strictEqual(S.inSeason({ season: null }, new Date(), TZ), true);
  assert.deepStrictEqual(S.normalizePlans([{ id: 'a', season: { from: '6-1', to: '09-30' } }])[0].season, { from: '06-01', to: '09-30' });
  assert.strictEqual(S.normalizePlans([{ id: 'a', season: { from: '13-01', to: '09-30' } }])[0].season, null);
});
