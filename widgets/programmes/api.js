'use strict';

// API of the "Programmes" dashboard widget (widgets/programmes/public/index.html).
module.exports = {
  async getStatus({ homey }) {
    return homey.app.widgetStatus();
  },
  async setEnabled({ homey, params, body }) {
    return homey.app.setPlanEnabled(params.id, body && body.enabled);
  },
  async setPause({ homey, body }) {
    return homey.app.setPause(body && body.paused, body && body.days);
  },
  async apply({ homey }) {
    await homey.app.applyNow();
    return { ok: true };
  },
};
