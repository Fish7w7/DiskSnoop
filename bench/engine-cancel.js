"use strict";

// Time from a cancel request to the end of the scanner process and of the
// native engine, during a scan. node bench/engine-cancel.js [--target dir]

const path = require("node:path");
const { execFileSync } = require("node:child_process");
const common = require("./lib/common");
const { runScanner } = require("./lib/scanner-run");

const args = common.parseArgs(process.argv.slice(2), { target: "C:\\Windows", runs: "5" });

async function cancelOnce(engine) {
  let run;
  const child = await new Promise((onChild) => {
    run = runScanner({ scannerPath: path.join(common.REPO_ROOT, "src", "scanner", "scanner.js"), root: args.target, engine, onChild });
    run.catch(() => {});
  });
  await new Promise((resolve) => child.on("message", (message) => { if (message.type === "progress" && message.payload.files > 2000) resolve(); }));
  const started = performance.now();
  let answeredMs = 0;
  child.on("message", (message) => { if (message.type === "error") answeredMs ||= performance.now() - started; });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.send({ type: "cancel" });
  await exited;
  const exitMs = performance.now() - started;
  const left = Number(execFileSync("powershell.exe", ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${child.pid} AND Name='disksnoop-engine.exe'").Count`], { encoding: "utf8" }));
  return { answeredMs, exitMs, left };
}

async function main() {
  const report = { kind: "engine-cancel", target: args.target, environment: common.environment() };
  for (const [name, engine] of [["node", undefined], ["native", { mode: "native" }]]) {
    const runs = [];
    for (let index = 0; index < Number(args.runs); index += 1) runs.push(await cancelOnce(engine));
    report[name] = { answeredMs: common.summarize(runs.map((run) => run.answeredMs)), exitMs: common.summarize(runs.map((run) => run.exitMs)), helpersLeft: runs.reduce((sum, run) => sum + run.left, 0) };
    console.log(name, JSON.stringify(report[name]));
  }
  common.writeJson(path.join(common.OUT_ROOT, "engine-cancel.json"), report);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
