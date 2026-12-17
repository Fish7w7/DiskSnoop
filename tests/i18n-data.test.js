"use strict";

// F7 of 1.15: interface text and user data are kept apart. Parity of the two
// languages (keys and {params}), every key the renderer uses exists, the
// helpers escape and mark data, and the templates mark names and paths.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

global.window = {};
require("../src/renderer/i18n.js");
const i18n = global.window.diskSnoopI18n;

const root = path.join(__dirname, "..");
const pt = require("../src/renderer/i18n/pt-BR.json").messages;
const en = require("../src/renderer/i18n/en-US.json").messages;
const renderer = fs.readFileSync(path.join(root, "src", "renderer", "renderer.js"), "utf8");

function params(template) {
  return [...String(template).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

test("pt-BR e en-US têm as mesmas chaves e os mesmos parâmetros", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(pt).sort());
  const different = Object.keys(pt).filter((key) => params(pt[key]).join() !== params(en[key]).join());
  assert.deepEqual(different, []);
  const empty = Object.keys(pt).filter((key) => !String(pt[key]).trim() || !String(en[key]).trim());
  assert.deepEqual(empty, []);
});

test("toda chave literal usada pelo renderer existe nos dois idiomas", () => {
  const used = new Set();
  for (const match of renderer.matchAll(/\b(?:t|tHtml|localizedToast)\("([a-zA-Z]+\.[a-zA-Z.]+)"/g)) used.add(match[1]);
  // The tabs rendered with lit-html (F8) name their keys in t() calls and in
  // their data tables.
  const tabsDir = path.join(root, "src", "renderer", "tabs");
  for (const file of fs.readdirSync(tabsDir).filter((name) => name.endsWith(".js"))) {
    const source = fs.readFileSync(path.join(tabsDir, file), "utf8");
    for (const match of source.matchAll(/"((?:settings|history|updates|status|common)\.[a-zA-Z.]+)"/g)) used.add(match[1]);
  }
  assert.ok(used.size > 300, `${used.size} keys found`);
  const missing = [...used].filter((key) => !Object.hasOwn(pt, key) || !Object.hasOwn(en, key));
  assert.deepEqual(missing, []);
});

test("formatHtml escapa o texto e insere os parâmetros como dados marcados", () => {
  const html = i18n.formatHtml("en-US", "quarantine.originLine", { path: `C:\\a\\<b onclick="x">'&amp;` });
  assert.equal(html, 'Origin: <bdi translate="no">C:\\a\\&lt;b onclick=&quot;x&quot;&gt;&#039;&amp;amp;</bdi>');
  // Unknown or empty params become "", as in translate().
  assert.equal(i18n.formatHtml("pt-BR", "quarantine.originLine", {}), "Origem: ");
  assert.equal(i18n.formatHtml("pt-BR", "quarantine.originLine", { path: "" }), "Origem: ");
  // Values are inserted once: a param that looks like {another} stays text.
  assert.equal(i18n.formatHtml("pt-BR", "quarantine.originLine", { path: "{path}" }), 'Origem: <bdi translate="no">{path}</bdi>');
  // A missing key falls back to pt-BR, then to the key itself (never data).
  assert.equal(i18n.formatHtml("en-US", "missing.key", { path: "x" }), "missing.key");
  // The template text of a message is escaped too.
  const original = i18n.locales["en-US"].messages["quarantine.originLine"];
  i18n.locales["en-US"].messages["quarantine.originLine"] = "<i>{path}</i>";
  try {
    assert.equal(i18n.formatHtml("en-US", "quarantine.originLine", { path: "p" }), '&lt;i&gt;<bdi translate="no">p</bdi>&lt;/i&gt;');
  } finally {
    i18n.locales["en-US"].messages["quarantine.originLine"] = original;
  }
});

test("dataHtml escapa todos os caracteres especiais de HTML", () => {
  assert.equal(i18n.dataHtml(`<>&"'`), '<bdi translate="no">&lt;&gt;&amp;&quot;&#039;</bdi>');
  assert.equal(i18n.dataHtml(null), '<bdi translate="no"></bdi>');
  assert.equal(i18n.NO_TRANSLATE, 'translate="no"');
});

test("o dicionário continua traduzindo a interface e as frases novas têm o mesmo texto em inglês", () => {
  assert.equal(i18n.translateRenderedText("en-US", "Quarentena"), "Quarantine");
  // The new keys keep the English the dictionary already produced, so the
  // English screens do not change.
  const same = [
    ["quarantine.originLine", "Origem: X", { path: "X" }],
    ["quarantine.pathLine", "Quarentena: X", { path: "X" }],
    ["settings.quarantineLocationLine", "Local atual: X", { path: "X" }],
    ["settings.appDataLine", "Dados do app: X", { path: "X" }],
    ["settings.auditLogLine", "Log de auditoria: X", { path: "X" }],
    ["settings.ignoredListMessage", "Pastas ignoradas neste perfil: X", { paths: "X" }],
    ["scan.startFailedToast", "Não foi possível iniciar o scan: X", { error: "X" }],
    ["common.openFailedToast", "Não foi possível abrir: X", { error: "X" }],
    ["common.showInFolderFailedToast", "Não foi possível abrir no Explorer: X", { error: "X" }],
    ["common.ignoreFailedToast", "Não foi possível ignorar: X", { error: "X" }],
    ["settings.saveFailedToast", "Não foi possível salvar: X", { error: "X" }],
    ["quarantine.undoPartialToast", "2 item(ns) restaurado(s). Não foi possível desfazer o restante: X", { count: 2, error: "X" }],
    ["settings.quarantineCreatedToast", "Quarentena criada em X.", { path: "X" }],
    ["history.reportLoadedToast", "Relatório de X carregado.", { date: "X" }],
    ["history.reportLoadFailedToast", "Não foi possível carregar o relatório: X", { error: "X" }],
    ["quarantine.historyLine", "D: 3 candidatos encontrados em X", { date: "D", count: 3, drive: "X" }],
    ["leftovers.appNameHint", "O nome lembra X. Isso geralmente indica que a pasta ainda pertence a um app instalado ou usado recentemente.", { app: "X" }]
  ];
  for (const [key, ptText, values] of same) {
    assert.equal(i18n.translate("pt-BR", key, values), ptText, key);
    assert.equal(i18n.translate("en-US", key, values), i18n.translateRenderedText("en-US", ptText), key);
  }
  // Intentional difference: the history line used to come out half
  // translated ("Drive D: · 2s · livre ..."), because the generic "^Disco (.+)$"
  // comes first in the dictionary.
  const values = { drive: "X", duration: "1s", before: "1 GB", after: "2 GB" };
  assert.equal(i18n.translate("pt-BR", "history.scanLine", values), "Disco X · 1s · livre 1 GB → 2 GB");
  assert.equal(i18n.translateRenderedText("en-US", "Disco X · 1s · livre 1 GB → 2 GB"), "Drive X · 1s · livre 1 GB → 2 GB");
  assert.equal(i18n.translate("en-US", "history.scanLine", values), "Drive X · 1s · free 1 GB → 2 GB");
});

test("os templates marcam nomes e caminhos exibidos como dados", () => {
  // An element whose whole content is a name or a path from the report, the
  // disk or the settings must carry ${KEEP}; inline data uses dataHtml/tHtml.
  const pattern = /<(\w+)((?:[^<>]|\$\{[^}]*\})*)>\$\{escapeHtml\((?:item|group|selected|child|crumb|row)\.(?:name|path|originalPath|quarantinePath|label)\)\}<\/\1>/g;
  const unmarked = [];
  for (const match of renderer.matchAll(pattern)) {
    if (!match[2].includes("${KEEP}")) unmarked.push(match[0].slice(0, 120));
  }
  assert.deepEqual(unmarked, []);
  // And the pattern does find the marked ones (the check is not vacuous).
  const marked = [...renderer.matchAll(pattern)].length;
  assert.ok(marked >= 15, `${marked} marked elements`);
});

// A minimal DOM, enough for translateTree: elements, text nodes, attributes,
// parentElement, closest, querySelectorAll (attribute selectors) and a
// TreeWalker over text nodes.
function fakeDocument() {
  const NodeFilter = { SHOW_TEXT: 4 };
  const descendants = (node) => node.childNodes.flatMap((child) => [child, ...descendants(child)]);
  // "[a]", "[a=\"v\"]", "tag[a]", joined by ", ".
  const matcher = (selector) => {
    const parts = selector.split(",").map((part) => part.trim().match(/^(\w*)\[([\w-]+)(?:="([^"]*)")?\]$/));
    return (element) => parts.some(([, tag, name, value]) => (!tag || element.tagName === tag.toUpperCase())
      && element.hasAttribute(name) && (value === undefined || element.getAttribute(name) === value));
  };
  const doc = {
    defaultView: { NodeFilter },
    createTreeWalker(root, whatToShow) {
      assert.equal(whatToShow, NodeFilter.SHOW_TEXT);
      const order = descendants(root).filter((node) => node.nodeType === 3);
      let index = -1;
      return {
        get currentNode() { return order[index]; },
        nextNode() { index += 1; return order[index] || null; }
      };
    }
  };
  const element = (tagName, attributes = {}, ...children) => {
    const node = {
      nodeType: 1, tagName: tagName.toUpperCase(), ownerDocument: doc, attributes: { ...attributes }, childNodes: [], parentElement: null,
      getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
      querySelectorAll(selector) { const test = matcher(selector); return descendants(this).filter((item) => item.nodeType === 1 && test(item)); },
      closest(selector) { const test = matcher(selector); let current = this; while (current && !test(current)) current = current.parentElement; return current; }
    };
    for (const child of children) {
      const item = typeof child === "string" ? { nodeType: 3, nodeValue: child, childNodes: [] } : child;
      item.parentElement = node;
      node.childNodes.push(item);
    }
    return node;
  };
  return { element };
}

test("translateTree pula elementos translate=\"no\", com descendentes e atributos", () => {
  const { element } = fakeDocument();
  const tree = element("div", {},
    element("p", { title: "Quarentena", "aria-label": "Histórico" }, " Quarentena "),
    element("p", { translate: "no", title: "Quarentena" }, "Quarentena", element("span", { title: "Histórico" }, "Histórico")),
    element("p", {}, "Origem: ", element("bdi", { translate: "no" }, "Backup quarentena")),
    element("input", { placeholder: "Buscar pasta..." }),
    element("input", { translate: "no", placeholder: "Buscar pasta..." })
  );
  const counts = i18n.translateTree("en-US", tree);
  const [first, marked, inline, input, markedInput] = tree.childNodes;
  assert.equal(first.childNodes[0].nodeValue, " Quarantine ");
  assert.equal(first.getAttribute("title"), "Quarantine");
  // Same attributes as 1.14.1: title and placeholder; aria-label is not translated.
  assert.equal(first.getAttribute("aria-label"), "Histórico");
  assert.equal(marked.childNodes[0].nodeValue, "Quarentena");
  assert.equal(marked.getAttribute("title"), "Quarentena");
  assert.equal(marked.childNodes[1].childNodes[0].nodeValue, "Histórico");
  assert.equal(marked.childNodes[1].getAttribute("title"), "Histórico");
  assert.equal(inline.childNodes[1].childNodes[0].nodeValue, "Backup quarentena");
  assert.equal(input.getAttribute("placeholder"), "Search folder...");
  assert.equal(markedInput.getAttribute("placeholder"), "Buscar pasta...");
  assert.deepEqual(counts, { texts: 2, translated: 1, protectedSubtrees: 3 });
  // A protected root is left as it is.
  const protectedRoot = element("div", { translate: "no" }, "Quarentena");
  i18n.translateTree("en-US", protectedRoot);
  assert.equal(protectedRoot.childNodes[0].nodeValue, "Quarentena");
  // Without any marked element, everything is translated as in 1.14.1.
  const plain = element("div", {}, element("span", { title: "Quarentena" }, "Histórico"));
  assert.deepEqual(i18n.translateTree("en-US", plain), { texts: 1, translated: 1, protectedSubtrees: 0 });
  assert.equal(plain.childNodes[0].childNodes[0].nodeValue, "History");
  assert.equal(plain.childNodes[0].getAttribute("title"), "Quarantine");
  // pt-BR has no rendered-text pack: nothing changes.
  const ptTree = element("div", {}, "Quarentena");
  i18n.translateTree("pt-BR", ptTree);
  assert.equal(ptTree.childNodes[0].nodeValue, "Quarentena");
});

test("translateTree pula as regiões do lit-html (data-i18n-managed), que não são dados", () => {
  const { element } = fakeDocument();
  assert.equal(i18n.MANAGED_ATTRIBUTE, "data-i18n-managed");
  const tree = element("div", {},
    element("p", { title: "Quarentena" }, "Quarentena"),
    element("div", { "data-i18n-managed": "settings" }, element("h1", { title: "Histórico" }, "Histórico"), element("input", { placeholder: "Buscar pasta..." }))
  );
  const counts = i18n.translateTree("en-US", tree);
  const [legacy, managed] = tree.childNodes;
  assert.equal(legacy.childNodes[0].nodeValue, "Quarantine");
  assert.equal(managed.childNodes[0].childNodes[0].nodeValue, "Histórico");
  assert.equal(managed.childNodes[0].getAttribute("title"), "Histórico");
  assert.equal(managed.childNodes[1].getAttribute("placeholder"), "Buscar pasta...");
  assert.deepEqual(counts, { texts: 1, translated: 1, protectedSubtrees: 1 });
  // The region itself as the root (the renderer translates #app, but a
  // caller may pass the region).
  const root = element("div", { "data-i18n-managed": "history" }, "Histórico");
  i18n.translateTree("en-US", root);
  assert.equal(root.childNodes[0].nodeValue, "Histórico");
});
