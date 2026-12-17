"use strict";

// F7 of 1.15: the interface is translated, user data is not. A real scan of a
// fixture whose file and folder names are interface texts ("Histórico",
// "Quarentena", "Configurações", "Duplicados", "Arquivos", "Atualização"...),
// with Unicode, special characters and English names, then the ten tabs in
// pt-BR and, after switching the language in Settings, in en-US.
//
// The big files are sparse (fsutil sparse setflag + truncate): their logical
// size fills the size filters of every tab while almost nothing is written to
// the disk. Everything lives under tmp/bench, with an isolated profile.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("@playwright/test");
const e2e = require("./support");

const GB = 1024 * e2e.MB;
const OLD_TIME = Date.UTC(2024, 0, 15) / 1000;
const NAMES = [
  "Histórico", "Quarentena", "Configurações", "Duplicados", "Arquivos", "Atualização",
  // Exact entries of the rendered-text dictionary.
  "Sistema", "Sobras", "Protegido", "Ativos", "Temporários",
  // Names that match its patterns ("^(.+) quarentena$", "^Disco (.+)$"...).
  "Backup quarentena", "Projeto restaurado", "Disco antigo", "Relatório estimado", "Status final",
  // English interface words, Unicode, symbols and escaped-looking text.
  "Settings", "History", "Files",
  "Ünïcode ção 日本 Ωμέγα", "Especial & 'x' #1 (cópia) [a] {b} %20", "Tom &amp; Jerry"
];
const LEFTOVER_NAMES = ["Quarentena", "Configurações", "Histórico"];
const QUARANTINED = ["Histórico", "Quarentena", "Especial & 'x' #1 (cópia) [a] {b} %20"];
const SETTINGS_SECTIONS = ["quarantine", "scope", "maintenance", "appearance"];
const pt = require("../../src/renderer/i18n/pt-BR.json").messages;
const en = require("../../src/renderer/i18n/en-US.json").messages;

function sparseFile(target, size) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "");
  const result = spawnSync("fsutil", ["sparse", "setflag", target], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`fsutil sparse setflag failed: ${result.stdout}${result.stderr}`);
  const fd = fs.openSync(target, "r+");
  try {
    fs.ftruncateSync(fd, size);
  } finally {
    fs.closeSync(fd);
  }
  fs.utimesSync(target, OLD_TIME, OLD_TIME);
}

function createFixture() {
  const root = path.join(e2e.common.BENCH_ROOT, "f7-fixture");
  e2e.common.resetOwnedDir(root);
  // Folder <name> with a file <name> (no extension): a large folder, a large
  // file and a cleanup candidate, all called exactly <name>.
  for (const name of NAMES) sparseFile(path.join(root, name, name), Math.round(1.1 * GB));
  // Possible app leftovers: folders under ...\AppData\Local\.
  for (const name of LEFTOVER_NAMES) sparseFile(path.join(root, "AppData", "Local", name, "data.bin"), 2 * e2e.MB);
  // A duplicate group called "Duplicados" (real content, compared by hash).
  for (const copy of ["A", "B"]) {
    const target = path.join(root, "Cópias", copy, "Duplicados");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.alloc(2 * e2e.MB, 3));
    fs.utimesSync(target, OLD_TIME, OLD_TIME);
  }
  return { root, ignored: path.join(root, "Ignorada Histórico") };
}

// What the page shows: the text of each element marked as data (and its
// title), and the visible text with and without those elements. aria-labels
// on marked elements are localized sentences ("Select <name>"), not data.
async function snapshot(page) {
  return page.evaluate(() => {
    const marked = [...document.querySelectorAll('[translate="no"]')];
    const data = marked.flatMap((element) => [element.textContent.trim(), element.getAttribute("title") || ""]).filter(Boolean);
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll('[translate="no"]').forEach((element) => element.remove());
    return { data, text: document.body.innerText, interfaceText: clone.innerText };
  });
}

function merge(parts) {
  return { data: parts.flatMap((part) => part.data), text: parts.map((part) => part.text).join("\n"), interfaceText: parts.map((part) => part.interfaceText).join("\n") };
}

// Topmost first: a dialog, then the content browser, then the detail panel.
async function closeOverlays(page) {
  for (const selector of ['[data-action="modal-cancel"]', '[data-action="close-content-preview"]', ".detail-overlay-close"]) {
    const close = page.locator(selector).first();
    if (await close.count()) await close.click();
  }
}

async function setSelect(page, field, value) {
  await page.evaluate(({ field, value }) => {
    const select = document.querySelector(`select[data-field="${field}"]`);
    select.value = String(value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, { field, value });
}

// The first row of each list is opened, so the detail panels are checked too.
const ROW = {
  overview: '[data-action="select-overview-candidate"]',
  folders: '[data-action="select-folder"]',
  files: '[data-action="select-file"]',
  candidates: '[data-action="select-candidate"]',
  duplicates: '[data-action="select-duplicate"]',
  leftovers: '[data-action="select-leftover"]',
  quarantine: '[data-action="select-quarantine"]'
};

async function visitTabs(page) {
  const result = {};
  for (const tab of e2e.TABS) {
    await closeOverlays(page);
    await e2e.openTab(page, tab);
    if (tab === "duplicates") await setSelect(page, "duplicateMinWaste", 0);
    const parts = [];
    if (ROW[tab]) {
      const row = page.locator(ROW[tab]).first();
      await expect(row, `${tab} has rows`).toBeVisible();
      await row.click();
    }
    if (tab === "settings") {
      for (const section of SETTINGS_SECTIONS) {
        await page.click(`[data-action="settings-section"][data-section="${section}"]`);
        parts.push(await snapshot(page));
      }
    } else {
      parts.push(await snapshot(page));
    }
    result[tab] = merge(parts);
    await closeOverlays(page);
  }
  return result;
}

function mentionsFixture(text, root) {
  return text.includes(root) || NAMES.some((name) => text.includes(name));
}

test("dados do usuário ficam intactos nas dez abas em pt-BR e en-US", async () => {
  const fixture = createFixture();
  const drive = path.parse(fixture.root).root.slice(0, 2).toUpperCase();
  const profile = e2e.newProfile("f7");
  const seed = {
    "settings.json": e2e.settings({
      language: "pt-BR",
      includedPaths: [fixture.root],
      ignoredPaths: [fixture.ignored],
      largeFolderSize: e2e.MB,
      duplicateFileSize: e2e.MB
    })
  };
  const session = await e2e.start(profile, seed);
  try {
    const { page, app } = session;
    page.setDefaultTimeout(20000);
    // "Copy path" goes to the system clipboard through the main process; the
    // test records the text instead of touching the user's clipboard.
    await app.evaluate(({ clipboard }) => {
      globalThis.__f7Clipboard = [];
      clipboard.writeText = (text) => globalThis.__f7Clipboard.push(text);
    });

    await page.click('[data-action="show-disks"]');
    await page.click(`[data-action="start-scan"][data-drive="${drive}"]`);
    await page.waitForSelector(".nav-item[data-tab]", { timeout: 120000 });
    const scan = await page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan")));
    for (const name of NAMES) {
      expect(scan.candidates.some((item) => item.name === name), `candidate ${name}`).toBe(true);
      expect(scan.largeFolders.some((item) => item.path === path.join(fixture.root, name)), `folder ${name}`).toBe(true);
    }
    for (const name of QUARANTINED) {
      const candidate = scan.candidates.find((item) => item.name === name);
      await page.evaluate((item) => window.diskScope.moveToQuarantine(item), { ...candidate, scanId: scan.id });
    }
    await page.reload();
    await e2e.harness.waitReady(page);
    const reportBefore = await page.evaluate(() => localStorage.getItem("disksnoop:lastScan"));
    const recordsFile = path.join(profile.userData, "quarantine.json");
    const recordsBefore = fs.readFileSync(recordsFile, "utf8");
    expect(JSON.parse(recordsBefore).map((record) => record.name).sort()).toEqual([...QUARANTINED].sort());

    const ptTabs = await visitTabs(page);

    // Switch the language the way the user does, in Settings > Appearance.
    await e2e.openTab(page, "settings");
    await page.click('[data-action="settings-section"][data-section="appearance"]');
    await setSelect(page, "language", "en-US");
    await page.waitForFunction(() => document.documentElement.lang === "en-US");
    const enTabs = await visitTabs(page);

    // 1. Switching the language changes no stored value.
    expect(await page.evaluate(() => localStorage.getItem("disksnoop:lastScan"))).toBe(reportBefore);
    expect(fs.readFileSync(recordsFile, "utf8")).toBe(recordsBefore);

    const errorCodes = await page.evaluate(() => window.diskSnoopCodes.ERROR_CODES);
    const keys = Object.keys(pt).filter((key) => /^[a-z]+\.[a-zA-Z.]+$/.test(key));
    for (const tab of e2e.TABS) {
      const before = ptTabs[tab];
      const after = enTabs[tab];
      // 2. The data shown is the same, character for character, in both languages.
      const ptData = before.data.filter((text) => mentionsFixture(text, fixture.root)).sort();
      const enData = after.data.filter((text) => mentionsFixture(text, fixture.root)).sort();
      expect(enData, `${tab}: data identical in pt-BR and en-US`).toEqual(ptData);
      // 3. No canonical code or message key reaches the screen.
      for (const text of [before.text, after.text]) {
        for (const code of errorCodes) expect(text, `${tab}: code ${code}`).not.toContain(`error.${code}`);
        for (const key of keys) expect(text, `${tab}: key ${key}`).not.toContain(key);
        for (const state of ["pending-move", "awaiting-verification", "status-changed", "quarantine.conflict"]) expect(text, `${tab}: ${state}`).not.toContain(state);
      }
    }

    // 4. Every fixture name is shown intact where the data is listed.
    const shown = (tab, value) => enTabs[tab].data.includes(value) && ptTabs[tab].data.includes(value);
    // Items moved to quarantine leave the report lists (and show in Quarantine).
    for (const name of NAMES.filter((item) => !QUARANTINED.includes(item))) {
      expect(shown("folders", name), `folders: ${name}`).toBe(true);
      expect(shown("files", name), `files: ${name}`).toBe(true);
      expect(shown("candidates", name), `candidates: ${name}`).toBe(true);
    }
    for (const name of QUARANTINED) expect(shown("quarantine", name), `quarantine: ${name}`).toBe(true);
    for (const name of LEFTOVER_NAMES) expect(shown("leftovers", name), `leftovers: ${name}`).toBe(true);
    expect(shown("duplicates", "Duplicados"), "duplicates: Duplicados").toBe(true);
    expect(shown("settings", fixture.ignored), "settings: ignored folder").toBe(true);
    expect(shown("settings", fixture.root), "settings: included folder").toBe(true);
    expect(enTabs.updates.data.some((text) => text.startsWith(profile.userData)), "updates: data folder").toBe(true);
    expect(QUARANTINED.some((name) => shown("quarantine", path.join(fixture.root, name, name))), "quarantine: origin path of the selected item").toBe(true);
    expect(enTabs.history.data.length, "history: drive marked as data").toBeGreaterThan(0);

    // 5. The interface is translated: navigation, and the interface text of
    // each tab with the data removed no longer has these Portuguese words.
    expect((await page.locator('.nav-item[data-tab="history"]').innerText()).trim()).toBe(en["nav.history"]);
    expect(ptTabs.history.interfaceText).toContain(pt["nav.history"]);
    for (const tab of e2e.TABS) {
      for (const word of ["Histórico", "Quarentena", "Duplicados", "Arquivos"]) {
        expect(enTabs[tab].interfaceText, `${tab}: interface text in en-US without "${word}"`).not.toContain(word);
      }
    }

    // 6. Search uses the original values, in English as in Portuguese.
    await e2e.openTab(page, "candidates");
    await page.fill('input[data-field="candidateSearch"]', "Configurações");
    await expect(page.locator('[data-action="select-candidate"] .candidate-copy strong')).toHaveText(["Configurações"]);
    await page.fill('input[data-field="candidateSearch"]', "History");
    await expect(page.locator('[data-action="select-candidate"] .candidate-copy strong')).toHaveText(["History"]);
    await page.fill('input[data-field="candidateSearch"]', "");
    // A search refreshes the table 32 ms later: wait for it, or it would
    // replace the next tab's search field while it is being filled.
    await expect(page.locator(".skeleton-table-row")).toHaveCount(0);
    await e2e.openTab(page, "files");
    await page.fill('input[data-field="fileSearch"]', "Arquivos");
    await expect(page.locator('[data-action="select-file"] .name-cell span[translate="no"]')).toHaveText(["Arquivos"]);
    await page.fill('input[data-field="fileSearch"]', "Files");
    await expect(page.locator('[data-action="select-file"] .name-cell span[translate="no"]')).toHaveText(["Files"]);
    await page.fill('input[data-field="fileSearch"]', "Atualização");

    // 7. "Copy path" copies the original path.
    await page.click('[data-action="select-file"]');
    await page.locator('[data-action="copy-path"]').first().click();
    await expect.poll(() => app.evaluate(() => globalThis.__f7Clipboard.at(-1))).toBe(path.join(fixture.root, "Atualização", "Atualização"));
    await closeOverlays(page);
    await page.fill('input[data-field="fileSearch"]', "");
    await expect(page.locator(".skeleton-table-row")).toHaveCount(0);

    // 7b. "Tirar dúvida" copies the original paths in English: names that are
    // dictionary entries or match its patterns are not translated.
    const copyDoubt = async (tab, field, search, row) => {
      await e2e.openTab(page, tab);
      if (field) await page.fill(`input[data-field="${field}"]`, search);
      await page.click(row);
      await page.locator('[data-action="copy-doubt"]').first().click();
      const text = await app.evaluate(() => globalThis.__f7Clipboard.at(-1));
      await closeOverlays(page);
      if (field) await page.fill(`input[data-field="${field}"]`, "");
      await expect(page.locator(".skeleton-table-row")).toHaveCount(0);
      return text;
    };
    const doubts = {
      candidate: await copyDoubt("candidates", "candidateSearch", "Backup quarentena", '[data-action="select-candidate"]'),
      folder: await copyDoubt("folders", "search", "Disco antigo", '[data-action="select-folder"]'),
      duplicate: await copyDoubt("duplicates", "duplicateSearch", "Duplicados", '[data-action="select-duplicate"]'),
      leftover: await copyDoubt("leftovers", "leftoversSearch", "Configurações", '[data-action="select-leftover"]')
    };
    expect(doubts.candidate).toContain(path.join(fixture.root, "Backup quarentena", "Backup quarentena"));
    expect(doubts.folder).toContain(path.join(fixture.root, "Disco antigo"));
    expect(doubts.duplicate).toContain(path.join(fixture.root, "Cópias", "A", "Duplicados"));
    expect(doubts.duplicate).toContain(path.join(fixture.root, "Cópias", "B", "Duplicados"));
    expect(doubts.leftover).toContain(path.join(fixture.root, "AppData", "Local", "Configurações"));
    for (const [context, text] of Object.entries(doubts)) {
      expect(text, `${context}: copied in English`).toContain(en["doubt.intro"].slice(0, 20));
      for (const translated of ["Backup quarantine", "Drive antigo", "\\Duplicates", "\\Settings"]) expect(text, `${context}: ${translated}`).not.toContain(translated);
    }

    // 8. The content browser lists the folder's own names.
    await e2e.openTab(page, "folders");
    await page.fill('input[data-field="search"]', "Configurações");
    await page.click('[data-action="select-folder"]');
    await page.click('[data-action="show-selected"]');
    await expect(page.locator('[data-action="select-content-item"] .name-cell span').last()).toHaveText("Configurações");
    await expect(page.locator(".content-preview header p")).toHaveText(path.join(fixture.root, "Configurações"));
    await closeOverlays(page);

    // 9. A dialog with data: the list of ignored folders, in English.
    await e2e.openTab(page, "settings");
    await page.click('[data-action="settings-section"][data-section="scope"]');
    await page.click('[data-action="show-ignored"]');
    await expect(page.locator("#app-modal-message")).toHaveText(en["settings.ignoredListMessage"].replace("{paths}", fixture.ignored));
    await closeOverlays(page);

    expect(session.problems).toEqual([]);
  } finally {
    await session.app.close().catch(() => {});
  }
});

test("translateTree: só o texto da interface muda; dados marcados e seus títulos ficam", async () => {
  const profile = e2e.newProfile("f7-tree");
  const session = await e2e.start(profile, { "settings.json": e2e.settings({ language: "en-US" }) });
  try {
    const result = await session.page.evaluate(() => {
      const root = document.createElement("div");
      root.innerHTML = [
        '<p title="Quarentena">Quarentena</p>',
        '<p translate="no" title="Quarentena">Quarentena<span title="Histórico" aria-label="Histórico">Histórico</span></p>',
        '<p>Origem: <bdi translate="no">D:\\x\\Backup quarentena</bdi></p>',
        '<button aria-label="Quarentena">x</button>',
        '<input placeholder="Buscar pasta..."><input translate="no" placeholder="Buscar pasta...">'
      ].join("");
      const counts = window.diskSnoopI18n.translateTree("en-US", root);
      const nodes = root.querySelectorAll("p, button, input");
      return {
        counts,
        first: [nodes[0].textContent, nodes[0].title],
        marked: [nodes[1].textContent, nodes[1].title, nodes[1].querySelector("span").title, nodes[1].querySelector("span").getAttribute("aria-label")],
        inline: nodes[2].querySelector("bdi").textContent,
        button: nodes[3].getAttribute("aria-label"),
        placeholders: [nodes[4].placeholder, nodes[5].placeholder],
        formatted: window.diskSnoopI18n.formatHtml("en-US", "quarantine.originLine", { path: "<img src=x onerror=alert(1)> & Quarentena" })
      };
    });
    expect(result.first).toEqual(["Quarantine", "Quarantine"]);
    expect(result.marked).toEqual(["QuarentenaHistórico", "Quarentena", "Histórico", "Histórico"]);
    expect(result.inline).toBe("D:\\x\\Backup quarentena");
    // aria-label is not translated by the walker (as in 1.14.1).
    expect(result.button).toBe("Quarentena");
    expect(result.placeholders).toEqual(["Search folder...", "Buscar pasta..."]);
    expect(result.counts.protectedSubtrees).toBe(3);
    expect(result.formatted).toBe('Origin: <bdi translate="no">&lt;img src=x onerror=alert(1)&gt; &amp; Quarentena</bdi>');
    expect(session.problems).toEqual([]);
  } finally {
    await session.app.close().catch(() => {});
  }
});
