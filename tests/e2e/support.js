"use strict";

// Helpers for the end-to-end smoke tests. They reuse the benchmark harness
// (bench/lib/app-harness.js): isolated --user-data-dir under tmp/bench,
// checked before and after the app starts.

const fs = require("node:fs");
const path = require("node:path");
const common = require("../../bench/lib/common");
const harness = require("../../bench/lib/app-harness");

const MB = 1024 * 1024;
// E2E_VERSION: version of a packaged candidate (E2E_EXECUTABLE) built with another version.
const VERSION = process.env.E2E_VERSION || require("../../package.json").version;
const png = require("../../bench/lib/png");
const OLD_TIME = Date.UTC(2024, 0, 15) / 1000;
const EXECUTABLE = process.env.E2E_EXECUTABLE ? path.resolve(process.env.E2E_EXECUTABLE) : "";
const TABS = ["overview", "folders", "files", "candidates", "duplicates", "leftovers", "quarantine", "history", "updates", "settings"];
const THEMES = ["light", "dark", "paper", "graphite", "system"];

// A small folder to scan: one old 12 MB temporary file (a movable cleanup
// candidate) and a few ordinary files.
function createScanFixture(name = "e2e-fixture") {
  const root = path.join(common.BENCH_ROOT, name);
  common.resetOwnedDir(root);
  const files = {
    "Temp/sessao-antiga.tmp": 12 * MB,
    "Documentos/a.txt": 1200,
    "Documentos/b.txt": 3400,
    "Documentos/c.md": 800,
    "Projeto/package.json": 300,
    "Projeto/src/index.js": 2000
  };
  for (const [relative, size] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.alloc(size, 7));
    fs.utimesSync(target, OLD_TIME, OLD_TIME);
  }
  // + the owner marker written by resetOwnedDir.
  return { root, fileCount: Object.keys(files).length + 1, candidatePath: path.join(root, "Temp", "sessao-antiga.tmp") };
}

function newProfile(name) {
  const root = path.join(common.BENCH_ROOT, `e2e-${name}`);
  common.resetOwnedDir(root);
  return { root, userData: harness.userDataDir(root) };
}

function settings(overrides = {}) {
  return harness.benchSettings(overrides);
}

// Starts the app and records console errors, page errors and CSP violations
// from the first frame: listeners are attached, then the page is reloaded.
async function start(profile, seed = {}, { env = null } = {}) {
  harness.seedFiles(profile.userData, seed);
  const session = await harness.launch({ appDataRoot: profile.root, executablePath: EXECUTABLE, env });
  const problems = [];
  session.page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  session.page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  await harness.waitReady(session.page);
  await session.page.reload();
  await harness.waitReady(session.page);
  return { ...session, problems };
}

// Reloads the page and captures frames until the app is ready again.
// Returns the mean luminance (0..1) of each frame.
async function bootFrames(page) {
  const frames = [];
  const reload = page.reload();
  for (let index = 0; index < 60; index += 1) {
    // A screenshot can fail while the document is being replaced.
    const shot = await page.screenshot().catch(() => null);
    if (shot) frames.push(meanLuminance(png.decode(shot)));
    const ready = await page.evaluate(() => !document.querySelector("#app .boot-screen") && Boolean(document.querySelector("#app .window"))).catch(() => false);
    if (ready && index > 0) break;
  }
  await reload;
  return frames;
}

function meanLuminance(image) {
  const channels = image.pixels.length / (image.width * image.height);
  let sum = 0;
  let count = 0;
  for (let y = 0; y < image.height; y += 16) {
    for (let x = 0; x < image.width; x += 16) {
      const offset = (y * image.width + x) * channels;
      sum += (0.2126 * image.pixels[offset] + 0.7152 * image.pixels[offset + 1] + 0.0722 * image.pixels[offset + 2]) / 255;
      count += 1;
    }
  }
  return sum / count;
}

async function openTab(page, tab) {
  await page.click(`.nav-item[data-tab="${tab}"]`);
  await page.waitForFunction((target) => document.querySelector(".nav-item.active")?.dataset.tab === target, tab);
}

module.exports = { MB, VERSION, EXECUTABLE, TABS, THEMES, createScanFixture, newProfile, settings, start, openTab, bootFrames, harness, common };
