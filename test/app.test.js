'use strict';

/* Test d'intégration de app.js avec un faux Homey (pas de box nécessaire). */
const test = require('node:test');
const assert = require('node:assert');
const { makeWorld, loadApp } = require('./helpers');

const allWeek = [0, 1, 2, 3, 4, 5, 6];
const flush = app => app.queue;

test('priority: weather alert > occupants > schedule, then back to schedule', async () => {
  const w = makeWorld();
  w.addDevice('blind', 'Store', ['windowcoverings_state']);
  w.addDevice('plug', 'Prise bureau', ['onoff'], { onoff: false });
  w.addDevice('u1', 'Alice', ['userplan_present', 'userplan_telework', 'userplan_asleep', 'userplan_holiday'],
    { userplan_present: true, userplan_telework: false });
  w.store.plans = [
    { id: 'p1', name: 'Store', kind: 'blind', enabled: true, devices: ['blind'],
      periods: [{ id: 'r1', days: allWeek, start: '00:00', end: '00:00', startAction: { type: 'down' }, endAction: { type: 'none' } }],
      weather: { enabled: true, phenomena: ['wind'], level: 'any', lead: 30, action: 'up' } },
    { id: 'p2', name: 'Bureau', enabled: true, devices: ['plug'],
      periods: [{ id: 'r2', days: allWeek, start: '00:00', end: '00:00' }],
      occupants: { enabled: true, state: 'telework', action: 'off' } },
  ];
  const now = Date.now();
  w.setAlerts([{ id: 'fc-wind-1', phenomenon: 'wind', level: 'info', begin: now + 10 * 60000, end: now + 3600000 }]);
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.ok(w.sent.includes('Store.windowcoverings_state=up'), w.sent.join());
  assert.ok(w.sent.includes('Prise bureau.onoff=false'), w.sent.join());

  const st = await app.apiGetStatus();
  const s1 = st.plans.find(p => p.id === 'p1');
  assert.strictEqual(s1.suspended, 'weather');
  assert.strictEqual(st.plans.find(p => p.id === 'p2').suspended, 'occupants');
  assert.deepStrictEqual(st.plans.find(p => p.id === 'p2').conflicts, ['Vieux Flow'].filter(() => app.flows.scannedAt));

  // fin de l'alerte, Alice passe en télétravail
  w.setAlerts([]);
  w.devices.u1.capabilitiesObj.userplan_telework = { value: true };
  w.sent.length = 0;
  app.ctx.alertsAt = 0;
  app.ctx.devicesAt = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent.sort(), ['Prise bureau.onoff=true', 'Store.windowcoverings_state=down']);
  const h = w.store.history;
  assert.ok(h.some(x => x.reason === 'weather' && x.detail && x.detail.includes('phenomenon.wind')));
});

test('season from SeasonPlan and heatwave option', async () => {
  const w = makeWorld();
  w.addDevice('plug', 'Ventilateur', ['onoff'], { onoff: false });
  w.addDevice('s', 'Saison', ['seasonplan_season', 'seasonplan_heatwave'], { seasonplan_season: 'summer', seasonplan_heatwave: false });
  w.store.plans = [{ id: 'p', name: 'Ventilo', enabled: true, devices: ['plug'], periods: [{ id: 'r', days: allWeek, start: '00:00', end: '00:00' }],
    seasonSource: { source: 'seasonplan', seasons: ['ete'] }, heat: 'only' }];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent, []);
  let st = await app.apiGetStatus();
  assert.strictEqual(st.plans[0].outReason, 'heat');
  w.devices.s.capabilitiesObj.seasonplan_heatwave = { value: true };
  app.ctx.devicesAt = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Ventilateur.onoff=true']);
  w.devices.s.capabilitiesObj.seasonplan_season = { value: 'autumn' };
  app.ctx.devicesAt = 0;
  st = await app.apiGetStatus();
  assert.strictEqual(st.plans[0].outReason, 'season');
});

test('external change: respect logs, reapply restores with a guard', async () => {
  const w = makeWorld();
  w.addDevice('plug', 'Chauffe-eau', ['onoff'], { onoff: false });
  w.store.plans = [{ id: 'p', name: 'Eau chaude', enabled: true, devices: ['plug'], periods: [{ id: 'r', days: allWeek, start: '00:00', end: '00:00' }] }];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent, ['Chauffe-eau.onoff=true']);
  app.expected.plug.onoff.at -= 10000; // après l'écho
  w.fire('plug', 'onoff', false);
  assert.strictEqual(w.store.history[0].kind, 'external');
  assert.strictEqual(w.store.history[0].kept, true);
  assert.ok(!w.timers.some(t => t.ms === 30000));

  // mode « réappliquer »
  w.store.plans[0].external = 'reapply';
  w.homey.settings.set('plans', w.store.plans);
  await flush(app);
  w.sent.length = 0;
  for (let i = 0; i < 5; i++) {
    await app.tick(); // remet ON si besoin et note la valeur attendue
    app.expected.plug.onoff.at -= 10000;
    w.fire('plug', 'onoff', false);
    const t = w.timers.find(x => x.ms === 30000);
    if (t) { w.homey.clearTimeout(t); t.fn(); await flush(app); }
  }
  assert.strictEqual(w.sent.filter(x => x === 'Chauffe-eau.onoff=true').length, 4); // 4 remises en état, la 5e est bloquée
  assert.ok(w.store.history.some(x => x.kind === 'guard'));
  assert.strictEqual(w.notifications.filter(n => n.startsWith('notification.external_guard')).length, 1);
});

test('external change: delay mode holds the device, then the schedule takes over', async () => {
  const w = makeWorld();
  w.addDevice('lamp', 'Lampe', ['onoff'], { onoff: false });
  w.addDevice('lamp2', 'Lampe 2', ['onoff'], { onoff: false });
  w.store.plans = [{ id: 'p', name: 'Salon', enabled: true, devices: ['lamp', 'lamp2'], external: 'delay', externalDelay: 45,
    periods: [{ id: 'r', days: allWeek, start: '00:00', end: '00:00' }] }];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent.sort(), ['Lampe 2.onoff=true', 'Lampe.onoff=true']);

  // extinction manuelle : pris en main 45 min
  app.expected.lamp.onoff.at -= 10000;
  const before = Date.now();
  w.fire('lamp', 'onoff', false);
  const until = w.store.holds.p.lamp;
  assert.ok(until >= before + 45 * 60000 && until <= Date.now() + 45 * 60000);
  assert.strictEqual(w.store.history[0].kind, 'external');
  assert.strictEqual(w.store.history[0].kept, false);
  assert.ok(w.store.history[0].until);
  assert.ok(!w.timers.some(t => t.ms === 30000)); // pas de remise en état à 30 s

  // le programme change d'état pendant le délai : la lampe prise en main n'est pas commandée, l'autre oui
  w.sent.length = 0;
  app.lastKeys.delete('p');
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Lampe 2.onoff=true']);
  assert.ok(w.store.history.some(x => x.kind === 'hold' && x.device === 'Lampe'));
  const st = await app.apiGetStatus();
  assert.strictEqual(st.plans[0].holds.length, 1);
  assert.strictEqual(st.plans[0].holds[0].device, 'Lampe');

  // nouveau réglage manuel pendant le délai : le délai repart (pas de nouvelle entrée « externe »)
  w.store.holds.p.lamp = Date.now() + 60000;
  const n = w.store.history.length;
  w.fire('lamp', 'onoff', true);
  assert.ok(w.store.holds.p.lamp > Date.now() + 44 * 60000);
  assert.strictEqual(w.store.history.length, n);

  // délai écoulé : la commande prévue est envoyée
  w.store.holds.p.lamp = Date.now() - 1000;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Lampe.onoff=true']);
  assert.strictEqual(w.store.history[0].reason, 'resume');
  assert.ok(!w.store.holds.p);
  assert.ok(app.expected.lamp.onoff); // suivi à nouveau

  // « Revenir au programme » annule la prise en main
  app.expected.lamp.onoff.at -= 10000;
  w.fire('lamp', 'onoff', false);
  assert.ok(w.store.holds.p.lamp);
  w.sent.length = 0;
  await app.applyNow('p');
  assert.ok(!w.store.holds.p);
  assert.ok(w.sent.includes('Lampe.onoff=true'));

  // retour au mode « respecter » : les prises en main tombent
  app.expected.lamp.onoff.at -= 10000;
  w.fire('lamp', 'onoff', false);
  w.store.plans[0].external = 'respect';
  w.homey.settings.set('plans', w.store.plans);
  await flush(app);
  assert.ok(!w.store.holds.p);
});

test('blinds: manual move detected after the travel time, delay mode then takes over', async () => {
  const w = makeWorld();
  w.addDevice('vr', 'Volet chambre', ['windowcoverings_state', 'windowcoverings_set'], { windowcoverings_set: 0 });
  w.store.plans = [{ id: 'b', name: 'Volet', kind: 'blind', enabled: true, devices: ['vr'], external: 'delay', externalDelay: 30,
    periods: [{ id: 'r', days: allWeek, start: '00:00', end: '00:00', startAction: { type: 'position', value: 60 }, endAction: { type: 'none' } }] }];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent, ['Volet chambre.windowcoverings_set=0.6']);

  // positions intermédiaires pendant la course : ignorées
  w.fire('vr', 'windowcoverings_set', 0.3);
  assert.ok(!w.store.holds);
  // après la course : fin de course « idle » et position à 2 % près, ignorées
  app.expected.vr.windowcoverings_set.at -= 130000;
  w.fire('vr', 'windowcoverings_state', 'idle');
  w.fire('vr', 'windowcoverings_set', 0.61);
  assert.ok(!w.store.holds);
  // fermeture à la main
  w.fire('vr', 'windowcoverings_set', 0);
  assert.ok(w.store.holds.b.vr);
  assert.strictEqual(w.store.history[0].kind, 'external');
  assert.strictEqual(w.store.history[0].label, 'Ouverture 0 %');

  // délai écoulé : position prévue renvoyée
  w.store.holds.b.vr = Date.now() - 1000;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet chambre.windowcoverings_set=0.6']);
  assert.strictEqual(w.store.history[0].reason, 'resume');
});

test('blinds: up/down shutter in reapply mode is restored', async () => {
  const w = makeWorld();
  w.addDevice('vr', 'Volet salon', ['windowcoverings_state']);
  w.store.plans = [{ id: 'b', name: 'Volet', kind: 'blind', enabled: true, devices: ['vr'], external: 'reapply',
    periods: [{ id: 'r', days: allWeek, start: '00:00', end: '00:00', startAction: { type: 'down' }, endAction: { type: 'none' } }] }];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent, ['Volet salon.windowcoverings_state=down']);
  app.expected.vr.windowcoverings_state.at -= 130000;
  w.fire('vr', 'windowcoverings_state', 'up');
  assert.strictEqual(w.store.history[0].label, '⬆ Haut');
  const t = w.timers.find(x => x.ms === 30000);
  assert.ok(t);
  w.sent.length = 0;
  w.homey.clearTimeout(t); t.fn(); await flush(app);
  assert.deepStrictEqual(w.sent, ['Volet salon.windowcoverings_state=down']);
});

test('heatwave: an "only during a heatwave" plan takes priority over an "always" plan', async () => {
  const w = makeWorld();
  w.addDevice('vr', 'Volet salon', ['windowcoverings_state', 'windowcoverings_set'], { windowcoverings_set: 0 });
  w.addDevice('s', 'Saison', ['seasonplan_season', 'seasonplan_heatwave'], { seasonplan_season: 'summer', seasonplan_heatwave: false });
  const all = { id: 'r', days: allWeek, start: '00:00', end: '00:00' };
  w.store.plans = [
    { id: 'n', name: 'Volet salon', kind: 'blind', enabled: true, devices: ['vr'], heat: 'any',
      periods: [{ ...all, startAction: { type: 'position', value: 100 }, endAction: { type: 'none' } }] },
    { id: 'c', name: 'Volet salon-canicule', kind: 'blind', enabled: true, devices: ['vr'], heat: 'only',
      periods: [{ ...all, startAction: { type: 'position', value: 20 }, endAction: { type: 'none' } }] },
  ];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent, ['Volet salon.windowcoverings_set=1']); // pas de canicule : programme normal

  // canicule : seul le programme canicule commande le volet
  w.devices.s.capabilitiesObj.seasonplan_heatwave = { value: true };
  app.ctx.devicesAt = 0;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet salon.windowcoverings_set=0.2']);
  const st = await app.apiGetStatus();
  assert.deepStrictEqual(st.plans.find(p => p.id === 'n').heatOverride, ['Volet salon-canicule']);

  // fin de canicule : le programme normal reprend
  w.devices.s.capabilitiesObj.seasonplan_heatwave = { value: false };
  app.ctx.devicesAt = 0;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet salon.windowcoverings_set=1']);
});

test('occupants: a "teleworking" plan takes priority over an unconditional plan on shared devices', async () => {
  const w = makeWorld();
  w.addDevice('vr', 'Volet parent', ['windowcoverings_state', 'windowcoverings_set'], { windowcoverings_set: 0 });
  w.addDevice('u1', 'Alice', ['userplan_present', 'userplan_telework', 'userplan_asleep', 'userplan_holiday'],
    { userplan_present: true, userplan_telework: false });
  const all = { id: 'r', days: allWeek, start: '00:00', end: '00:00' };
  w.store.plans = [
    { id: 'h', name: 'Volet parent-hiver', kind: 'blind', enabled: true, devices: ['vr'],
      periods: [{ ...all, startAction: { type: 'position', value: 0 }, endAction: { type: 'none' } }] },
    { id: 't', name: 'Volet parent-télétravail', kind: 'blind', enabled: true, devices: ['vr'],
      occupants: { enabled: true, users: [], state: 'telework', match: 'any', action: 'none' },
      periods: [{ ...all, startAction: { type: 'position', value: 70 }, endAction: { type: 'none' } }] },
  ];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  assert.deepStrictEqual(w.sent, ['Volet parent.windowcoverings_set=0']); // pas de télétravail : programme normal

  // télétravail : seul le programme télétravail commande le volet
  w.devices.u1.capabilitiesObj.userplan_telework = { value: true };
  app.ctx.devicesAt = 0;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet parent.windowcoverings_set=0.7']);
  const st = await app.apiGetStatus();
  assert.deepStrictEqual(st.plans.find(p => p.id === 'h').overriddenBy, [{ name: 'Volet parent-télétravail', why: 'occupants' }]);

  // fin du télétravail : le programme normal reprend la main
  w.devices.u1.capabilitiesObj.userplan_telework = { value: false };
  app.ctx.devicesAt = 0;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet parent.windowcoverings_set=0']);
});

test('priority between schedules: weather alert > heatwave > teleworking > normal', async () => {
  const w = makeWorld();
  w.addDevice('vr', 'Volet', ['windowcoverings_state', 'windowcoverings_set'], { windowcoverings_set: 0 });
  w.addDevice('u1', 'Alice', ['userplan_present', 'userplan_telework', 'userplan_asleep', 'userplan_holiday'],
    { userplan_present: true, userplan_telework: true });
  w.addDevice('s', 'Saison', ['seasonplan_season', 'seasonplan_heatwave'], { seasonplan_season: 'summer', seasonplan_heatwave: true });
  const all = { id: 'r', days: allWeek, start: '00:00', end: '00:00', endAction: { type: 'none' } };
  w.store.plans = [
    { id: 'n', name: 'Normal', kind: 'blind', enabled: true, devices: ['vr'], periods: [{ ...all, startAction: { type: 'position', value: 100 } }],
      weather: { enabled: true, phenomena: ['wind'], level: 'any', lead: 30, action: 'up' } },
    { id: 'c', name: 'Canicule', kind: 'blind', enabled: true, devices: ['vr'], heat: 'only', periods: [{ ...all, startAction: { type: 'position', value: 20 } }] },
    { id: 't', name: 'Télétravail', kind: 'blind', enabled: true, devices: ['vr'],
      occupants: { enabled: true, users: [], state: 'telework', match: 'any', action: 'none' },
      periods: [{ ...all, startAction: { type: 'position', value: 70 } }] },
  ];
  const app = loadApp(w);
  await app.onInit();
  await flush(app);
  // canicule + télétravail : la canicule l'emporte (une seule commande, plus de blocage mutuel)
  assert.deepStrictEqual(w.sent, ['Volet.windowcoverings_set=0.2']);
  let st = await app.apiGetStatus();
  assert.deepStrictEqual(st.plans.find(p => p.id === 't').overriddenBy, [{ name: 'Canicule', why: 'heat' }]);

  // alerte vent sur le programme normal : la protection passe avant la canicule
  const now = Date.now();
  w.setAlerts([{ id: 'w1', phenomenon: 'wind', level: 'orange', begin: now - 60000, end: now + 3600000 }]);
  app.ctx.alertsAt = 0;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet.windowcoverings_state=up']);
  st = await app.apiGetStatus();
  assert.deepStrictEqual(st.plans.find(p => p.id === 'c').overriddenBy, [{ name: 'Normal', why: 'weather' }]);

  // fin de l'alerte et de la canicule : le télétravail reprend la main
  w.setAlerts([]);
  app.ctx.alertsAt = 0;
  w.devices.s.capabilitiesObj.seasonplan_heatwave = { value: false };
  app.ctx.devicesAt = 0;
  w.sent.length = 0;
  await app.tick();
  assert.deepStrictEqual(w.sent, ['Volet.windowcoverings_set=0.7']);
});
