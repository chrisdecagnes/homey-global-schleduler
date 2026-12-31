'use strict';

/* 2.2 : minuteries (reprise de HeatingSdb), avec un faux Homey. */
const test = require('node:test');
const assert = require('node:assert');
const { makeWorld, loadApp } = require('./helpers');
const { clampDuration, normalizeTimers } = require('../lib/timers');

const allWeek = [0, 1, 2, 3, 4, 5, 6];
const settle = () => new Promise(r => setImmediate(r));

/** Timeout de fin de minuterie (le plus long en attente, proche de `minutes`). */
function endTimeout(w, minutes) {
  return w.timers.find(t => Math.abs(t.ms - minutes * 60000) < 5000);
}

async function world(opts = {}) {
  const w = makeWorld();
  w.echo = true;
  w.addDevice('rad', 'NanoSwitch HeatingSdb', ['onoff'], { onoff: !!opts.on });
  w.addDevice('lamp', 'Lampe', ['onoff', 'dim'], { onoff: false });
  w.store.timers = opts.timers || [{ deviceId: 'rad', enabled: true, duration: 30 }];
  if (opts.ends) w.store.timer_ends = opts.ends;
  if (opts.plans) w.store.plans = opts.plans;
  const app = loadApp(w);
  await app.onInit();
  await app.queue;
  await settle();
  return { w, app };
}

test('helpers: duration rounded to 5 min between 5 and 180, duplicates removed', () => {
  assert.strictEqual(clampDuration(0), 30);
  assert.strictEqual(clampDuration(2), 5);
  assert.strictEqual(clampDuration(47), 45);
  assert.strictEqual(clampDuration(999), 180);
  const l = normalizeTimers([{ deviceId: 'a', duration: 12 }, { deviceId: 'a' }, { deviceId: '' }, null, { deviceId: 'b', enabled: false }]);
  assert.deepStrictEqual(l, [{ deviceId: 'a', enabled: true, duration: 10 }, { deviceId: 'b', enabled: false, duration: 30 }]);
});

test('wall switch ON starts the timer, the device is switched off at the end', async () => {
  const { w, app } = await world();
  w.fire('rad', 'onoff', true); // interrupteur mural
  await settle();
  const end = app.timers.endOf('rad');
  assert.ok(end && Math.abs(end - Date.now() - 30 * 60000) < 2000);
  assert.ok(w.triggered.some(x => x.id === 'timer_started' && x.state.deviceId === 'rad' && x.tokens.duration === 30));
  const t = endTimeout(w, 30);
  assert.ok(t, 'timeout de fin programmé');
  w.sent.length = 0;
  t.fn();
  await settle();
  assert.deepStrictEqual(w.sent, ['NanoSwitch HeatingSdb.onoff=false']);
  assert.strictEqual(app.timers.endOf('rad'), null);
  assert.ok(w.triggered.some(x => x.id === 'timer_finished'));
  assert.ok(w.store.history.some(h => h.reason === 'timer_end' && h.ok));
});

test('timer mode off: nothing happens; manual OFF cancels a running timer', async () => {
  const { w, app } = await world({ timers: [{ deviceId: 'rad', enabled: false, duration: 30 }] });
  w.fire('rad', 'onoff', true);
  await settle();
  assert.strictEqual(app.timers.endOf('rad'), null);
  await app.timers.setMode('rad', true); // mode réactivé alors qu'il est allumé : le décompte part
  assert.ok(app.timers.isRunning('rad'));
  w.fire('rad', 'onoff', false);
  await settle();
  assert.strictEqual(app.timers.endOf('rad'), null);
});

test('widget: on, new duration restarts the countdown, off', async () => {
  const { w, app } = await world();
  let st = await app.setTimerState({ deviceId: 'rad', onoff: true });
  assert.strictEqual(st.onoff, true);
  assert.ok(st.timerEnd);
  assert.deepStrictEqual(w.sent, ['NanoSwitch HeatingSdb.onoff=true']);
  st = await app.setTimerState({ deviceId: 'rad', duration: 61 });
  assert.strictEqual(st.duration, 60);
  assert.ok(Math.abs(app.timers.endOf('rad') - Date.now() - 60 * 60000) < 2000);
  st = await app.setTimerState({ deviceId: 'rad', onoff: false });
  assert.strictEqual(st.onoff, false);
  assert.strictEqual(app.timers.endOf('rad'), null);
});

test('widget on a device without timer creates it; a blind-less device without onoff is refused', async () => {
  const { w, app } = await world({ timers: [] });
  const st = await app.timerState('lamp');
  assert.strictEqual(st.configured, true);
  assert.deepStrictEqual(app.timers.list(), [{ deviceId: 'lamp', enabled: true, duration: 30 }]);
  w.addDevice('store', 'Store', ['windowcoverings_state']);
  await assert.rejects(() => app.timerState('store'));
});

test('Flow « turn on for » ignores timer mode and keeps the saved duration', async () => {
  const { w, app } = await world({ timers: [{ deviceId: 'rad', enabled: false, duration: 45 }] });
  await app.timers.turnOnFor('rad', 10);
  assert.deepStrictEqual(w.sent, ['NanoSwitch HeatingSdb.onoff=true']);
  assert.ok(endTimeout(w, 10));
  assert.strictEqual(app.timers.get('rad').duration, 45);
});

test('restart: expired timer switches off, device found ON starts a timer', async () => {
  let r = await world({ on: true, ends: { rad: Date.now() - 60000 } });
  assert.deepStrictEqual(r.w.sent, ['NanoSwitch HeatingSdb.onoff=false']);
  assert.strictEqual(r.app.timers.endOf('rad'), null);
  r = await world({ on: true });
  assert.ok(r.app.timers.isRunning('rad'));
  assert.deepStrictEqual(r.w.sent, []);
  r = await world({ on: true, ends: { rad: Date.now() + 5 * 60000 } });
  assert.ok(endTimeout(r.w, 5), 'décompte repris');
});

test('timer wins over a schedule: off at the end, no « changed outside schedule », no reapply', async () => {
  const plans = [{ id: 'p', name: 'Radiateur matin', enabled: true, devices: ['rad'], external: 'reapply',
    periods: [{ id: 'r', days: allWeek, start: '00:00', end: '00:00' }] }];
  const { w, app } = await world({ plans });
  await settle();
  assert.ok(w.sent.includes('NanoSwitch HeatingSdb.onoff=true'), w.sent.join()); // le programme allume
  assert.ok(app.timers.isRunning('rad'), 'le programme a allumé : la minuterie part');
  w.sent.length = 0;
  endTimeout(w, 30).fn();
  await settle();
  assert.deepStrictEqual(w.sent, ['NanoSwitch HeatingSdb.onoff=false']);
  // l'écho de l'extinction ne compte pas comme un changement hors programme
  await new Promise(r => setTimeout(r, 10));
  w.devices.rad.capabilitiesObj.onoff = { value: false };
  app.onCapability('rad', 'onoff', false);
  assert.ok(!(w.store.history || []).some(h => h.kind === 'external'), JSON.stringify(w.store.history));
  assert.ok(!w.timers.some(t => t.ms === 30000), 'pas de remise en état');
  // le tick suivant ne rallume pas (le programme reprend la main à son prochain changement)
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, []);
});

test('remove a timer: countdown and settings cleared; status lists timers', async () => {
  const { w, app } = await world();
  await app.setTimerState({ deviceId: 'rad', onoff: true });
  let st = await app.apiGetStatus();
  assert.strictEqual(st.timers.length, 1);
  assert.match(st.timers[0].endTime, /^\d\d:\d\d$/);
  await app.removeTimer('rad');
  assert.deepStrictEqual(app.timers.list(), []);
  assert.deepStrictEqual(w.store.timer_ends, {});
  st = await app.apiGetStatus();
  assert.deepStrictEqual(st.timers, []);
});

test('settings page: « add a timer » with only the device creates it', async () => {
  const { app } = await world({ timers: [] });
  const st = await app.setTimerState({ deviceId: 'rad' });
  assert.strictEqual(st.configured, true);
  assert.strictEqual((await app.apiGetStatus()).timers.length, 1);
});
