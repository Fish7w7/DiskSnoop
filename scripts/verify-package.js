"use strict";

// Checks the app.asar that electron-builder produced (release/win-unpacked).
// Run by `npm run dist` and `npm run dist:portable` after the build.
//
//   - every file the app needs at runtime is packaged, including the
//     renderer bundle and every <script> that index.html loads;
//   - every relative require() in the packaged main, preload and scanner
//     code resolves inside the package;
//   - nothing that must not ship is packaged: tests, fixtures, benchmarks,
//     docs, the bundled renderer sources, source maps, temporary files;
//   - disksnoop-engine.exe is next to the package and is the file whose
//     SHA-256 the package expects;
//   - the packaged bundle is byte-for-byte the one built from the sources
//     and contains no code the CSP forbids.
//
// @electron/asar comes with electron-builder (no extra dependency).

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const asar = require("@electron/asar");
const { forbiddenConstructs, OUTFILE } = require("./build-renderer");

const ROOT = path.resolve(__dirname, "..");
const archive = path.resolve(process.argv[2] || path.join(ROOT, "release", "win-unpacked", "resources", "app.asar"));

const REQUIRED = [
  "package.json",
  "src/main/main.js",
  "src/main/preload.js",
  "src/scanner/scanner.js",
  "src/scanner/hardlinks.js",
  "src/scanner/engines/native-engine.js",
  "src/scanner/engines/engine-manifest.json",
  "src/shared/codes.js",
  "src/renderer/index.html",
  "src/renderer/styles.css",
  "src/renderer/dist/renderer.bundle.js",
  "src/renderer/candidate-space.js",
  "src/renderer/i18n/pt-BR.json",
  "src/renderer/i18n/en-US.json",
  "src/assets/app-icon.png"
];
const FORBIDDEN = [
  { name: "tests", pattern: /^tests\// },
  { name: "benchmarks", pattern: /^bench\// },
  { name: "docs", pattern: /^docs\// },
  { name: "temporary files", pattern: /^tmp\/|\.tmp$/ },
  { name: "scripts", pattern: /^scripts\// },
  { name: "engine sources", pattern: /^engine\// },
  { name: "source maps", pattern: /\.map$/ },
  { name: "bundle entry", pattern: /^src\/renderer\/bundle-entry\.js$/ },
  {
    name: "renderer sources already in the bundle",
    pattern: /^src\/renderer\/(?:local-changelog|color-utils|overview-comparison|large-folder-tree|content-browser|candidate-ai-analysis|candidate-batch-actions|custom-select|renderer|tabs\/[\w-]+)\.js$/
  },
  { name: "dev configuration", pattern: /^(?:eslint\.config\.js|eslint-baseline\.json|playwright\.config\.js|knip\.json)$/ }
];

function main() {
  if (!fs.existsSync(archive)) throw new Error(`Package not found: ${archive}`);
  // listPackage returns native paths ("\src\main\main.js"); keep files only
  // (not folders) and compare them as "src/main/main.js".
  const files = new Set(asar.listPackage(archive, { isPack: false })
    .filter((entry) => {
      try {
        return !asar.statFile(archive, entry.replace(/^[\\/]/, "")).files;
      } catch {
        return false;
      }
    })
    .map((entry) => entry.replace(/\\/g, "/").replace(/^\//, "")));
  const errors = [];

  for (const file of REQUIRED) {
    if (!files.has(file)) errors.push(`missing: ${file}`);
  }
  for (const file of files) {
    if (file.startsWith("node_modules/")) continue;
    for (const { name, pattern } of FORBIDDEN) {
      if (pattern.test(file)) errors.push(`must not ship (${name}): ${file}`);
    }
  }

  const read = (file) => asar.extractFile(archive, file.split("/").join(path.sep)).toString("utf8");
  const html = read("src/renderer/index.html");
  for (const [, src] of html.matchAll(/<script src="\.\/([^"]+)"><\/script>/g)) {
    if (!files.has(`src/renderer/${src}`)) errors.push(`index.html loads a missing script: ${src}`);
  }

  // Relative requires of the code that runs in Node (main, preload, scanner,
  // the shared codes and the renderer modules they load).
  for (const file of [...files].filter((item) => /^src\/(?:main|scanner|shared)\/.*\.js$/.test(item) || item === "src/renderer/candidate-space.js")) {
    for (const [, request] of read(file).matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), request));
      if (![base, `${base}.js`, `${base}.json`, `${base}/index.js`].some((candidate) => files.has(candidate))) {
        errors.push(`${file} requires ${request}, which is not packaged`);
      }
    }
  }

  const bundle = read("src/renderer/dist/renderer.bundle.js");
  if (fs.existsSync(OUTFILE) && bundle !== fs.readFileSync(OUTFILE, "utf8")) errors.push("packaged renderer bundle differs from src/renderer/dist/renderer.bundle.js");
  const forbidden = forbiddenConstructs(bundle);
  if (forbidden.length) errors.push(`packaged bundle contains code the CSP forbids: ${forbidden.join(", ")}`);

  const engineFile = path.join(path.dirname(archive), "engine", "disksnoop-engine.exe");
  if (!fs.existsSync(engineFile)) errors.push("missing: resources/engine/disksnoop-engine.exe");
  else {
    const expected = JSON.parse(read("src/scanner/engines/engine-manifest.json"));
    const content = fs.readFileSync(engineFile);
    if (content.length !== expected.bytes || crypto.createHash("sha256").update(content).digest("hex") !== expected.sha256) errors.push("the engine is not the one in engine-manifest.json");
  }

  if (errors.length) {
    console.error(`Package check failed (${archive}):\n- ${errors.join("\n- ")}`);
    process.exit(1);
  }
  const ownFiles = [...files].filter((file) => !file.startsWith("node_modules/"));
  console.log(`Package OK: ${ownFiles.length} app files (+ ${files.size - ownFiles.length} in node_modules), bundle and engine verified.`);
}

main();
