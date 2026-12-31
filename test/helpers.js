'use strict';

/* Faux Homey pour les tests et le banc d'essai (pas de box nécessaire). */
const Module = require('module');
const { EventEmitter } = require('events');

function makeWorld() {
  const settings = new EventEmitter();
  const store = {};
  settings.get = k => store[k];
  settings.set = (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); settings.emit('set', k); };
  settings.unset = k => { delete store[k]; };
  const timers = [];
  const notifications = [];
  const devices = {};
  const sent = [];
  const listeners = {};
  const triggered = [];
  const world = {};
  const cap = v => ({ value: v });
  const addDevice = (id, name, caps, values = {}) => {
    devices[id] = {
      id, name, zone: 'z', capabilities: caps,
      capabilitiesObj: Object.fromEntries(caps.map(c => [c, cap(values[c] ?? null)])),
      makeCapabilityInstance(c, fn) {
        (listeners[`${id}:${c}`] = listeners[`${id}:${c}`] || []).push(fn);
        return { destroy() {}, get value() { return devices[id].capabilitiesObj[c] ? devices[id].capabilitiesObj[c].value : null; } };
      },
    };
  };
  let alerts = [];
  const homey = {
    settings,
    clock: { getTimezone: () => 'Europe/Paris' },
    i18n: { getLanguage: () => 'fr' },
    __: (k, v) => `${k}${v ? JSON.stringify(v) : ''}`,
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    setInterval: () => ({}),
    notifications: { createNotification: async n => { notifications.push(n.excerpt); } },
    api: {
      realtime() {},
      getApiApp: () => ({ getInstalled: async () => true, get: async () => ({ alerts }) }),
    },
    flow: {
      getTriggerCard: id => ({
        trigger: async (tokens, state) => { triggered.push({ id, tokens, state }); },
        registerRunListener() {}, registerArgumentAutocompleteListener() {},
      }),
      getActionCard: () => ({ registerRunListener() {}, registerArgumentAutocompleteListener() {} }),
      getConditionCard: () => ({ registerRunListener() {}, registerArgumentAutocompleteListener() {} }),
    },
    dashboards: { getWidget: () => ({ registerSettingAutocompleteListener() {} }) },
  };
  const api = {
    devices: {
      connect: async () => {},
      getDevices: async () => devices,
      getDevice: async ({ id }) => devices[id],
      setCapabilityValue: async ({ deviceId, capabilityId, value }) => {
        sent.push(`${devices[deviceId].name}.${capabilityId}=${value}`);
        devices[deviceId].capabilitiesObj[capabilityId] = cap(value);
        // option : l'appareil renvoie sa nouvelle valeur comme un vrai Homey
        if (world.echo) (listeners[`${deviceId}:${capabilityId}`] || []).forEach(fn => fn(value));
      },
    },
    zones: { getZones: async () => ({ z: { name: 'Salon' } }) },
    users: { getUsers: async () => ({}) },
    flow: {
      connect: async () => {}, on() {},
      getFlows: async () => ({ f1: { id: 'f1', name: 'Vieux Flow', enabled: true, actions: [{ id: 'homey:device:plug:off' }] } }),
      getAdvancedFlows: async () => ({}),
    },
  };
  return Object.assign(world, {
    homey, api, store, timers, notifications, devices, sent, addDevice, setAlerts: a => { alerts = a; }, triggered,
    fire: (id, c, v) => {
      devices[id].capabilitiesObj[c] = cap(v);
      (listeners[`${id}:${c}`] || []).forEach(fn => fn(v));
    },
  });
}

function loadApp(world) {
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'homey') return { App: class { log() {} error() {} } };
    if (req === 'homey-api') return { HomeyAPI: { createAppAPI: async () => world.api } };
    return orig.call(this, req, ...rest);
  };
  delete require.cache[require.resolve('../app')];
  const App = require('../app');
  Module._load = orig;
  const app = new App();
  app.homey = world.homey;
  world.homey.app = app;
  return app;
}

module.exports = { makeWorld, loadApp };
