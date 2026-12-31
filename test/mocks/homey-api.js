'use strict';
const state = { devices: {}, calls: [] };
module.exports = {
  __state: state,
  HomeyAPI: {
    async createAppAPI() {
      return {
        devices: {
          async getDevices() { return state.devices; },
          async getDevice({ id }) { if (!state.devices[id]) throw new Error('not found'); return state.devices[id]; },
          async setCapabilityValue({ deviceId, capabilityId, value }) { state.calls.push({ deviceId, capabilityId, value }); },
        },
        zones: { async getZones() { return { z1: { name: 'Salle de bain' } }; } },
      };
    },
  },
};
