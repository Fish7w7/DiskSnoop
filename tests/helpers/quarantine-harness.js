"use strict";

// Loads main.js in a VM with a fake Electron (no window, no app start), so
// the IPC handlers run against the real file system in a test folder.
// mainFile can point to another tree, such as the source of the v1.14.1 tag.

const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");

function loadQuarantineHandlers(userData, apps, { confirm = async () => ({ response: 0 }), fsOverrides, syncDetection = { roots: [], reliable: true, errors: [] }, shell = { openPath: async () => "", showItemInFolder() {} }, https, fork, version = "test", mainFile = path.resolve(__dirname, "../../src/main/main.js") } = {}) {
  const requireFromMain = createRequire(mainFile);
  const handlers = new Map();
  const nativeWindow = { isDestroyed: () => false, webContents: { send() {} } };
  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      setName() {},
      setAppUserModelId() {},
      whenReady: () => ({ then() {} }),
      on() {},
      requestSingleInstanceLock: () => true,
      getPath: () => userData,
      getVersion: () => version
    },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    dialog: { showMessageBox: confirm },
    shell,
    nativeImage: { createFromPath() {} }
  };
  const context = {
    __dirname: path.dirname(mainFile),
    Buffer,
    URL,
    process,
    setTimeout,
    clearTimeout,
    nativeWindow,
    require(id) {
      if (id === "electron") return electron;
      if ((id === "node:https" || id === "https") && https) return https;
      if (id === "node:child_process" && fork) return { ...requireFromMain(id), fork };
      if (id === "./installed-apps") {
        return { createInstalledAppsInventory: () => ({ load: async () => ({ apps, appxReliable: true }) }) };
      }
      if (id === "node:fs/promises" && fsOverrides) return { ...fs, ...fsOverrides };
      if (id === "./sync-roots") {
        const syncRoots = requireFromMain(id);
        // A function lets a test control when detection answers.
        const detect = async () => (typeof syncDetection === "function" ? syncDetection() : syncDetection);
        return { ...syncRoots, createSyncRootDetector: () => ({ detect, current: () => (typeof syncDetection === "function" ? { roots: [], reliable: false, errors: [] } : syncDetection) }) };
      }
      return requireFromMain(id);
    }
  };
  return fs.readFile(mainFile, "utf8").then((source) => {
    vm.runInNewContext(source, context, { filename: mainFile });
    vm.runInContext("mainWindow = nativeWindow", context);
    const rendererUrl = pathToFileURL(path.resolve(path.dirname(mainFile), "../renderer/index.html")).href;
    const trusted = { sender: nativeWindow.webContents, senderFrame: { url: rendererUrl, parent: null } };
    return (channel, value, event = trusted) => handlers.get(channel.includes(":") ? channel : `quarantine:${channel}`)(event, value);
  });
}

module.exports = { loadQuarantineHandlers };
