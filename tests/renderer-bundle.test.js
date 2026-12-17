const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { build, forbiddenConstructs } = require("../scripts/build-renderer");

const root = path.join(__dirname, "..");
const rendererDir = path.join(root, "src", "renderer");
const indexHtml = fs.readFileSync(path.join(rendererDir, "index.html"), "utf8");
const entry = fs.readFileSync(path.join(rendererDir, "bundle-entry.js"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// The scripts index.html loaded one by one up to 1.14.1, in that order, and
// the tabs rendered with lit-html (F8 of 1.15), which renderer.js uses.
const BUNDLED = [
  "local-changelog.js", "color-utils.js", "overview-comparison.js", "large-folder-tree.js", "content-browser.js",
  "candidate-ai-analysis.js", "candidate-batch-actions.js", "candidate-space.js", "custom-select.js", "tabs/index.js", "renderer.js"
];

test("index.html carrega os scripts de boot separados e o bundle no lugar dos demais", () => {
  const scripts = [...indexHtml.matchAll(/<script src="\.\/([^"]+)"><\/script>/g)].map((match) => match[1]);
  assert.deepEqual(scripts, ["boot-theme-init.js", "i18n.js", "boot-status.js", "dist/renderer.bundle.js"]);
});

test("a entrada do bundle importa os mesmos scripts, na mesma ordem, uma vez cada", () => {
  const imports = [...entry.matchAll(/^import "\.\/([^"]+)";$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, BUNDLED);
});

test("o bundle é reproduzível e o arquivo gerado está atualizado", async () => {
  const first = await build();
  const second = await build();
  assert.equal(first, second);
  const onDisk = path.join(rendererDir, "dist", "renderer.bundle.js");
  assert.ok(fs.existsSync(onDisk), "run npm run build");
  assert.equal(fs.readFileSync(onDisk, "utf8"), first, "renderer bundle is stale: run npm run build");
});

test("o bundle não usa eval nem código compilado de texto (CSP sem unsafe-eval)", async () => {
  assert.deepEqual(forbiddenConstructs(await build()), []);
  // The detector itself catches each construct.
  for (const sample of ["eval('1')", "new Function('a', 'return a')", "Function(\"return 1\")", "setTimeout(\"x()\", 1)", "import('./x.js')"]) {
    assert.notDeepEqual(forbiddenConstructs(sample), [], sample);
  }
});

test("o bundle publica as mesmas APIs em window que os scripts separados", async () => {
  const code = await build();
  // Run only the module part (everything before renderer.js starts the UI).
  const cut = code.indexOf("// src/renderer/renderer.js");
  assert.ok(cut > 0);
  const window = {};
  // lit-html creates one tree walker when it loads; nothing else touches the DOM.
  const document = { createTreeWalker: () => ({}) };
  const context = vm.createContext({ window, globalThis: window, document });
  vm.runInContext(`${code.slice(0, cut)}\n})();`, context);
  for (const name of ["diskSnoopLocalChangelog", "diskSnoopColorUtils", "diskSnoopOverviewComparison", "diskSnoopLargeFolderTree", "diskSnoopContentBrowser", "diskSnoopCandidateAiAnalysis", "diskSnoopCandidateBatchActions", "diskSnoopCandidateSpace"]) {
    assert.ok(window[name], name);
  }
  for (const name of ["isMigrated", "createRoot", "render", "unmount", "createUpdateController", "iconPathsMarkup", "illustrationMarkup"]) {
    assert.equal(typeof window.diskSnoopTabs[name], "function", name);
  }
  assert.deepEqual(["settings", "history", "updates", "overview", "quarantine"].map(window.diskSnoopTabs.isMigrated), [true, true, true, false, false]);
  assert.equal(window.diskSnoopCandidateSpace.CLEANUP_CONTEXT_VERSION, require("../src/renderer/candidate-space").CLEANUP_CONTEXT_VERSION);
});

test("o pacote leva o bundle e deixa de fora as fontes já incluídas nele", () => {
  const files = pkg.build.files;
  assert.ok(files.includes("src/**/*"));
  for (const name of BUNDLED.filter((item) => item !== "candidate-space.js" && !item.startsWith("tabs/"))) {
    assert.ok(files.includes(`!src/renderer/${name}`), name);
  }
  assert.ok(files.includes("!src/renderer/tabs/**"));
  // main.js and the scanner require candidate-space.js directly.
  assert.ok(!files.includes("!src/renderer/candidate-space.js"));
  assert.ok(files.includes("!src/renderer/bundle-entry.js"));
  for (const script of ["build", "start", "test", "pack", "dist", "dist:portable"]) {
    if (script === "build") continue;
    assert.match(pkg.scripts[script], /npm run build/, script);
  }
  assert.match(pkg.scripts.dist, /release-checksums\.js verify/);
});
