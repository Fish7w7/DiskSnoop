"use strict";

// Child process for the interrupted-migration test: loads the current main.js
// against <userData> and lists the quarantine (which migrates the records),
// over and over, until it is killed.

const { loadQuarantineHandlers } = require("./quarantine-harness");

const [userData] = process.argv.slice(2);

(async () => {
  const invoke = await loadQuarantineHandlers(userData, []);
  process.stdout.write("READY\n");
  for (;;) await invoke("list");
})();
