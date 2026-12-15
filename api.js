'use strict';

// Web API used by the settings page (settings/index.html).
module.exports = {
  async getDevices({ homey }) {
    return homey.app.apiGetDevices();
  },
  async getStatus({ homey }) {
    return homey.app.apiGetStatus();
  },
  async applyNow({ homey, body }) {
    await homey.app.applyNow(body && body.planId ? body.planId : null);
    return { ok: true };
  },
  async testDevice({ homey, body }) {
    return homey.app.apiTestDevice(body || {});
  },
  // 2.2 : minuteries (body : { deviceId, onoff?, timerMode?, duration? } ; crée la minuterie au besoin)
  async setTimer({ homey, body }) {
    return homey.app.setTimerState(body || {});
  },
  async removeTimer({ homey, params }) {
    return homey.app.removeTimer(params.id);
  },
};
