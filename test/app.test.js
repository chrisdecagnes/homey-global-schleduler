'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const EventEmitter = require('events');

// Resolve 'homey' and 'homey-api' to the mocks
const mocks = path.join(__dirname, 'mocks');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === 'homey' || req === 'homey-api') return path.join(mocks, `${req}.js`);
  return origResolve.call(this, req, ...rest);
};
const apiState = require('homey-api').__state;
const LOCALES = { fr: require('../locales/fr.json'), en: require('../locales/en.json') };
// Same behaviour as homey.__(): 'a.b' key looked up in locales/<lang>.json, __token__ replaced
const translate = lang => (key, tokens = {}) => {
  const v = key.split('.').reduce((o, k) => (o ? o[k] : undefined), LOCALES[lang]);
  return typeof v === 'string' ? v.replace(/__(\w+)__/g, (m, k) => (tokens[k] !== undefined ? tokens[k] : m)) : key;
};
const App = require('../app');

function makeHomey(settings, lang = 'fr') {
  const s = new EventEmitter();
  s.store = { ...settings };
  s.get = k => s.store[k];
  s.set = (k, v) => { s.store[k] = v; s.emit('set', k); };
  const cards = {};
  const card = id => (cards[id] = cards[id] || {
    id, registerRunListener(fn) { this.run = fn; return this; },
    registerArgumentAutocompleteListener(n, fn) { this.ac = fn; return this; },
    triggered: [], async trigger(t) { this.triggered.push(t); },
  });
  return {
    settings: s, cards,
    clock: { getTimezone: () => 'Europe/Paris' },
    flow: { getTriggerCard: card, getActionCard: card, getConditionCard: card },
    notifications: { async createNotification() {} },
    __: translate(lang),
    i18n: { getLanguage: () => lang },
    dashboards: { getWidget: () => ({ registerSettingAutocompleteListener() {} }) },
    api: { events: [], realtime(e, d) { this.events.push(e); } },
    setTimeout: (fn, ms) => { if (ms < 1000) fn(); return 1; }, clearTimeout() {},
  };
}

async function makeApp(plans, pause, lang = 'fr') {
  apiState.calls.length = 0;
  apiState.devices = {
    d1: { id: 'd1', name: 'Chauffe-eau', zone: 'z1', capabilities: ['onoff'], capabilitiesObj: { onoff: { value: false } } },
    d2: { id: 'd2', name: 'Capteur', zone: 'z1', capabilities: ['measure_temperature'] },
    lamp: { id: 'lamp', name: 'Lampe', zone: 'z1', capabilities: ['onoff', 'dim'] },
    blind: { id: 'blind', name: 'Store salon', zone: 'z1', capabilities: ['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_tilt_set'] },
    shutter: { id: 'shutter', name: 'Volet', zone: 'z1', class: 'windowcoverings', capabilities: ['windowcoverings_set'] },
    fibaro: { id: 'fibaro', name: 'Store Fibaro', zone: 'z1', class: 'blinds', capabilities: ['windowcoverings_state', 'dim', 'measure_power'] },
    fibaro2: { id: 'fibaro2', name: 'Volet Fibaro', zone: 'z1', class: 'windowcoverings', capabilities: ['onoff', 'dim'] },
    rts: { id: 'rts', name: 'Volet RTS', zone: 'z1', class: 'windowcoverings', capabilities: ['windowcoverings_closed'] },
  };
  const app = new App();
  app.homey = makeHomey({ plans, pause }, lang);
  app.homey.app = app;
  await app.onInit();
  return app;
}

const allDays = [0, 1, 2, 3, 4, 5, 6];
const alwaysPlan = (action, extra = {}) => ({
  id: 'p1', name: 'Chauffe-eau', enabled: true, devices: ['d1'], applyOnStart: true,
  periods: action === 'on' ? [{ id: 'r1', days: allDays, start: '00:00', end: '00:00' }] : [], ...extra,
});

test('applies current state on start', async () => {
  await makeApp([alwaysPlan('on')]);
  assert.deepStrictEqual(apiState.calls, [{ deviceId: 'd1', capabilityId: 'onoff', value: true }]);
});

test('no catch-up when applyOnStart=false, and no re-apply on tick', async () => {
  const app = await makeApp([alwaysPlan('on', { applyOnStart: false })]);
  assert.strictEqual(apiState.calls.length, 0);
  await app.tick();
  assert.strictEqual(apiState.calls.length, 0);
});

test('tick does not repeat the same event (manual override kept)', async () => {
  const app = await makeApp([alwaysPlan('on')]);
  await app.serial(() => app.tick()); await app.serial(() => app.tick());
  assert.strictEqual(apiState.calls.length, 1);
});

test('editing a plan applies it immediately; trigger card fired', async () => {
  const app = await makeApp([alwaysPlan('on')]);
  app.homey.settings.set('plans', [alwaysPlan('off')]);
  await app.queue; await app.queue;
  assert.deepStrictEqual(apiState.calls.at(-1), { deviceId: 'd1', capabilityId: 'onoff', value: false });
  assert.strictEqual(app.homey.cards.plan_switched.triggered.length, 2);
});

test('pause blocks, resume re-applies', async () => {
  const app = await makeApp([alwaysPlan('on')], { paused: true, until: null });
  assert.strictEqual(apiState.calls.length, 0);
  assert.strictEqual(await app.homey.cards.scheduler_paused.run(), true);
  await app.homey.cards.resume_scheduler.run();
  await app.queue; await app.queue;
  assert.strictEqual(apiState.calls.length, 1);
});

test('expired timed pause resumes on tick', async () => {
  const app = await makeApp([alwaysPlan('on')], { paused: true, until: new Date(Date.now() - 1000).toISOString() });
  await app.tick();
  await app.queue; await app.queue;
  assert.strictEqual(app.homey.settings.get('pause').paused, false);
  assert.ok(apiState.calls.length >= 1);
});

test('flow: disable/enable plan + condition + autocomplete', async () => {
  const app = await makeApp([alwaysPlan('on')]);
  const ac = await app.homey.cards.enable_plan.ac('chauf');
  assert.strictEqual(ac[0].id, 'p1');
  await app.homey.cards.disable_plan.run({ plan: { id: 'p1' } });
  assert.strictEqual(await app.homey.cards.plan_enabled.run({ plan: { id: 'p1' } }), false);
  await app.homey.cards.enable_plan.run({ plan: { id: 'p1' } });
  assert.strictEqual(await app.homey.cards.plan_enabled.run({ plan: { id: 'p1' } }), true);
});

test('api: devices list only onoff, status works, missing device tolerated', async () => {
  const app = await makeApp([alwaysPlan('on', { devices: ['d1', 'ghost'] })]);
  const devs = await app.apiGetDevices();
  assert.deepStrictEqual(devs.map(d => d.id).sort(), ['blind', 'd1', 'fibaro', 'fibaro2', 'lamp', 'rts', 'shutter']);
  assert.deepStrictEqual(devs.find(d => d.id === 'blind').caps, { onoff: false, dim: false, blind: true, position: true, tilt: true, cover: null });
  assert.deepStrictEqual(devs.find(d => d.id === 'fibaro').caps, { onoff: false, dim: true, blind: true, position: true, tilt: false, cover: 'blinds' });
  assert.deepStrictEqual(devs.find(d => d.id === 'fibaro2').caps, { onoff: true, dim: true, blind: true, position: true, tilt: false, cover: 'windowcoverings' });
  assert.deepStrictEqual(devs.find(d => d.id === 'lamp').caps.blind, false);
  assert.deepStrictEqual(devs.find(d => d.id === 'rts').caps, { onoff: false, dim: false, blind: true, position: false, tilt: false, cover: 'windowcoverings' });
  assert.strictEqual(devs[0].zone, 'Salle de bain');
  const st = await app.apiGetStatus();
  assert.strictEqual(st.plans[0].on, true);
  assert.strictEqual(st.plans[0].next, null);
  assert.ok(st.history.some(h => !h.ok && h.device === 'Chauffe-eau'), 'missing device logged as error');
});

test('test endpoint switches ON and logs; v1 plans migrated at start', async () => {
  const app = await makeApp([{ id: 'old', name: 'Old', devices: ['d1'],
    entries: [{ id: 'e', days: allDays, time: '00:00', action: 'on' }] }]);
  assert.ok(Array.isArray(app.homey.settings.get('plans')[0].periods));
  apiState.calls.length = 0;
  const r = await app.apiTestDevice({ deviceId: 'd1', on: true });
  assert.deepStrictEqual([r.ok, apiState.calls[0].value], [true, true]);
  const bad = await app.apiTestDevice({ deviceId: 'd2', on: true });
  assert.strictEqual(bad.ok, false);
});

test('simulated week: device switched ON and OFF exactly at the scheduled minutes', async () => {
  const plan = { id: 'w', name: 'Chauffe-eau', enabled: true, devices: ['d1'], applyOnStart: false,
    periods: [{ id: 'a', days: [0, 1, 2, 3, 4], start: '05:30', end: '07:30' }, { id: 'b', days: [5, 6], start: '22:00', end: '02:00' }] };
  const app = await makeApp([plan]);
  const start = Date.UTC(2026, 10, 15, 23, 0); // Monday 00:00 Paris
  const switches = [];
  for (let m = 0; m < 7 * 1440; m++) {
    const before = apiState.calls.length;
    await app.tick(new Date(start + m * 60000 + 500));
    if (apiState.calls.length > before) switches.push(`${Math.floor(m / 1440)} ${String(Math.floor(m % 1440 / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} ${apiState.calls.at(-1).value ? 'ON' : 'OFF'}`);
  }
  assert.deepStrictEqual(switches, [
    '0 00:00 ON', '0 02:00 OFF', // first tick: state of Sunday-night period
    '0 05:30 ON', '0 07:30 OFF', '1 05:30 ON', '1 07:30 OFF', '2 05:30 ON', '2 07:30 OFF',
    '3 05:30 ON', '3 07:30 OFF', '4 05:30 ON', '4 07:30 OFF', '5 22:00 ON', '6 02:00 OFF', '6 22:00 ON',
  ]);
});

test('device commands: dim, blinds up/down/position/tilt, errors', async () => {
  const app = await makeApp([]);
  const run = async (id, action) => { apiState.calls.length = 0; await app.applyToDevice(id, action); return apiState.calls.map(c => `${c.capabilityId}=${c.value}`); };
  assert.deepStrictEqual(await run('lamp', { on: true, level: 60 }), ['onoff=true', 'dim=0.6']);
  assert.deepStrictEqual(await run('lamp', { on: false, level: null }), ['onoff=false']);
  assert.deepStrictEqual(await run('blind', { blind: 'up' }), ['windowcoverings_state=up']);
  assert.deepStrictEqual(await run('blind', { blind: 'down' }), ['windowcoverings_state=down']);
  assert.deepStrictEqual(await run('blind', { blind: 'position', value: 40 }), ['windowcoverings_set=0.4']);
  assert.deepStrictEqual(await run('blind', { blind: 'tilt', value: 25 }), ['windowcoverings_tilt_set=0.25']);
  assert.deepStrictEqual(await run('blind', { blind: 'position', value: 100 }), ['windowcoverings_set=1']);
  assert.deepStrictEqual(await run('blind', { blind: 'position', value: 0 }), ['windowcoverings_set=0']);
  apiState.calls.length = 0; await app.applyToDevice('blind', { blind: 'position', value: 100 }, { invert: true });
  assert.strictEqual(apiState.calls[0].value, 0);
  assert.deepStrictEqual(await run('shutter', { blind: 'up' }), ['windowcoverings_set=1']);
  await assert.rejects(app.applyToDevice('shutter', { blind: 'tilt', value: 10 }), /inclinaison/);
  assert.deepStrictEqual(await run('fibaro', { blind: 'position', value: 60 }), ['dim=0.6']);
  assert.deepStrictEqual(await run('fibaro', { blind: 'up' }), ['windowcoverings_state=up']);
  assert.deepStrictEqual(await run('fibaro2', { blind: 'down' }), ['dim=0']);
  assert.deepStrictEqual(await run('fibaro2', { blind: 'position', value: 100 }), ['dim=1']);
  assert.deepStrictEqual(await run('rts', { blind: 'up' }), ['windowcoverings_closed=false']);
  assert.deepStrictEqual(await run('rts', { blind: 'down' }), ['windowcoverings_closed=true']);
  assert.deepStrictEqual(await run('rts', { blind: 'position', value: 0 }), ['windowcoverings_closed=true']);
  await assert.rejects(app.applyToDevice('rts', { blind: 'position', value: 40 }), /ouvert \/ fermé/);
  apiState.calls.length = 0; await app.applyToDevice('shutter', { blind: 'up' }, { invert: true });
  assert.strictEqual(apiState.calls[0].value, 0);
  await assert.rejects(app.applyToDevice('d1', { blind: 'up' }), /store/);
  const r = await app.apiTestDevice({ deviceId: 'blind', action: { blind: 'position', value: 70 } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.homey.settings.get('history')[0].label, 'Ouverture 70 %');
});

test('blind plan applied by the scheduler over a simulated day', async () => {
  const plan = { id: 'b', name: 'Store', kind: 'blind', enabled: true, devices: ['blind'], applyOnStart: false,
    periods: [{ id: 'm', days: [0], start: '07:30', end: '21:00', startAction: { type: 'up' }, endAction: { type: 'position', value: 20 } }] };
  const app = await makeApp([plan]);
  const start = Date.UTC(2026, 10, 15, 23, 0); // Monday 00:00 Paris
  await app.tick(new Date(start + 60 * 60000)); // 01:00: state from previous week's event
  apiState.calls.length = 0;
  const seen = [];
  for (let m = 61; m < 1440; m++) {
    const n = apiState.calls.length;
    await app.tick(new Date(start + m * 60000 + 500));
    if (apiState.calls.length > n) seen.push(`${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} ${apiState.calls.at(-1).capabilityId}=${apiState.calls.at(-1).value}`);
  }
  assert.deepStrictEqual(seen, ['7:30 windowcoverings_state=up', '21:00 windowcoverings_set=0.2']);
});

test('two plans for the same device: only the in-season one switches', async () => {
  const mk = (id, season, start) => ({ id, name: 'Chauffe-eau ' + id, enabled: true, devices: ['d1'], applyOnStart: false, season,
    periods: [{ id: 'r' + id, days: [0, 1, 2, 3, 4, 5, 6], start, end: '23:00' }] });
  const app = await makeApp([mk('ete', { from: '06-01', to: '09-30' }, '06:00'), mk('hiver', { from: '10-01', to: '05-31' }, '05:00')]);
  apiState.calls.length = 0;
  const jan = Date.UTC(2027, 0, 11, 23, 0); // Tuesday 12/01/2027 00:00 Paris
  const seen = [];
  for (let m = 0; m < 1440; m++) {
    const n = apiState.calls.length;
    await app.tick(new Date(jan + m * 60000 + 500));
    if (apiState.calls.length > n) seen.push(`${Math.floor(m / 60)}h${m % 60} ${apiState.calls.at(-1).value}`);
  }
  // winter plan: first tick applies OFF (00:00), then ON at 05:00, OFF at 23:00 ; summer plan never acts
  assert.deepStrictEqual(seen, ['0h0 false', '5h0 true', '23h0 false']);
  const st = await app.apiGetStatus();
  assert.deepStrictEqual(st.plans.map(p => p.id), ['ete', 'hiver']);
});

test('dashboard widget API: status, enable toggle, holiday, re-apply, realtime refresh', async () => {
  const app = await makeApp([alwaysPlan('on'), { id: 'b', name: 'Store', kind: 'blind', enabled: true, devices: ['blind'],
    season: { from: '06-01', to: '06-02' }, periods: [] }]);
  const wapi = require('../widgets/programmes/api');
  const st = await wapi.getStatus({ homey: app.homey });
  assert.deepStrictEqual(st.plans.map(p => [p.name, p.kind, p.enabled, p.label]), [['Chauffe-eau', 'switch', true, 'ON'], ['Store', 'blind', true, '—']]);
  assert.strictEqual(st.paused, false);
  app.homey.api.events.length = 0;
  await wapi.setEnabled({ homey: app.homey, params: { id: 'p1' }, body: { enabled: false } });
  assert.strictEqual(app.getPlans()[0].enabled, false);
  assert.ok(app.homey.api.events.includes('gs-update'));
  await wapi.setPause({ homey: app.homey, body: { paused: true, days: 3 } });
  assert.strictEqual(app.isPaused(), true);
  assert.ok(new Date(app.getPause().until) > new Date());
  await wapi.setPause({ homey: app.homey, body: { paused: false } });
  assert.strictEqual(app.isPaused(), false);
  assert.deepStrictEqual(await wapi.apply({ homey: app.homey }), { ok: true });
  await assert.rejects(wapi.setEnabled({ homey: app.homey, params: { id: 'nope' }, body: { enabled: true } }));
});

test('English: action labels, errors and history reasons follow the Homey language', async () => {
  const app = await makeApp([], undefined, 'en');
  await assert.rejects(app.applyToDevice('shutter', { blind: 'tilt', value: 10 }), /no slat tilt control/);
  const r = await app.apiTestDevice({ deviceId: 'blind', action: { blind: 'position', value: 40 } });
  assert.strictEqual(r.ok, true);
  const h = app.homey.settings.get('history')[0];
  assert.strictEqual(h.label, 'Open 40 %');
  assert.strictEqual(h.reason, 'test');
  const fr = await makeApp([], undefined, 'fr');
  await assert.rejects(fr.applyToDevice('shutter', { blind: 'tilt', value: 10 }), /inclinaison/);
});

test('named seasons: plan dates follow the seasons setting', async () => {
  const plan = { ...alwaysPlan('on'), season: { preset: 'hiver', from: '12-01', to: '02-29' } };
  const app = await makeApp([plan]);
  app.homey.settings.set('seasons', { hiver: { from: '11-15', to: '03-15' } });
  const p = app.getPlans()[0];
  assert.deepStrictEqual(p.season, { preset: 'hiver', from: '11-15', to: '03-15' });
});
