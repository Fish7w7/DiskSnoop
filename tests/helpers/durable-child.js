"use strict";

// Child process for durable-store.test.js. Modes:
//   stop <dir> <file> <json> <step>   write once and freeze at <step>
//                                     (the parent then kills this process)
//   loop <dir> <file>                 write {n} for n = 1, 2, ... and print
//                                     "W <n>" after each completed write

const { createDurableStore } = require("../../src/main/durable-store");

const [mode, dir, file, ...rest] = process.argv.slice(2);

if (mode === "stop") {
  const [json, step] = rest;
  const store = createDurableStore({
    dir,
    hooks: {
      [step]: async () => {
        process.stdout.write(`AT ${step}\n`);
        await new Promise(() => {});
      }
    }
  });
  store.writeJson(file, JSON.parse(json)).then(() => process.stdout.write("DONE\n"));
} else if (mode === "loop") {
  const store = createDurableStore({ dir });
  (async () => {
    for (let n = 1; ; n += 1) {
      await store.writeJson(file, { n, padding: "x".repeat(2000) });
      process.stdout.write(`W ${n}\n`);
    }
  })();
} else {
  throw new Error(`unknown mode ${mode}`);
}
