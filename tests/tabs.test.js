const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { litString } = require("./helpers/lit-string");

// Tabs rendered with lit-html (F8 of 1.15). Their data functions and the
// structure of their templates, in Node. Rendering in the page (DOM kept
// between renders, focus, escaping) is tested in tests/e2e/tabs.spec.js.
const root = path.join(__dirname, "..");
const tabsDir = path.join(root, "src", "renderer", "tabs");
const load = (name) => import(pathToFileURL(path.join(tabsDir, name)).href);
globalThis.window = globalThis.window || {};
require("../src/renderer/i18n.js");
const i18n = globalThis.window.diskSnoopI18n;
const colorUtils = require("../src/renderer/color-utils.js");

const MB = 1024 * 1024;
const GB = 1024 * MB;

function context(overrides = {}, language = "en-US") {
  const state = {
    settings: { theme: "dark", language, largeFileSize: GB, largeFolderSize: GB, duplicateFileSize: 0, oldFileDays: 90, ignoredPaths: [], includedPaths: [], update: {} },
    settingsSection: "appearance",
    history: [],
    quarantine: [],
    scanResult: null,
    appPaths: { userData: "C:\\Users\\x\\AppData\\Roaming\\DiskSnoop", auditLog: "C:\\data\\audit-log.jsonl" },
    update: { status: "idle" },
    ...overrides.state
  };
  return {
    state,
    t: (key, params) => i18n.translate(language, key, params),
    parts: (key, params) => i18n.formatParts(language, key, params),
    language: () => language,
    appVersion: () => "1.14.1",
    compactBytes: (bytes) => `${Math.round(Number(bytes || 0) / MB)} MB`,
    fullDate: (value) => (value ? `date(${value})` : "-"),
    formatCount: (value) => String(value || 0),
    durationLabel: (ms) => `${Math.round(Number(ms || 0) / 1000)}s`,
    localizedRenderedText: (value) => i18n.translateRenderedText(language, value) || value,
    observedFreeDelta: () => null,
    totalQuarantined: () => 0,
    activeQuarantineCount: () => 0,
    hasCachedScan: () => false,
    ignoredPresetCount: () => 0,
    themeLabel: (theme) => `theme:${theme}`,
    languageOptions: [["Português (BR)", "pt-BR"], ["English", "en-US"]],
    accentPreviewStart: () => undefined,
    themeColorTokens: () => ({ background: "#101418", danger: "#e5484d", warning: "#f5a524", success: "#30a46c" }),
    colorUtils,
    localChangelog: () => ({}),
    ...overrides.ctx
  };
}

const settingsSection = async (section, overrides = {}) => {
  const { settingsView } = await load("settings.js");
  const ctx = context(overrides);
  ctx.state.settingsSection = section;
  return litString(settingsView(ctx));
};

test("ícones e ilustrações têm uma definição só, sem bindings, e o renderer usa a mesma marcação", async () => {
  const icons = await load("icons.js");
  assert.equal(icons.iconPathsMarkup("check"), '<path d="m5 12 4 4 10-10"/>');
  assert.equal(icons.iconPathsMarkup("chevron"), '<path d="m7 10 5 5 5-5"/>');
  assert.equal(icons.iconPathsMarkup("missing"), "");
  for (const kind of ["folder", "search", "history"]) {
    assert.match(icons.illustrationMarkup(kind), /^<svg viewBox="0 0 64 64"[^>]*stroke="currentColor"/);
  }
  assert.equal(icons.illustrationMarkup("unknown"), icons.illustrationMarkup("search"));
  assert.equal(litString(icons.icon("check", "x")), '<svg class="icon x" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>');
  const renderer = fs.readFileSync(path.join(root, "src", "renderer", "renderer.js"), "utf8");
  assert.doesNotMatch(renderer, /const iconPaths =|const emptyIllustrations =/);
  assert.match(renderer, /tabViews\.iconPathsMarkup\(name\)/);
});

test("Configurações: cinco temas em cards, oito cores fixas e o botão de restaurar só com cor salva", async () => {
  const { ACCENT_PRESETS, THEMES } = await load("settings-data.js");
  assert.deepEqual(THEMES, ["light", "dark", "paper", "graphite", "system"]);
  assert.deepEqual(ACCENT_PRESETS, ["#2f80ff", "#ff2e97", "#00c2a8", "#ff6b35", "#8b5cf6", "#f2c94c", "#e63946", "#38b000"]);
  const html = await settingsSection("appearance");
  for (const theme of THEMES) assert.match(html, new RegExp(`data-action="select-theme" data-value=${theme} type="button"`));
  assert.doesNotMatch(html, /data-field="theme"/);
  assert.equal((html.match(/data-action="select-accent" /g) || []).length, 8);
  assert.doesNotMatch(html, /reset-accent/);
  assert.match(html, /<div class="select-shell wide-select language-select"><select data-field="language" aria-label=Interface language>/);
  const custom = await settingsSection("appearance", { state: { settings: { theme: "dark", appearance: { customAccent: "#ff2e97" } } } });
  assert.match(custom, /data-action="reset-accent"/);
  assert.match(custom, /class="accent-swatch is-active" data-action="select-accent" data-value=#ff2e97/);
  // While the native picker previews a color, the reset button follows the
  // accent that was saved when the picker opened.
  const previewing = await settingsSection("appearance", {
    state: { settings: { theme: "dark", appearance: { customAccent: "#123456" } } },
    ctx: { accentPreviewStart: () => null }
  });
  assert.doesNotMatch(previewing, /reset-accent/);
  assert.match(previewing, /data-accent-preview style=background: #123456;/);
});

test("aviso de cor: contraste abaixo de 3:1 e cores próximas às de status, sem bloquear", async () => {
  const { accentWarningList } = await load("settings-data.js");
  const tokens = { background: "#ffffff", danger: "#e5484d", warning: "#f5a524", success: "#30a46c" };
  // Closer than 60 (RGB distance) to a status color: 59 warns, 61 does not.
  const status = (accent) => accentWarningList(accent, tokens, colorUtils).filter((item) => item.type === "status").map((item) => item.status);
  assert.deepEqual(status("#aa484d"), ["danger"]);
  assert.deepEqual(status("#a8484d"), []);
  assert.deepEqual(accentWarningList(null, tokens, colorUtils), []);
  assert.deepEqual(accentWarningList("#2f80ff", tokens, colorUtils), []);
  assert.deepEqual(accentWarningList("#f2c94c", tokens, colorUtils).map((item) => item.type), ["contrast", "status"]);
  assert.deepEqual(accentWarningList("#e5484e", { ...tokens, background: "#000000" }, colorUtils), [
    { type: "status", messageKey: "settings.accentWarningStatus", status: "danger" }
  ]);
  const html = await settingsSection("appearance", { state: { settings: { theme: "dark", appearance: { customAccent: "#e5484e" } } } });
  assert.match(html, /<div class="accent-warnings" data-accent-warnings>\s*<p class="accent-warning" data-warning-type=status>[\s\S]*similar to the app's danger color/);
  // Without warnings the container is empty, so the CSS rule :empty hides it.
  assert.match(await settingsSection("appearance"), /<div class="accent-warnings" data-accent-warnings><\/div>/);
});

test("Configurações: limites, sete detectores, atalhos e listas de pastas com os dados marcados", async () => {
  const analysis = await settingsSection("analysis");
  assert.equal((analysis.match(/data-setting-toggle=/g) || []).length, 7);
  for (const field of ["detectNodeModules", "detectBuildCaches", "detectOldInstallers", "detectOldDownloads", "detectOldArchives", "detectLogsAndTemps", "verifyDuplicateHashes"]) {
    assert.match(analysis, new RegExp(`data-setting-toggle=${field} `));
  }
  assert.match(analysis, /path context/);
  assert.match(analysis, /value=90 \.selected=true>90 days/);
  // duplicateFileSize 0 falls back to 50 MB, as before.
  assert.match(analysis, /value=52428800 \.selected=true>50 MB/);

  const shortcuts = await settingsSection("shortcuts");
  for (const keys of ["Ctrl + N", "/", "Esc", "↑ / ↓", "C"]) assert.match(shortcuts, new RegExp(`aria-label=${keys.replace(/[/+]/g, "\\$&")}>`));
  assert.equal((shortcuts.match(/<kbd>/g) || []).length, 7);

  const paths = ["C:\\Projetos\\Histórico", "D:\\<b>&x"];
  const scope = await settingsSection("scope", { state: { settings: { theme: "dark", ignoredPaths: paths, includedPaths: [] } } });
  assert.match(scope, /No included folder\./);
  for (const [index, itemPath] of paths.entries()) {
    assert.ok(scope.includes(`<span translate="no" title=${itemPath}>${itemPath}</span>`), itemPath);
    assert.ok(scope.includes(`data-action=remove-ignored-path data-index=${index} title=Remove>`));
  }
  assert.ok(scope.includes('data-action="show-ignored" ?disabled=false'));
});

test("Configurações: manutenção e quarentena mostram caminhos como dados e textos em inglês", async () => {
  const maintenance = await settingsSection("maintenance", { state: { history: [{ id: "a" }] } });
  assert.match(maintenance, /<strong>1<\/strong> scan in history/);
  assert.match(maintenance, /App data: <bdi translate="no">C:\\Users\\x\\AppData\\Roaming\\DiskSnoop<\/bdi>/);
  assert.match(maintenance, /data-action="clear-history"/);
  const quarantine = await settingsSection("quarantine");
  assert.match(quarantine, /Current location: <bdi translate="no">DiskSnoop data folder<\/bdi>/);
  const updates = await settingsSection("updates");
  assert.match(updates, /Installed version: <strong>v1\.14\.1<\/strong>/);
  assert.match(updates, /data-action="tab" data-tab="updates"/);
});

test("Histórico: totais, linha do tempo, cartões com chave por id e estado vazio", async () => {
  const { historyTotals, historyKeys, timelineModel, CHART } = await load("history-data.js");
  const { historyView } = await load("history.js");
  assert.equal(timelineModel([]), null);
  const single = timelineModel([{ id: "a", reviewable: 10, permanentlyDeleted: 5 }]);
  assert.equal(single.points[0].x, (CHART.left + CHART.right) / 2);
  assert.equal(single.areaPath, "");
  const scans = Array.from({ length: 25 }, (_, index) => ({ id: `s${index}`, date: `2026-12-${String(index + 1).padStart(2, "0")}`, reviewable: index * MB, permanentlyDeleted: -1, snapshotAvailable: index !== 3 }));
  const model = timelineModel(scans);
  assert.equal(model.points.length, 20);
  assert.equal(model.points.at(-1).item.id, "s0");
  // First, last and every ceil(20 / 6) = 4th point have a date label.
  assert.deepEqual(model.points.flatMap((point, index) => (point.showLabel ? [index] : [])), [0, 4, 8, 12, 16, 19]);
  assert.ok(model.points.every((point) => point.freed === 0));
  assert.deepEqual(historyTotals([{ movedToQuarantine: 2, snapshotAvailable: false }, { movedToQuarantine: 3 }]), { count: 2, moved: 5, restored: 0, deleted: 0, unavailable: 1 });
  assert.deepEqual(historyKeys([{ id: "a" }, { id: "a" }, {}, { id: "b" }]), ["a", "a#1", "#2", "b"]);

  const html = litString(historyView(context({ state: { history: scans.slice(0, 4) } })));
  assert.equal((html.match(/class="history-scan-card"/g) || []).length, 4);
  assert.match(html, /Missing snapshot<\/span>\s*<button class="table-action" data-action="load-history-scan" data-id=s3 \?disabled=true>Unavailable/);
  assert.match(html, /<g class="history-timeline-point unavailable"\s*data-action=\s*data-id=\s*aria-disabled=true>/);
  assert.match(html, /Drive <bdi translate="no">-<\/bdi> · <bdi translate="no">0s<\/bdi>/);
  const empty = litString(historyView(context()));
  assert.match(empty, /<section class="empty-panel">[\s\S]*No scan recorded yet/);
  assert.doesNotMatch(empty, /history-timeline/);
});

test("Atualização: modo, notas remotas e locais, e a ordem dos cartões", async () => {
  const data = await load("updates-data.js");
  const t = (key) => key;
  assert.deepEqual(data.updateStatusMeta(t, "available"), { label: "status.available", kind: "warning" });
  assert.deepEqual(data.updateStatusMeta(t, "bogus"), { label: "status.idle", kind: "neutral" });
  assert.equal(data.updateDate(t, "en-US", ""), "updates.notChecked");
  assert.equal(data.localizedBuildMode(t, "Portable"), "updates.buildPortable");
  assert.equal(data.localizedBuildMode(t, "Outro"), "Outro");
  const installed = data.updateMode({ updateMode: "auto", buildMode: "Instalado" }, {}, null);
  assert.equal(installed.isAutoUpdate, true);
  assert.equal(installed.engineKey, "updates.engineActive");
  const manual = data.updateMode({ updateMode: "auto", buildMode: "Instalado" }, { preferManual: true }, null);
  assert.equal(manual.isAssisted, true);
  assert.equal(manual.noteKey, "updates.manualNote");
  const portable = data.updateMode({ buildMode: "Portable", asset: { url: "https://x" } }, { includeBeta: true }, null);
  assert.deepEqual([portable.canDownload, portable.modeKey, portable.releaseKey, portable.noteKey], [true, "updates.assistedMode", "updates.expectedAssisted", "updates.betaNote"]);

  const notes = "<h2>DiskSnoop v9.9.9</h2><h3>Melhorias</h3><ul><li>**Rápido** &amp; `seguro`</li></ul><h3>How to install</h3><ul><li>x</li></ul>";
  assert.deepEqual(data.updateChangelogSections(notes, "What's new"), [{ title: "Melhorias", items: ["Rápido & seguro"] }]);
  assert.deepEqual(data.updateChangelogSections("- a\n- b", "What's new"), [{ title: "What's new", items: ["a", "b"] }]);
  const entries = { "1.14.1": { "pt-BR": { sections: [{ title: "Novo", items: ["x"] }] }, "en-US": { sections: [{ title: "New", items: ["y", ""] }] } } };
  assert.deepEqual(data.localChangelogSections(entries, "", "en-US", "1.14.1"), [{ title: "New", items: ["y"] }]);
  assert.deepEqual(data.localChangelogSections(entries, "2.0.0", "fr-FR", "1.14.1"), [{ title: "Novo", items: ["x"] }]);

  const { updatesView } = await load("updates.js");
  const remote = litString(updatesView(context({ state: { update: { status: "available", latestVersion: "9.9.9", release: { body: notes, url: "https://x" } } } })));
  assert.match(remote, /<h2>DiskSnoop 9\.9\.9<\/h2>/);
  assert.match(remote, /<div class="update-changelog" translate=no>[\s\S]*<h3>Melhorias<\/h3>/);
  assert.match(remote, /data-action=update-open-release/);
  const html = litString(updatesView(context({ state: { update: { status: "downloading", progress: 42.4 } } })));
  assert.match(html, /class="settings-card vertical update-card update-version-details"/);
  assert.match(html, /<details class="settings-card update-card update-technical-details">\s*<summary>Technical details<\/summary>/);
  assert.ok(html.indexOf('class="detail-actions update-actions"') < html.indexOf('class="update-action-note"'));
  assert.match(html, /<div class="update-progress"><div class="progress"><span class="progress-fill" style="width:42\.4%"><\/span><\/div><span>42%<\/span><\/div>/);
  assert.match(html, /<strong class="update-local-data" translate="no" title=C:\\Users/);
  assert.equal((html.match(/class="preference-item"/g) || []).length, 4);
  assert.equal((html.match(/class="preference-label-text"/g) || []).length, 4);
  assert.match(html, /class="preference-line">\s*<label>\s*<input type="checkbox" data-update-pref=autoDownload[\s\S]*?class="preference-texts"[\s\S]*?class="preference-note"/);
  assert.match(html, /data-action=open-data-folder/);
  for (const status of ["idle", "checking", "up-to-date", "available", "downloaded", "restart-required", "error", "offline", "ignored"]) {
    const view = litString(updatesView(context({ state: { update: { status, error: status === "error" ? "Sem conexão" : "" } } })));
    assert.doesNotMatch(view, /\b(?:updates|status|settings)\.[a-zA-Z]+/, status);
  }
});

test("chaves usadas pelas abas existem nos dois idiomas, sem texto em português fixo nos templates", async () => {
  for (const file of fs.readdirSync(tabsDir).filter((name) => name.endsWith(".js"))) {
    const source = fs.readFileSync(path.join(tabsDir, file), "utf8");
    for (const match of source.matchAll(/"((?:settings|history|updates|status|common)\.[a-zA-Z.]+)"/g)) {
      for (const locale of ["pt-BR", "en-US"]) assert.ok(Object.hasOwn(i18n.locales[locale].messages, match[1]), `${file}: ${match[1]} (${locale})`);
    }
    // The views take every interface text from t(): no accented Portuguese
    // inside an html`` template (toasts and dialogs of updates.js are legacy
    // overlays, translated by the dictionary).
    for (const template of source.matchAll(/(?:html|svg)`([\s\S]*?)`/g)) {
      assert.doesNotMatch(template[1].replace(/\$\{[^}]*\}/g, ""), /[áéíóúâêôãõç]/i, `${file}: ${template[1].slice(0, 60)}`);
    }
  }
});

test("datas das abas: um formatador por idioma e opções, com a mesma saída do Intl", async () => {
  const { dateFormat } = await load("format.js");
  const options = { dateStyle: "short", timeStyle: "short" };
  const date = new Date(Date.UTC(2026, 11, 17, 14, 5));
  assert.equal(dateFormat("pt-BR", options), dateFormat("pt-BR", { ...options }));
  assert.notEqual(dateFormat("pt-BR", options), dateFormat("en-US", options));
  assert.notEqual(dateFormat("pt-BR", options), dateFormat("pt-BR", { day: "2-digit", month: "2-digit" }));
  for (const language of ["pt-BR", "en-US"]) {
    assert.equal(dateFormat(language, options).format(date), new Intl.DateTimeFormat(language, options).format(date));
  }
});

test("raiz de uma aba migrada: div.tab-root com o marcador do i18n e só as três abas", async () => {
  await load("index.js");
  const tabs = globalThis.window.diskSnoopTabs;
  assert.deepEqual(["settings", "history", "updates", "overview", "quarantine", "constructor"].map(tabs.isMigrated), [true, true, true, false, false, false]);
  const previous = globalThis.document;
  globalThis.document = { createElement: (tagName) => ({ tagName, className: "", attributes: {}, setAttribute(name, value) { this.attributes[name] = String(value); } }) };
  try {
    const root = tabs.createRoot("history");
    assert.equal(root.tagName, "div");
    assert.equal(root.className, "tab-root");
    assert.deepEqual(root.attributes, { [i18n.MANAGED_ATTRIBUTE]: "history" });
  } finally {
    globalThis.document = previous;
  }
  assert.ok(Object.isFrozen(tabs));
});
