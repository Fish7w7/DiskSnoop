"use strict";

// Helpers for tests that run real child processes.

const { spawn } = require("node:child_process");
const path = require("node:path");
const { after } = require("node:test");

// Every child still running when the test file ends is killed, so a failed
// assertion (which skips the test's own cleanup) never leaves a child alive
// that would keep the test process from exiting.
const running = new Set();
after(() => {
  for (const child of running) child.kill("SIGKILL");
});

function track(child) {
  running.add(child);
  child.on("exit", () => running.delete(child));
  return child;
}

// Starts a Node child and resolves when a stdout line matches `ready`.
function startNode(script, args, ready, { timeout = 20000 } = {}) {
  const child = track(spawn(process.execPath, [path.join(__dirname, script), ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true }));
  const lines = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const matched = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child did not print ${ready}: ${stderr}`)), timeout);
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop();
      for (const line of parts) {
        lines.push(line.trim());
        if (ready && ready.test(line)) {
          clearTimeout(timer);
          resolve(line.trim());
        }
      }
    });
    child.on("exit", () => {
      clearTimeout(timer);
      if (ready) reject(new Error(`child exited before ${ready}: ${stderr}`));
    });
  });
  if (!ready) matched.catch(() => {});
  return { child, lines, exited, matched, stderr: () => stderr };
}

// Kills a child abruptly (TerminateProcess on Windows) and waits for it.
async function kill(handle) {
  handle.child.kill("SIGKILL");
  await handle.exited;
}

// Holds a file open without sharing (as an antivirus or another program
// can), so renames and deletes of it fail until released.
function lockFile(file, holdMs) {
  const script = `$f = [System.IO.File]::Open('${file.replace(/'/g, "''")}', 'Open', 'Read', 'None'); [Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); Start-Sleep -Milliseconds ${holdMs}; $f.Close()`;
  const child = track(spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true }));
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const locked = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("lock not acquired")), 30000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("LOCKED")) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return { locked, exited, child };
}

module.exports = { startNode, kill, lockFile };
