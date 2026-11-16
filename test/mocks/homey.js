'use strict';
class App { log(...a) { if (process.env.DEBUG) console.log(...a); } error(...a) { if (process.env.DEBUG) console.error(...a); } }
module.exports = { App };
