"use strict";

// Smoke tests of the real app: boot, isolation, CSP, navigation blocking,
// a real scan, every tab in both languages, the five themes, quarantine
// move/restore through the preload API, and the single-instance lock.

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { test, expect } = require("@playwright/test");
const e2e = require("./support");

test("inicia sem erros nem violações de CSP, com o renderer isolado", async () => {
  const profile = e2e.newProfile("boot");
  const { app, page, problems } = await e2e.start(profile, { "settings.json": e2e.settings() });
  try {
    expect(page.url()).toMatch(/^file:\/\/\/.*\/src\/renderer\/index\.html(?:\?|$)/);
    const isolation = await page.evaluate(() => ({
      require: typeof require,
      process: typeof process,
      module: typeof module,
      bridge: typeof window.diskScope,
      ipcRenderer: typeof window.diskScope?.ipcRenderer,
      // Renderer internals stay inside the bundle, not on window.
      render: typeof window.render,
      state: typeof window.state,
      scripts: [...document.scripts].map((script) => script.getAttribute("src"))
    }));
    expect(isolation).toEqual({
      require: "undefined",
      process: "undefined",
      module: "undefined",
      bridge: "object",
      ipcRenderer: "undefined",
      render: "undefined",
      state: "undefined",
      // boot-status.js lives inside the boot screen, which the app replaces.
      scripts: ["./boot-theme-init.js", "./i18n.js", "./dist/renderer.bundle.js"]
    });
    // Boot and isolation checks produced no error and no CSP violation.
    expect([...problems]).toEqual([]);
    // CSP: code compiled from strings and inline scripts are refused. The
    // checks run in a later task, outside page.evaluate: DevTools evaluation
    // (allowUnsafeEvalBlockedByCSP) would otherwise allow eval while it runs.
    const csp = await page.evaluate(() => new Promise((resolve) => {
      const violations = [];
      document.addEventListener("securitypolicyviolation", (event) => violations.push(event.violatedDirective));
      setTimeout(() => {
        const result = {};
        try {
          // eslint-disable-next-line no-eval -- runs in the app page to prove the CSP refuses it
          eval("1 + 1");
          result.eval = "allowed";
        } catch (error) {
          result.eval = error.name;
        }
        try {
          // eslint-disable-next-line no-new-func -- runs in the app page to prove the CSP refuses it
          new Function("return 1")();
          result.newFunction = "allowed";
        } catch (error) {
          result.newFunction = error.name;
        }
        const inline = document.createElement("script");
        inline.textContent = "window.__inlineRan = true;";
        document.body.appendChild(inline);
        setTimeout(() => resolve({ ...result, inlineRan: window.__inlineRan === true, violations }), 200);
      }, 0);
    }));
    expect(csp.eval).toBe("EvalError");
    expect(csp.newFunction).toBe("EvalError");
    expect(csp.inlineRan).toBe(false);
    expect(csp.violations.length).toBeGreaterThanOrEqual(3);
    expect(csp.violations.every((directive) => directive.startsWith("script-src"))).toBe(true);
    // The expected violations above are logged by Chromium as console errors.
    problems.splice(0, problems.length, ...problems.filter((item) => !/Content Security Policy/i.test(item)));
    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const web = contents.getLastWebPreferences();
      return { sandbox: web.sandbox, contextIsolation: web.contextIsolation, nodeIntegration: web.nodeIntegration, webviewTag: web.webviewTag };
    });
    expect(prefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false });
    expect(problems).toEqual([]);
  } finally {
    await app.close();
  }
});

test("bloqueia novas janelas e navegação para fora do app", async () => {
  const profile = e2e.newProfile("navigation");
  const { app, page, problems } = await e2e.start(profile, { "settings.json": e2e.settings() });
  try {
    const opened = await page.evaluate(() => window.open("https://example.com/") === null);
    expect(opened).toBe(true);
    await page.evaluate(() => { window.location.href = "https://example.com/"; });
    await page.waitForTimeout(1000);
    expect(page.url()).toMatch(/^file:\/\//);
    expect(app.windows().length).toBe(1);
    expect(problems).toEqual([]);
  } finally {
    await app.close();
  }
});

test("scan real, as dez abas em pt-BR e en-US, e quarentena de ida e volta", async () => {
  const fixture = e2e.createScanFixture();
  const drive = path.parse(fixture.root).root.slice(0, 2).toUpperCase();
  const profile = e2e.newProfile("scan");
  const seed = { "settings.json": e2e.settings({ language: "pt-BR", includedPaths: [fixture.root] }) };
  let session = await e2e.start(profile, seed);
  try {
    const { page } = session;
    await page.click('[data-action="show-disks"]');
    await page.click(`[data-action="start-scan"][data-drive="${drive}"]`);
    await page.waitForSelector(".nav-item[data-tab]", { timeout: 120000 });
    const scan = await page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan")));
    expect(scan.files).toBe(fixture.fileCount);
    const candidate = scan.candidates.find((item) => item.path.toLowerCase() === fixture.candidatePath.toLowerCase());
    expect(candidate, "the old temporary file is a cleanup candidate").toBeTruthy();

    for (const tab of e2e.TABS) await e2e.openTab(page, tab);
    expect(await page.evaluate(() => document.documentElement.lang)).toBe("pt-BR");

    // Quarantine through the same preload API the interface uses.
    const moved = await page.evaluate((item) => window.diskScope.moveToQuarantine(item), { ...candidate, scanId: scan.id });
    expect(fs.existsSync(fixture.candidatePath)).toBe(false);
    expect(fs.existsSync(moved.quarantinePath)).toBe(true);
    expect(moved.status).toBe("Em quarentena");
    await page.evaluate((id) => window.diskScope.restoreQuarantine(id), moved.id);
    expect(fs.statSync(fixture.candidatePath).size).toBe(12 * e2e.MB);
    expect(fs.existsSync(moved.quarantinePath)).toBe(false);

    // A path outside the report (a protected system file) is refused.
    const refused = await page.evaluate(async (item) => {
      try {
        await window.diskScope.moveToQuarantine(item);
        return "moved";
      } catch (error) {
        return error.message;
      }
    }, { ...candidate, path: "C:\\Windows\\notepad.exe", name: "notepad.exe", scanId: scan.id });
    expect(refused).not.toBe("moved");
    expect(fs.existsSync("C:\\Windows\\notepad.exe")).toBe(true);

    // A report with more inaccessible paths than the scanner lists (500):
    // the exact total and a note that the list is partial, with numbers
    // formatted for the language.
    await page.evaluate(() => {
      const report = JSON.parse(localStorage.getItem("disksnoop:lastScan"));
      report.skipped = 1234;
      report.skippedPaths = Array.from({ length: 500 }, (_, index) => ({ path: `C:\\Locked\\item-${index}`, reason: "EPERM" }));
      localStorage.setItem("disksnoop:lastScan", JSON.stringify(report));
    });
    await page.reload();
    await e2e.harness.waitReady(page);
    await e2e.openTab(page, "overview");
    await expect(page.locator(".inaccessible-partial-note")).toContainText("500 de 1.234");
    await expect(page.locator(".inaccessible-partial-note")).toContainText("os outros 734 não foram registrados");
    expect(session.problems).toEqual([]);
    await session.app.close();

    // A record another version changed in a way 1.14.1 never does: it must
    // show as "needs review", with restore and delete blocked, and the error
    // the interface gets carries a code that is never shown.
    const recordsFile = path.join(profile.userData, "quarantine.json");
    const conflictPath = path.join(path.dirname(moved.quarantinePath), "f4-conflict.txt");
    fs.writeFileSync(conflictPath, "kept");
    const conflict = { id: "f4-conflict", v: 2, name: "f4-conflict.txt", originalPath: path.join(fixture.root, "Documentos", "f4-conflict.txt"), quarantinePath: conflictPath, quarantineRoot: moved.quarantineRoot, size: 4, movedAt: new Date().toISOString(), type: "Arquivos grandes", kind: "file", state: "quarantined", statusAtWrite: "Em quarentena", status: "Status editado manualmente", scanId: scan.id };
    fs.writeFileSync(recordsFile, JSON.stringify([...JSON.parse(fs.readFileSync(recordsFile, "utf8")), conflict]));

    // Same report in English, restored from the previous session.
    e2e.harness.seedFiles(profile.userData, { "settings.json": e2e.settings({ language: "en-US", includedPaths: [fixture.root] }) });
    session = await e2e.start(profile);
    await session.page.waitForSelector(".nav-item[data-tab]");
    for (const tab of e2e.TABS) await e2e.openTab(session.page, tab);
    expect(await session.page.evaluate(() => document.documentElement.lang)).toBe("en-US");
    await e2e.openTab(session.page, "overview");
    await expect(session.page.locator(".inaccessible-partial-note")).toContainText("500 of 1,234");
    await expect(session.page.locator(".inaccessible-partial-note")).toContainText("the other 734 weren't recorded");
    // The version shown comes from package.json, through the main process.
    expect(new URL(session.page.url()).searchParams.get("appVersion")).toBe(e2e.VERSION);
    await expect(session.page.locator(".sidebar-info")).toContainText(`v${e2e.VERSION}`);

    await e2e.openTab(session.page, "quarantine");
    await session.page.click('[data-action="select-quarantine"][data-id="f4-conflict"]');
    await expect(session.page.locator('[data-action="select-quarantine"][data-id="f4-conflict"]')).toContainText("Needs review");
    await expect(session.page.locator(".action-panel")).toContainText("Restoring and deleting are blocked");
    await expect(session.page.locator('[data-action="restore-quarantine"][data-id="f4-conflict"]')).toBeDisabled();
    await expect(session.page.locator('[data-action="delete-quarantine"][data-id="f4-conflict"]')).toBeDisabled();
    const shown = await session.page.evaluate(() => document.body.innerText);
    for (const internal of ["quarantine.conflict", "status-changed", "awaiting-verification", "error.quarantine", "pending-move"]) expect(shown).not.toContain(internal);
    const blocked = await session.page.evaluate(async () => {
      try {
        await window.diskScope.restoreQuarantine("f4-conflict");
        return null;
      } catch (error) {
        return { code: error.code, message: error.message };
      }
    });
    expect(blocked.code).toBe("quarantine.conflict");
    expect(blocked.message).toMatch(/restoring and deleting are blocked/i);
    expect(blocked.message).not.toContain("quarantine.conflict");
    expect(fs.readFileSync(conflictPath, "utf8")).toBe("kept");
    const stored = JSON.parse(fs.readFileSync(recordsFile, "utf8")).find((record) => record.id === "f4-conflict");
    expect(stored.status).toBe("Status editado manualmente");
    expect(stored.state).toBe("conflict");
    expect(session.problems).toEqual([]);
  } finally {
    await session.app.close().catch(() => {});
  }
});

test("os cinco temas abrem sem erros, sem tela preta e sem flash de outro tema", async () => {
  const { resolveBootBackground } = require("../../src/main/boot-theme");
  for (const theme of e2e.THEMES) {
    // A fresh profile per theme: the boot script prefers the theme the
    // renderer last saved (localStorage) over settings.json, so reusing one
    // profile would start each theme with the previous one (1.14.1 behavior,
    // only visible when settings.json is changed outside the app).
    const profile = e2e.newProfile(`theme-${theme}`);
    const { app, page, problems } = await e2e.start(profile, { "settings.json": e2e.settings({ theme }) });
    try {
      const applied = await page.evaluate(() => document.documentElement.dataset.theme);
      expect(applied).toBe(theme);
      // Before the first frame, the window is painted with the theme's color.
      const native = await app.evaluate(({ BrowserWindow, nativeTheme }) => ({
        background: BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(),
        dark: nativeTheme.shouldUseDarkColors
      }));
      expect(native.background).toBe(resolveBootBackground(theme, native.dark).toLowerCase());
      // Every frame from a fresh load until the app is ready has the theme's
      // brightness: no black frame in light themes, no white one in dark ones.
      // Playwright emulates a light color scheme by default; without it, the
      // "system" theme follows Windows, as it does for users.
      await page.emulateMedia({ colorScheme: null });
      expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(native.dark);
      const darkTheme = theme === "dark" || theme === "graphite" || (theme === "system" && native.dark);
      const frames = await e2e.bootFrames(page);
      expect(frames.length).toBeGreaterThan(0);
      for (const luminance of frames) {
        if (darkTheme) expect(luminance).toBeLessThan(0.35);
        else expect(luminance).toBeGreaterThan(0.65);
      }
      expect(problems).toEqual([]);
    } finally {
      await app.close();
    }
  }
});

test("uma segunda instância só foca a primeira e sai", async () => {
  const profile = e2e.newProfile("single-instance");
  const { app } = await e2e.start(profile, { "settings.json": e2e.settings() });
  try {
    const args = e2e.EXECUTABLE ? [`--user-data-dir=${profile.userData}`] : [e2e.common.REPO_ROOT, `--user-data-dir=${profile.userData}`];
    const second = spawn(e2e.EXECUTABLE || e2e.common.electronExecutable(), args, { stdio: "ignore", windowsHide: true });
    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        second.kill();
        reject(new Error("The second instance did not exit"));
      }, 20000);
      second.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    expect(exitCode).toBe(0);
    expect(app.windows().length).toBe(1);
    expect(await app.windows()[0].evaluate(() => Boolean(document.querySelector("#app .window")))).toBe(true);
  } finally {
    await app.close();
  }
});
