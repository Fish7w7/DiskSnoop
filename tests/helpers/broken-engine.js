"use strict";

// Preload of the scanner (BENCH_PRELOAD): the native engine starts for real
// and then fails as ENGINE_FAULT says, after ENGINE_FAULT_AFTER bytes.
//   exit     the process dies          garbage  the stream is corrupted
//   silent   nothing arrives any more (the silence limit is shortened)
const childProcess = require("node:child_process");
const { PassThrough } = require("node:stream");

const fault = process.env.ENGINE_FAULT;
const after = Number(process.env.ENGINE_FAULT_AFTER || 0);
const realSpawn = childProcess.spawn;

childProcess.spawn = (...args) => {
  const child = realSpawn(...args);
  const source = child.stdout;
  const output = new PassThrough();
  let passed = 0;
  let broken = false;
  source.on("data", (chunk) => {
    if (broken) return;
    const keep = chunk.subarray(0, Math.max(0, after - passed));
    passed += chunk.length;
    if (keep.length) output.write(keep);
    if (passed < after) return;
    broken = true;
    if (fault === "exit") child.kill();
    if (fault === "garbage") output.write(Buffer.alloc(4 * 1024 * 1024, 0xff));
  });
  // The real process finishes meanwhile; only the simulated fault is shown.
  const emit = child.emit.bind(child);
  if (fault !== "exit") child.emit = (event, ...rest) => (event === "close" || event === "exit" ? false : emit(event, ...rest));
  Object.defineProperty(child, "stdout", { value: output });
  return child;
};

if (fault === "silent") {
  const realTimeout = global.setTimeout;
  global.setTimeout = (callback, ms, ...rest) => realTimeout(callback, ms === 30000 ? 300 : ms, ...rest);
}
