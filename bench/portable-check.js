"use strict";

// Checks a real distributable executable (the Portable .exe, or the installed
// DiskSnoop.exe of the Setup) that Playwright cannot launch itself: the
// Portable is a self-extracting stub that starts the app. The app is started
// with an isolated --user-data-dir and --remote-debugging-port, and the page
// is driven over CDP:
//   boot, CSP and renderer isolation, build mode, a real scan of a small
//   fixture, the three lit-html tabs (no-op render keeps the DOM, persistent
//   shell), language and theme saved, history kept after a restart, and the
//   single-instance lock (a second start exits and the window stays one).
//
//   node bench/portable-check.js --exe <path> [--label portable] [--mode Portable]
//
// Only the processes it starts are stopped (by their process tree).

const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { chromium } = require("@playwright/test");
const common = require("./lib/common");
const harness = require("./lib/app-harness");

const args = common.parseArgs(process.argv.slice(2), { label: "portable", mode: "Portable" });
if (!args.exe) throw new Error("--exe is required");
const exe = path.resolve(args.exe);
const root = path.join(common.BENCH_ROOT, `exe-check-${args.label}`);
const userData = harness.userDataDir(root);
const fixture = path.join(common.BENCH_ROOT, `exe-check-${args.label}-fixture`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

function createFixture() {
  common.resetOwnedDir(fixture);
  const old = Date.UTC(2024, 0, 15) / 1000;
  for (const [relative, size] of [["Temp/sessao-antiga.tmp", 12 * 1024 * 1024], ["Documentos/a.txt", 1200], ["Projeto/src/index.js", 2000]]) {
    const target = path.join(fixture, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.alloc(size, 7));
    fs.utimesSync(target, old, old);
  }
}

let port = 9400;
async function start() {
  port += 1;
  const launched = launch();
  return launched;
}

async function launch() {
  const child = spawn(exe, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], { detached: false, stdio: "ignore", windowsHide: false });
  try {
    return await connect(child);
  } catch (error) {
    stop({ child });
    throw error;
  }
}

async function connect(child) {
  const deadline = Date.now() + 90000;
  let browser = null;
  while (!browser) {
    if (Date.now() > deadline) throw new Error("The app did not open its debugging port");
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (!browser) await sleep(500);
  }
  let page = null;
  while (!page) {
    page = browser.contexts().flatMap((context) => context.pages()).find((item) => new URL(item.url()).pathname.endsWith("/index.html")) || null;
    if (!page) await sleep(250);
    if (Date.now() > deadline) throw new Error("No app window");
  }
  const problems = [];
  page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
  page.on("pageerror", (error) => problems.push(error.message));
  await harness.waitReady(page, 60000);
  return { child, browser, page, problems };
}

function stop(session) {
  spawnSync("taskkill", ["/PID", String(session.child.pid), "/T", "/F"], { stdio: "ignore" });
}

// Closes the window as a user would (the app quits with its last window and
// Chromium flushes localStorage); forced only if the app doesn't exit.
async function close(session) {
  const page = session.browser.contexts().flatMap((context) => context.pages()).find((item) => new URL(item.url()).pathname.endsWith("/index.html"));
  await page?.evaluate(() => setTimeout(() => window.close(), 0)).catch(() => {});
  const exited = await processGone(session.child, 15000);
  await session.browser.close().catch(() => {});
  if (!exited) stop(session);
  return exited;
}

async function processGone(child, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return true;
    await sleep(200);
  }
  return child.exitCode !== null;
}

async function openTab(page, tab) {
  await page.click(`.nav-item[data-tab="${tab}"]`);
  await page.waitForFunction((target) => document.querySelector(".nav-item.active")?.dataset.tab === target, tab);
}

// A click on the active tab: nothing in the tab or the shell may change.
async function noopKeepsDom(page) {
  return page.evaluate(async () => {
    const app = document.querySelector("#app");
    const marked = [...app.querySelectorAll("*")];
    const records = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(app, { childList: true, subtree: true, attributes: true, characterData: true });
    document.querySelector(".nav-item.active").click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    records.push(...observer.takeRecords());
    observer.disconnect();
    return { mutations: records.length, kept: marked.filter((element) => element.isConnected).length, total: marked.length };
  });
}

async function main() {
  if (!fs.existsSync(exe)) throw new Error(`Missing ${exe}`);
  common.resetOwnedDir(root);
  createFixture();
  harness.seedFiles(userData, { "settings.json": harness.benchSettings({ language: "pt-BR", theme: "light", includedPaths: [fixture] }) });
  let session = await start();
  try {
    const { page } = session;
    const reported = await page.evaluate(() => window.diskScope.appPaths().then((paths) => paths.userData).catch(() => ""));
    check("userData isolado", !reported || path.resolve(reported).toLowerCase() === path.resolve(userData).toLowerCase(), reported);
    // In a later task, as tests/e2e/smoke.spec.js does: DevTools evaluation
    // allows eval while it runs.
    const csp = await page.evaluate(() => new Promise((resolve) => {
      const violations = [];
      document.addEventListener("securitypolicyviolation", (event) => violations.push(event.violatedDirective));
      setTimeout(() => {
        const out = { require: typeof window.require, process: typeof window.process };
        try {
          // eslint-disable-next-line no-eval -- runs in the app page to prove the CSP refuses it
          eval("1 + 1");
          out.eval = "allowed";
        } catch (error) {
          out.eval = error.name;
        }
        try {
          // eslint-disable-next-line no-new-func -- runs in the app page to prove the CSP refuses it
          new Function("return 1")();
          out.newFunction = "allowed";
        } catch (error) {
          out.newFunction = error.name;
        }
        const inline = document.createElement("script");
        inline.textContent = "window.__inlineRan = true;";
        document.body.appendChild(inline);
        setTimeout(() => resolve({ ...out, inlineRan: window.__inlineRan === true, violations: violations.length }), 200);
      }, 0);
    }));
    check("CSP bloqueia eval, new Function e script inline; sem require/process no renderer", csp.newFunction === "EvalError" && csp.eval === "EvalError" && !csp.inlineRan && csp.violations >= 3 && csp.require === "undefined" && csp.process === "undefined", JSON.stringify(csp));
    // The expected violations are logged by Chromium as console errors.
    await new Promise((resolve) => setTimeout(resolve, 200));
    session.problems.splice(0, session.problems.length, ...session.problems.filter((item) => !/Content Security Policy/i.test(item)));

    // A real scan of the fixture, through the interface.
    const drive = path.parse(fixture).root.slice(0, 2).toUpperCase();
    await page.click('[data-action="show-disks"]');
    await page.click(`[data-action="start-scan"][data-drive="${drive}"]`);
    await page.waitForSelector(".nav-item[data-tab]", { timeout: 180000 });
    const scan = await page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan")));
    const candidate = scan.candidates.find((item) => item.path.toLowerCase().endsWith("sessao-antiga.tmp"));
    check("scanner: relatório com o candidato da fixture", scan.files >= 3 && Boolean(candidate), `${scan.files} arquivos`);

    // Persistent shell and the three lit-html tabs.
    const shell = await page.evaluateHandle(() => document.querySelector(".window"));
    for (const tab of ["settings", "history", "updates", "overview", "settings"]) {
      await openTab(page, tab);
      const same = await page.evaluate((element) => document.querySelector(".window") === element, shell);
      if (!["settings", "history", "updates"].includes(tab)) continue;
      const root = await page.evaluate(() => document.querySelector(".tab-root")?.getAttribute("data-i18n-managed") || "");
      const noop = await noopKeepsDom(page);
      check(`aba ${tab}: raiz lit-html, shell mantido, render sem mudanças não altera o DOM`, same && root === tab && noop.mutations === 0 && noop.kept === noop.total, JSON.stringify(noop));
    }
    await openTab(page, "history");
    check("Histórico mostra o scan", (await page.locator(".history-scan-card").count()) === 1);
    await openTab(page, "updates");
    // The app-mode row of the technical details (a closed <details>: textContent,
    // not innerText). Not the whole tab: the release notes also mention "Portable".
    const mode = await page.locator(".update-technical-details .update-detail-row").first().textContent().catch(() => "");
    const expected = args.mode === "Setup" ? /Instalado|Installed/ : new RegExp(args.mode);
    check(`Atualização: modo ${args.mode}`, expected.test(mode), mode.replace(/\s+/g, " ").trim());

    // Language and theme, saved.
    await openTab(page, "settings");
    await page.click('[data-action="select-theme"][data-value="dark"]');
    await page.evaluate(() => {
      const select = document.querySelector('select[data-field="language"]');
      select.value = "en-US";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForFunction(() => document.documentElement.lang === "en-US" && document.querySelector(".settings-view h1")?.textContent === "Settings");
    await sleep(800);

    // Single instance: a second start exits, the first keeps one window.
    const second = spawn(exe, [`--user-data-dir=${userData}`], { stdio: "ignore" });
    const exited = await processGone(second, 30000);
    if (!exited) stop({ child: second });
    const windows = session.browser.contexts().flatMap((context) => context.pages()).filter((item) => new URL(item.url()).pathname.endsWith("/index.html")).length;
    check("instância única: a segunda sai e a janela continua uma", exited && windows === 1, `segunda saiu: ${exited}, janelas: ${windows}`);
    check("sem erros de console nem violações de CSP", session.problems.length === 0, session.problems.slice(0, 3).join(" | "));
    check("fecha normalmente pela janela", await close(session));
  } finally {
    await session.browser.close().catch(() => {});
    stop(session);
  }

  // Restart: language, theme, history and report kept.
  await sleep(1500);
  session = await start();
  try {
    const { page } = session;
    await page.waitForSelector(".nav-item[data-tab]", { timeout: 30000 });
    const saved = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
    const state = await page.evaluate(() => ({ lang: document.documentElement.lang, theme: document.documentElement.dataset.theme }));
    check("persistência: idioma e tema após reiniciar", saved.language === "en-US" && saved.theme === "dark" && state.lang === "en-US" && state.theme === "dark", JSON.stringify(state));
    await openTab(page, "history");
    await page.waitForSelector(".history-scan-card");
    check("persistência: histórico e snapshot após reiniciar", (await page.locator(".history-scan-card").count()) === 1 && fs.existsSync(path.join(userData, "scans", "index.json")));
    await page.click('.history-scan-card [data-action="load-history-scan"]');
    await page.waitForFunction(() => document.querySelector(".nav-item.active")?.dataset.tab === "overview");
    check("relatório do histórico carrega", true);
    check("sem erros de console na segunda abertura", session.problems.length === 0, session.problems.slice(0, 3).join(" | "));
  } finally {
    await session.browser.close().catch(() => {});
    stop(session);
  }

  const failed = results.filter((item) => !item.ok);
  common.writeJson(path.join(common.OUT_ROOT, `exe-check-${args.label}.json`), { exe, size: fs.statSync(exe).size, date: new Date().toISOString(), results });
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
