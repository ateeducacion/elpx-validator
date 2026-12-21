// Fresh copies of the web code for each test, without touching anything else.
//
// jest.resetModules() empties Bun's whole module registry, jsdom's included. jsdom
// loads parts of its CSS engine lazily and compares some values by identity (the
// `omitted` sentinel of css/values/value.js), so a second copy of a module loaded
// after the reset breaks it: since 31.3.0, inserting an <iframe> throws
// "RangeError: Unexpected component value to serialize". Only js/ is dropped here.
const path = require('path');

const APP_DIR = path.resolve(__dirname, '../../js') + path.sep;

function resetAppModules() {
    for (const id of Object.keys(require.cache)) {
        if (id.startsWith(APP_DIR)) delete require.cache[id];
    }
}

module.exports = { resetAppModules };
