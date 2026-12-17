"use strict";

// Settings, History and Update rendered with lit-html (F8 of 1.15), in the
// real app: the DOM kept between renders, focus and scroll, keyboard, the
// legacy tabs around them, persistence, escaping, and the update flow against
// a simulated GitHub (no network). Profiles and fixtures under tmp/bench.

const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("@playwright/test");
const e2e = require("./support");
const { release, simulateGitHub } = require("../../bench/lib/fake-github");

const LEGACY_SCAN = require("../fixtures/legacy/scans/v1.14.1.json");
const GB = 1024 * e2e.MB;
const INJECTION = '<img src=x onerror="window.__pwned=1">';

test.describe.configure({ mode: "serial" });

// A saved report in the page's storage: the app opens on its overview.
async function openReport(page) {
  await page.evaluate((scan) => localStorage.setItem("disksnoop:lastScan", JSON.stringify(scan)), LEGACY_SCAN);
  await page.reload();
  await e2e.harness.waitReady(page);
  await page.waitForSelector(".nav-item[data-tab]");
}

// Marks every element of the open tab and of the shell, then watches #app.
async function watch(page) {
  return page.evaluate(() => {
    const app = document.querySelector("#app");
    const marked = [...document.querySelectorAll(".tab-root *")];
    const shell = [".window", ".content", ".tab-root", ".sidebar", ".app-header"].map((selector) => document.querySelector(selector));
    const records = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(app, { childList: true, subtree: true, attributes: true, characterData: true });
    window.__f8 = { marked, shell, records, observer };
    return marked.length;
  });
}

// What changed since watch(): mutations by kind, marked elements still in the
// page, and whether the shell elements are the same objects.
async function changes(page) {
  return page.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { marked, shell, records, observer } = window.__f8;
    observer.disconnect();
    const count = (type) => records.filter((record) => record.type === type).length;
    const nodes = (key) => records.reduce((sum, record) => sum + [...record[key]].filter((node) => node.nodeType === 1).length, 0);
    const selectors = [".window", ".content", ".tab-root", ".sidebar", ".app-header"];
    return {
      childList: count("childList"),
      attributes: count("attributes"),
      text: count("characterData"),
      added: nodes("addedNodes"),
      removed: nodes("removedNodes"),
      kept: marked.filter((element) => element.isConnected).length,
      sameShell: selectors.map((selector, index) => document.querySelector(selector) === shell[index])
    };
  });
}

// Clicks the active tab: renders again with the same state.
async function renderAgain(page) {
  await page.click(".nav-item.active");
}

// Event listeners (CDP) on the document and on every element of the open tab.
async function listenerCounts(page, cdp) {
  const count = async (expression) => {
    const { result } = await cdp.send("Runtime.evaluate", { expression });
    const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
    return listeners.length;
  };
  const elements = await page.evaluate(() => document.querySelectorAll(".tab-root, .tab-root *").length);
  let inTab = 0;
  for (let index = 0; index < elements; index += 1) inTab += await count(`document.querySelectorAll(".tab-root, .tab-root *")[${index}]`);
  return { document: await count("document"), window: await count("window"), inTab };
}

// The native <select> behind a custom select is hidden: change it as the
// custom select does.
async function chooseLanguage(page, language) {
  await page.evaluate((value) => {
    const select = document.querySelector('select[data-field="language"]');
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, language);
  await page.waitForFunction((value) => document.documentElement.lang === value, language);
}

function readSettings(profile) {
  return JSON.parse(fs.readFileSync(path.join(profile.userData, "settings.json"), "utf8"));
}

async function waitForSetting(profile, check) {
  await expect.poll(() => check(readSettings(profile)), { timeout: 10000 }).toBe(true);
}

test("Configurações: render incremental, teclado, foco, rolagem, persistência e abas legadas ao redor", async () => {
  const profile = e2e.newProfile("tabs-settings");
  const ignored = [`C:\\Dados\\${INJECTION}`, "D:\\Histórico & Quarentena"];
  const seed = { "settings.json": e2e.settings({ language: "pt-BR", theme: "dark", ignoredPaths: ignored, largeFileSize: GB }) };
  let session = await e2e.start(profile, seed);
  try {
    let { page } = session;
    page.setDefaultTimeout(20000);
    await openReport(page);
    await e2e.openTab(page, "settings");
    await expect(page.locator(".tab-root[data-i18n-managed=settings] .settings-view h1")).toHaveText("Configurações");

    // 1. A render with the same state changes nothing in the page.
    const marked = await watch(page);
    expect(marked).toBeGreaterThan(80);
    await renderAgain(page);
    expect(await changes(page)).toEqual({ childList: 0, attributes: 0, text: 0, added: 0, removed: 0, kept: marked, sameShell: [true, true, true, true, true] });

    // 2. Theme: the cards stay; only classes and the check icon change.
    await watch(page);
    await page.evaluate(() => { window.__card = document.querySelector('[data-action="select-theme"][data-value="paper"]'); });
    await page.click('[data-action="select-theme"][data-value="paper"]');
    await expect(page.locator("html")).toHaveAttribute("data-theme", "paper");
    let diff = await changes(page);
    expect(await page.evaluate(() => document.querySelector('[data-action="select-theme"][data-value="paper"]') === window.__card)).toBe(true);
    expect(diff.kept).toBeGreaterThanOrEqual(marked - 2);
    await waitForSetting(profile, (saved) => saved.theme === "paper");

    // 3. Language, with the keyboard, through the custom select: the trigger
    // keeps the focus and every element of the tab stays.
    const beforeLanguage = await watch(page);
    await page.focus(".language-select .custom-select-trigger");
    await page.evaluate(() => { window.__trigger = document.activeElement; });
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(".custom-select-menu")).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.locator(".settings-view h1")).toHaveText("Settings");
    diff = await changes(page);
    expect(diff.kept).toBe(beforeLanguage);
    expect(diff.sameShell.slice(0, 3)).toEqual([true, true, true]);
    expect(await page.evaluate(() => document.activeElement === window.__trigger)).toBe(true);
    await expect(page.locator(".language-select .custom-select-value")).toHaveText("English");
    await expect(page.locator(".language-select .custom-select-trigger")).toHaveAttribute("aria-label", "Interface language: English");
    await expect(page.locator(".settings-categories")).toHaveAttribute("aria-label", "Settings categories");
    expect(await page.evaluate(() => document.documentElement.lang)).toBe("en-US");
    await waitForSetting(profile, (saved) => saved.language === "en-US");

    // 4. Sections: the category buttons stay.
    await watch(page);
    await page.click('[data-action="settings-section"][data-section="analysis"]');
    diff = await changes(page);
    expect(await page.locator(".settings-categories button.active").getAttribute("data-section")).toBe("analysis");
    expect(await page.evaluate(() => {
      const nav = document.querySelector(".settings-categories");
      const current = [nav, ...nav.querySelectorAll("*")];
      return current.every((element) => window.__f8.marked.includes(element));
    })).toBe(true);

    // 5. A select of the tab, with the keyboard: the value is saved and the
    // focus stays on the same trigger.
    const sizeTrigger = 'select[data-setting="largeFileSize"] + .custom-select-trigger';
    await page.focus(sizeTrigger);
    await page.evaluate(() => { window.__trigger = document.activeElement; });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(page.locator(`${sizeTrigger} .custom-select-value`)).toHaveText("10 GB");
    expect(await page.evaluate(() => document.activeElement === window.__trigger)).toBe(true);
    await waitForSetting(profile, (saved) => saved.largeFileSize === 10 * GB);

    // 6. A checkbox with the keyboard, scrolled down: focus and scroll stay.
    await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 700));
    await page.waitForFunction(() => window.innerHeight <= 700);
    const checkbox = '[data-setting-toggle="detectOldArchives"]';
    await page.focus(checkbox);
    await page.evaluate(() => { const content = document.querySelector(".content"); content.scrollTop = content.scrollHeight; window.__scroll = content.scrollTop; window.__checkbox = document.activeElement; });
    expect(await page.evaluate(() => window.__scroll)).toBeGreaterThan(0);
    await page.keyboard.press("Space");
    await waitForSetting(profile, (saved) => saved.detectOldArchives === false);
    expect(await page.evaluate(() => ({ focus: document.activeElement === window.__checkbox, checked: window.__checkbox.checked, scroll: document.querySelector(".content").scrollTop === window.__scroll }))).toEqual({ focus: true, checked: false, scroll: true });
    await session.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), e2e.harness.WINDOW_SIZE);

    // 7. User data in the tab is text, not markup, and stays untranslated.
    await page.click('[data-action="settings-section"][data-section="scope"]');
    const rows = await page.$$eval(".path-row span[translate=no]", (items) => items.map((item) => item.textContent));
    expect(rows).toEqual(ignored);
    expect(await page.evaluate(() => ({ img: document.querySelectorAll(".tab-root img").length, pwned: window.__pwned === undefined }))).toEqual({ img: 0, pwned: true });
    await expect(page.locator(".path-row button").first()).toHaveAttribute("title", "Open");

    // 8. Accent: the native picker previews (same input, not saved) and
    // saves on "change".
    await page.click('[data-action="settings-section"][data-section="appearance"]');
    await page.evaluate(() => {
      const input = document.querySelector('[data-action="select-accent-custom"]');
      window.__input = input;
      input.value = "#123456";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(page.locator("[data-accent-preview]")).toHaveAttribute("style", /background: (#123456|rgb\(18, 52, 86\))/);
    expect(await page.evaluate(() => document.querySelector('[data-action="select-accent-custom"]') === window.__input)).toBe(true);
    expect(readSettings(profile).appearance?.customAccent ?? null).toBe(null);
    await page.evaluate(() => window.__input.dispatchEvent(new Event("change", { bubbles: true })));
    await waitForSetting(profile, (saved) => saved.appearance?.customAccent === "#123456");
    await expect(page.locator('[data-action="reset-accent"]')).toBeVisible();
    await expect(page.locator("[data-accent-preview]")).not.toHaveAttribute("style", /./);

    // 9. Around the legacy tabs: one shell, a lit-html root only in the
    // migrated tabs, and no listener added by renders or tab changes.
    const cdp = await page.context().newCDPSession(page);
    const before = await listenerCounts(page, cdp);
    const shell = await page.evaluateHandle(() => document.querySelector(".window"));
    for (const tab of ["overview", "settings", "quarantine", "history", "folders", "updates", "settings", "candidates", "settings"]) {
      await e2e.openTab(page, tab);
      const migrated = ["settings", "history", "updates"].includes(tab);
      expect(await page.evaluate((root) => ({ shell: document.querySelector(".window") === root, roots: document.querySelectorAll(".tab-root").length, owner: document.querySelector("[data-i18n-managed]")?.getAttribute("data-i18n-managed") || "" }), shell)).toEqual({ shell: true, roots: migrated ? 1 : 0, owner: migrated ? tab : "" });
      await renderAgain(page);
    }
    expect(await listenerCounts(page, cdp)).toEqual(before);
    // The custom-select triggers are the only elements of the tab with
    // listeners: click and keydown, once each.
    expect(before.inTab).toBe(2 * await page.locator(".tab-root .custom-select-trigger").count());

    // 10. Persisted after a restart.
    await session.app.close();
    session = await e2e.start(profile);
    page = session.page;
    await page.waitForSelector(".nav-item[data-tab]");
    await e2e.openTab(page, "settings");
    await expect(page.locator(".settings-view h1")).toHaveText("Settings");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "paper");
    await page.click('[data-action="settings-section"][data-section="analysis"]');
    await expect(page.locator(`${sizeTrigger} .custom-select-value`)).toHaveText("10 GB");
    expect(await page.locator(checkbox).isChecked()).toBe(false);

    // 11. Restore settings (confirmation dialog): a value set outside the
    // controls reaches them, triggers included.
    await page.click('[data-action="settings-section"][data-section="maintenance"]');
    await page.click('[data-action="reset-settings"]');
    await page.click('[data-action="modal-confirm"]');
    await page.click('[data-action="settings-section"][data-section="analysis"]');
    await expect(page.locator(`${sizeTrigger} .custom-select-value`)).not.toHaveText("10 GB");
    expect(await page.locator(checkbox).isChecked()).toBe(true);
    expect(session.problems).toEqual([]);
  } finally {
    await session.app.close();
  }
});

test("Histórico: relatórios antigos, indisponíveis e malformados, carregar, limpar e render incremental", async () => {
  const profile = e2e.newProfile("tabs-history");
  const old = { id: String(LEGACY_SCAN.id), date: LEGACY_SCAN.finishedAt, drive: "D:", durationMs: 4200, freeBefore: 50 * GB, freeAfter: 52 * GB, candidates: 12, duplicates: 3, skipped: 1, reviewable: 3 * GB, movedToQuarantine: GB, restoredFromQuarantine: 0, permanentlyDeleted: 0 };
  const history = [
    { id: `x"'><b>${INJECTION}`, date: "not a date", drive: `<b>Z:</b>${INJECTION}`, durationMs: "abc", freeBefore: null, freeAfter: "x", candidates: "<i>9</i>", reviewable: -5 },
    { ...old, id: "missing-report", date: "2026-12-10T10:00:00Z" },
    old
  ];
  const seed = {
    "settings.json": e2e.settings({ language: "pt-BR" }),
    "history.json": history,
    "scan-snapshots.json": [{ id: old.id, date: old.date, drive: LEGACY_SCAN.drive, result: LEGACY_SCAN }]
  };
  const session = await e2e.start(profile, seed);
  try {
    const { page } = session;
    page.setDefaultTimeout(20000);
    await openReport(page);
    await e2e.openTab(page, "history");
    await expect(page.locator(".history-scan-card")).toHaveCount(3);

    // Malformed entries render as text, with no markup from the data.
    const first = page.locator(".history-scan-card").first();
    await expect(first.locator("p")).toContainText(`<b>Z:</b>${INJECTION}`);
    expect(await page.evaluate(() => ({
      tags: [...document.querySelectorAll(".tab-root img, .tab-root b, .tab-root i:not(.reviewable):not(.freed)")].length,
      pwned: window.__pwned === undefined
    }))).toEqual({ tags: 0, pwned: true });

    // The report with no snapshot cannot be loaded, in the list and the chart.
    const missing = page.locator(".history-scan-card").nth(1);
    await expect(missing.locator(".history-status")).toHaveText("Snapshot ausente");
    await expect(missing.locator("button")).toBeDisabled();
    // The malformed entry has no snapshot either.
    expect(await page.locator('g.history-timeline-point[aria-disabled="true"]').count()).toBe(2);
    await expect(first.locator("button")).toBeDisabled();

    // Same state: nothing changes.
    const marked = await watch(page);
    await renderAgain(page);
    expect(await changes(page)).toEqual({ childList: 0, attributes: 0, text: 0, added: 0, removed: 0, kept: marked, sameShell: [true, true, true, true, true] });

    // In English: texts change in place.
    await e2e.openTab(page, "settings");
    await chooseLanguage(page, "en-US");
    await e2e.openTab(page, "history");
    await expect(page.locator(".history-scan-card").nth(1).locator("button")).toHaveText("Unavailable");
    await expect(page.locator(".history-scan-card").nth(2).locator("button")).toHaveText("Load");
    await expect(page.locator(".history-scan-card").nth(2).locator("p")).toContainText("Drive D: ·");

    // The old report (from scan-snapshots.json, moved to scans/ at start) loads.
    await page.click(`.history-scan-card:nth-child(3) [data-action="load-history-scan"]`);
    await page.waitForFunction(() => document.querySelector(".nav-item.active")?.dataset.tab === "overview");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan")).id)).toBe(String(LEGACY_SCAN.id));

    // Clear history (confirmation dialog): the files and the tab are empty.
    await e2e.openTab(page, "settings");
    await page.click('[data-action="settings-section"][data-section="maintenance"]');
    await page.click('[data-action="clear-history"]');
    await page.click('[data-action="modal-confirm"]');
    await expect.poll(() => JSON.parse(fs.readFileSync(path.join(profile.userData, "history.json"), "utf8")).length).toBe(0);
    await e2e.openTab(page, "history");
    await expect(page.locator(".tab-root .empty-panel h3")).toHaveText("No scan recorded yet");
    expect(session.problems).toEqual([]);
  } finally {
    await session.app.close();
  }
});

test("Atualização: verificar, disponível, download com progresso parcial, integridade, erro de rede e notas", async () => {
  const profile = e2e.newProfile("tabs-updates");
  const seed = { "settings.json": e2e.settings({ language: "pt-BR" }) };
  // Portable: the assisted flow (verified download, then the user opens it).
  const session = await e2e.start(profile, seed, { env: { PORTABLE_EXECUTABLE_DIR: profile.root } });
  try {
    const { page, app } = session;
    page.setDefaultTimeout(30000);
    await openReport(page);
    await e2e.openTab(page, "updates");

    // Before any check: the notes bundled with the app.
    await expect(page.locator(".update-changelog-card .muted").first()).toContainText("notas locais");
    await expect(page.locator(".update-changelog h3").first()).toBeVisible();

    const notes = `## Novidades\n- Mais rápido ${INJECTION}\n- &lt;script&gt;alert(1)&lt;/script&gt;\n## How to install\n- x`;
    await simulateGitHub(app, release({ notes }));
    await page.click(".update-technical-details summary");
    await page.click('[data-action="update-check"]');
    await expect(page.locator(".update-status-card h2")).toHaveText("DiskSnoop 1.99.0");
    await expect(page.locator(".update-status-card .status-pill")).toHaveText("Atualização disponível");
    const items = await page.$$eval(".update-changelog li", (list) => list.map((item) => item.textContent));
    // Tags in the notes are removed (decoded ones too) before the text is bound.
    expect(items).toEqual(["Mais rápido", "alert(1)"]);
    expect(await page.evaluate(() => ({ img: document.querySelectorAll(".tab-root img, .tab-root script").length, pwned: window.__pwned === undefined }))).toEqual({ img: 0, pwned: true });

    // Download: the progress changes only the bar, the percentage and the
    // button text; the sidebar keeps its elements; the details stay open.
    const marked = await watch(page);
    const navItems = await page.evaluateHandle(() => [...document.querySelectorAll(".nav-item")]);
    await page.click('[data-action="update-download"]');
    await expect(page.locator('[data-action="update-open-downloaded"]')).toBeVisible();
    const diff = await changes(page);
    const progressRenders = await page.evaluate(() => window.__f8.records.filter((record) => record.type === "attributes" && record.target.classList.contains("progress-fill")).length);
    expect(progressRenders).toBeGreaterThan(5);
    expect(await page.evaluate((list) => list.every((item) => item.isConnected), navItems)).toBe(true);
    expect(await page.locator(".update-technical-details").evaluate((details) => details.open)).toBe(true);
    // Kept: everything except the action buttons, which change with the
    // state (available → downloading → downloaded).
    expect(diff.kept).toBeGreaterThan(marked - 40);
    const state = await page.evaluate(() => window.diskScope.getUpdateState());
    expect(state.status).toBe("downloaded");
    expect(state.downloaded.integrity).toBeTruthy();
    expect(fs.existsSync(state.downloaded.path)).toBe(true);
    await expect(page.locator(".nav-item[data-tab=updates] .nav-badge")).toHaveText("Baixado");

    // A file that does not match SHA256SUMS.txt is refused.
    await simulateGitHub(app, release({ version: "1.99.1", tamper: true, notes }));
    await page.evaluate(() => window.diskScope.checkForUpdates({ manual: true }));
    await expect(page.locator(".update-status-card h2")).toHaveText("DiskSnoop 1.99.1");
    await page.click('[data-action="update-download"]');
    await expect(page.locator(".update-status-card .status-pill")).toHaveText("Erro ao verificar");
    await expect(page.locator('[data-action="update-check"]')).toHaveText("Tentar novamente");
    expect(fs.readdirSync(path.join(profile.userData, "Updates")).filter((name) => name.endsWith(".download"))).toEqual([]);

    // Network down: offline state; the requests never left the simulation.
    await simulateGitHub(app, {});
    await page.click('[data-action="update-check"]');
    await expect(page.locator(".update-status-card .status-pill")).toHaveText("Offline");
    await expect(page.locator('[data-action="update-check"]')).toHaveText("Verificar novamente");
    const requested = await app.evaluate(() => globalThis.__simulatedGitHub.requested);
    expect(requested.every((url) => /^https:\/\/(api\.github\.com|github\.com|objects\.githubusercontent\.com)\//.test(url))).toBe(true);

    // Same state: nothing changes.
    const again = await watch(page);
    await renderAgain(page);
    expect(await changes(page)).toEqual({ childList: 0, attributes: 0, text: 0, added: 0, removed: 0, kept: again, sameShell: [true, true, true, true, true] });
    expect(session.problems).toEqual([]);
  } finally {
    await session.app.close();
  }
});
