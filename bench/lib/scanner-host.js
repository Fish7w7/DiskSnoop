"use strict";

// Runs the unmodified DiskSnoop scanner (BENCH_SCANNER) in this process and
// reports the process' own CPU time and peak memory right before the scanner
// sends its result. Loaded with ELECTRON_RUN_AS_NODE, like the app forks it.

const scannerPath = process.env.BENCH_SCANNER;
if (!scannerPath || !process.send) {
  console.error("scanner-host: BENCH_SCANNER and an IPC channel are required.");
  process.exit(2);
}

let peakHeapUsed = 0;
let peakRss = 0;
const sampler = setInterval(() => {
  const memory = process.memoryUsage();
  peakHeapUsed = Math.max(peakHeapUsed, memory.heapUsed);
  peakRss = Math.max(peakRss, memory.rss);
}, 50);
sampler.unref();

function retainedAfterGc() {
  global.gc();
  global.gc();
  return { retainedHeapAfterGcBytes: process.memoryUsage().heapUsed };
}

const send = process.send.bind(process);
process.send = (message, ...rest) => {
  if (message?.type === "done") {
    const memory = process.memoryUsage();
    const usage = process.resourceUsage();
    send({
      type: "bench-metrics",
      payload: {
        userCpuMs: usage.userCPUTime / 1000,
        systemCpuMs: usage.systemCPUTime / 1000,
        // On Windows maxRSS is the peak working set (KB) reported by the OS.
        peakWorkingSetBytes: usage.maxRSS * 1024,
        sampledPeakRssBytes: Math.max(peakRss, memory.rss),
        sampledPeakHeapUsedBytes: Math.max(peakHeapUsed, memory.heapUsed),
        resultJsonBytes: Buffer.byteLength(JSON.stringify(message.result)),
        // With --expose-gc only: what is still held after a full collection.
        ...(typeof global.gc === "function" && retainedAfterGc())
      }
    });
  }
  return send(message, ...rest);
};

// Tests only: a module that changes what the scanner sees (for example
// tests/helpers/large-file-ids.js).
if (process.env.BENCH_PRELOAD) require(process.env.BENCH_PRELOAD);

require(scannerPath);
