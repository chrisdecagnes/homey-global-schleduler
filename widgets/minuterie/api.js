'use strict';

// API of the "Minuterie" (timer) dashboard widget (widgets/minuterie/public/index.html).
module.exports = {
  async getState({ homey, query }) {
    return homey.app.timerState(query && query.deviceId);
  },
  async setState({ homey, body }) {
    return homey.app.setTimerState(body || {});
  },
};
