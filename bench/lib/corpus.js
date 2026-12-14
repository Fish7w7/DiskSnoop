"use strict";

// Deterministic synthetic corpus. The same seed and scale always produce the
// same tree (names, sizes, contents, dates and links), so scans of it can be
// compared across versions. The corpus covers what the real scanner has to
// handle: hard links, junctions, paths over 260 characters, Unicode names,
// deep nesting, dependency and build folders, old downloads, logs, temporary
// files and duplicate candidates.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { resetOwnedDir } = require("./common");

const GENERATOR_VERSION = 2;
const KB = 1024;
const MB = 1024 * KB;
// Fixed dates (2023-2025): old enough for every "old file" rule, and stable.
const BASE_TIME = Date.UTC(2023, 0, 1) / 1000;
const DAY = 24 * 60 * 60;

function mulberry32(seed) {
  let value = seed >>> 0;
  return function next() {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createGenerator(root, seed) {
  const random = mulberry32(seed);
  const int = (min, max) => min + Math.floor(random() * (max - min + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  let fileCounter = 0;
  const stats = { files: 0, directories: 0, bytesWritten: 0, hardLinks: 0, junctions: 0, symlinksSkipped: 0 };

  function dir(...parts) {
    const target = path.resolve(root, ...parts);
    fs.mkdirSync(target, { recursive: true });
    return target;
  }

  function smallSize() {
    const bucket = random();
    if (bucket < 0.75) return int(0, 8 * KB);
    if (bucket < 0.99) return int(8 * KB, 128 * KB);
    return int(128 * KB, 2 * MB);
  }

  function setDate(target) {
    const time = BASE_TIME + int(0, 900) * DAY + int(0, DAY - 1);
    fs.utimesSync(target, time, time);
  }

  // Content is derived from the file counter, so files are different from
  // each other unless "fill" is passed explicitly (duplicates).
  function file(folder, name, size, fill) {
    const target = path.join(folder, name);
    const byte = fill ?? (fileCounter % 251);
    fileCounter += 1;
    const handle = fs.openSync(target, "w");
    try {
      const chunk = Buffer.alloc(Math.min(size, MB), byte);
      let remaining = size;
      while (remaining > 0) {
        const length = Math.min(remaining, chunk.length);
        fs.writeSync(handle, chunk, 0, length);
        remaining -= length;
      }
    } finally {
      fs.closeSync(handle);
    }
    setDate(target);
    stats.files += 1;
    stats.bytesWritten += size;
    return target;
  }

  return { random, int, pick, dir, file, smallSize, setDate, stats };
}

const EXTENSIONS = [".txt", ".json", ".js", ".md", ".png", ".jpg", ".dat", ".csv", ".xml", ".bin"];

function generateCorpus(target, { seed = 115, scale = 1 } = {}) {
  resetOwnedDir(target);
  const g = createGenerator(target, seed);
  const n = (count) => Math.max(1, Math.round(count * scale));

  // 1. Projects with sources, node_modules, dist and build folders.
  for (let project = 0; project < n(12); project += 1) {
    const base = g.dir("Projetos", `projeto-${String(project).padStart(2, "0")}`);
    for (let folder = 0; folder < 20; folder += 1) {
      const source = g.dir(base, "src", `modulo-${folder}`);
      for (let index = 0; index < 25; index += 1) g.file(source, `arquivo-${index}${g.pick(EXTENSIONS)}`, g.smallSize());
    }
    // A manifest makes node_modules a recognized dependency folder.
    g.file(base, "package.json", 640);
    for (let pkg = 0; pkg < 40; pkg += 1) {
      const packageDir = g.dir(base, "node_modules", `pacote-${pkg}`, "lib");
      for (let index = 0; index < 18; index += 1) g.file(packageDir, `index-${index}.js`, g.smallSize());
    }
    for (const output of ["dist", "build", ".cache"]) {
      const outDir = g.dir(base, output);
      for (let index = 0; index < 30; index += 1) g.file(outDir, `bundle-${index}.js`, g.smallSize());
    }
  }

  // 2. Downloads with old installers and archives.
  const downloads = g.dir("Usuario", "Downloads");
  for (let index = 0; index < n(120); index += 1) {
    const ext = g.pick([".exe", ".msi", ".zip", ".7z", ".iso", ".pdf"]);
    g.file(downloads, `instalador-${index}-setup${ext}`, g.int(256 * KB, 6 * MB));
  }

  // 3. Logs and temporary files.
  for (const folder of ["Temp", "logs", "Cache"]) {
    const base = g.dir("Usuario", "AppDataSimulado", folder);
    for (let index = 0; index < n(600); index += 1) g.file(base, `registro-${index}${folder === "logs" ? ".log" : ".tmp"}`, g.smallSize());
  }

  // 4. Documents and photos (bulk of small files in many folders).
  for (let album = 0; album < n(150); album += 1) {
    const base = g.dir("Usuario", "Documentos", `pasta-${Math.floor(album / 10)}`, `album-${album}`);
    for (let index = 0; index < 60; index += 1) g.file(base, `foto-${index}${g.pick([".jpg", ".png", ".heic"])}`, g.smallSize());
  }

  // 5. Duplicate candidates: same name, size and content in several folders,
  // above the default 50 MB duplicate threshold.
  for (let group = 0; group < 3; group += 1) {
    for (let copy = 0; copy < 3; copy += 1) {
      const base = g.dir("Usuario", "Backups", `copia-${copy}`);
      g.file(base, `video-${group}.mp4`, 52 * MB + group * MB, 7 + group);
    }
  }

  // 6. Unicode names.
  const unicodeNames = ["Relatório ção", "日本語のフォルダ", "Ελληνικά", "emoji 😀 pasta", "Ñandú über", "עברית"];
  for (const name of unicodeNames) {
    const base = g.dir("Unicode", name);
    for (let index = 0; index < 20; index += 1) g.file(base, `${name} arquivo ${index}.txt`, g.smallSize());
  }

  // 7. Deep nesting (40 levels).
  let deep = g.dir("Profundo");
  for (let level = 0; level < 40; level += 1) {
    deep = g.dir(deep, `n${level}`);
    g.file(deep, `nivel-${level}.txt`, g.smallSize());
  }

  // 8. Paths longer than 260 characters.
  let long = g.dir("CaminhoLongo");
  for (let level = 0; level < 6; level += 1) long = g.dir(long, `${"segmento-muito-longo-".repeat(3)}${level}`);
  for (let index = 0; index < 30; index += 1) g.file(long, `arquivo-com-caminho-longo-${index}.txt`, g.smallSize());

  // 9. Hard links: the same file reachable from several folders. 300 files
  // with 2 to 4 names each, inside and across folders.
  const linkSources = g.dir("HardLinks", "originais");
  for (let index = 0; index < n(300); index += 1) {
    const original = g.file(linkSources, `compartilhado-${index}.dll`, g.int(16 * KB, 512 * KB));
    const extra = g.int(1, 3);
    for (let link = 0; link < extra; link += 1) {
      const folder = g.dir("HardLinks", `destino-${link}`);
      fs.linkSync(original, path.join(folder, `compartilhado-${index}.dll`));
      g.stats.hardLinks += 1;
    }
  }

  // 10. A few larger old files so size-based rules (installers, temporary
  // files) produce candidates.
  for (let index = 0; index < 3; index += 1) g.file(downloads, `grande--setup.exe`, 60 * MB + index * MB);
  g.file(path.join(target, "Usuario", "AppDataSimulado", "Temp"), "sessao-antiga.tmp", 12 * MB);

  // 11. A junction (directory link) pointing back into the corpus. Scanners
  // must not follow it. Junctions do not need administrator rights.
  fs.symlinkSync(path.join(target, "Projetos"), path.join(target, "Usuario", "AtalhoProjetos"), "junction");
  g.stats.junctions += 1;

  return { generatorVersion: GENERATOR_VERSION, seed, scale, ...g.stats };
}

// Independent recount of what is on disk, without the DiskSnoop scanner.
// Links (junctions and symlinks) are not followed, as the scanner does.
async function measureTree(root) {
  const totals = { files: 0, directories: 0, logicalBytes: 0, uniqueBytes: 0, linkedFiles: 0, links: 0, maxPathLength: 0 };
  const seen = new Set();
  const listing = crypto.createHash("sha256");
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      totals.maxPathLength = Math.max(totals.maxPathLength, full.length);
      const stat = fs.lstatSync(full, { bigint: true });
      if (stat.isSymbolicLink()) {
        totals.links += 1;
        continue;
      }
      if (stat.isDirectory()) {
        totals.directories += 1;
        stack.push(full);
        continue;
      }
      if (!stat.isFile()) continue;
      const size = Number(stat.size);
      totals.files += 1;
      totals.logicalBytes += size;
      listing.update(`${path.relative(root, full)}\0${size}\n`);
      if (stat.nlink > 1n) {
        totals.linkedFiles += 1;
        const key = `${stat.dev}:${stat.ino}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      totals.uniqueBytes += size;
    }
  }
  return { ...totals, hardLinkExtraBytes: totals.logicalBytes - totals.uniqueBytes, listingSha256: listing.digest("hex") };
}

module.exports = { generateCorpus, measureTree, GENERATOR_VERSION };
