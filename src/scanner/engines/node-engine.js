"use strict";

// Compatibility engine: Node's fs, one entry at a time (see contract.js).

const fs = require("node:fs/promises");

function createNodeEngine() {
  return {
    name: "node",
    measuresAllocated: false,
    async openRoot() {},
    readFolder: (dirPath) => fs.readdir(dirPath, { withFileTypes: true }),
    stat: (fullPath) => fs.lstat(fullPath),
    exactStat: (fullPath) => fs.lstat(fullPath, { bigint: true }),
    // lstat reports a mounted volume as a folder, and it is read as one.
    isMountedVolume: async () => false,
    async finishRoot() {},
    closeRoot() {},
    usage: () => null,
    dispose() {}
  };
}

module.exports = { createNodeEngine };
