"use strict";

// SHA256SUMS.txt for the files a DiskSnoop release distributes.
//
//   node scripts/release-checksums.js generate [dir]   writes SHA256SUMS.txt
//   node scripts/release-checksums.js verify [dir]     release gate (exit 1 on any problem)
//
// electron-builder also runs generate after building (afterAllArtifactBuild),
// so the checksums always describe the final artifacts and are uploaded with
// them whenever electron-builder publishes.
//
// The list is parsed by the same function the app uses before installing an
// update, so a release that passes `verify` is one the app accepts.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseChecksums } = require("../src/main/update-integrity");

const SUMS_FILE = "SHA256SUMS.txt";
const ARTIFACT = /^DiskSnoop-(Setup|Portable)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-x64\.exe(\.blockmap)?$/;

function digest(filePath, algorithm, encoding = "hex") {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    fs.createReadStream(filePath)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest(encoding)));
  });
}

function artifactsIn(dir, version) {
  return fs.readdirSync(dir)
    .filter((name) => {
      const match = name.match(ARTIFACT);
      return match && (!version || match[2] === version) && fs.statSync(path.join(dir, name)).isFile();
    })
    .sort();
}

function versionsIn(dir) {
  return [...new Set(fs.readdirSync(dir).map((name) => name.match(ARTIFACT)?.[2]).filter(Boolean))];
}

function expectedNames(version) {
  return {
    setup: `DiskSnoop-Setup-${version}-x64.exe`,
    portable: `DiskSnoop-Portable-${version}-x64.exe`,
    blockmap: `DiskSnoop-Setup-${version}-x64.exe.blockmap`
  };
}

async function generate(dir, version) {
  const names = artifactsIn(dir, version);
  if (!names.some((name) => name.endsWith(".exe"))) throw new Error(`Nenhum executável DiskSnoop${version ? ` ${version}` : ""} em ${dir}.`);
  const lines = [];
  for (const name of names) lines.push(`${await digest(path.join(dir, name), "sha256")}  ${name}`);
  const target = path.join(dir, SUMS_FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${lines.join("\n")}\n`);
  fs.renameSync(temporary, target);
  return { file: target, entries: names };
}

// Minimal reader for the fields of latest.yml that matter here.
function readLatestYml(text) {
  const field = (name) => text.match(new RegExp(`^${name}:\\s*['"]?([^'"\\r\\n]+)['"]?\\s*$`, "m"))?.[1]?.trim() || "";
  return { version: field("version"), path: field("path"), sha512: field("sha512") };
}

async function verify(dir, version) {
  const problems = [];
  const versions = versionsIn(dir);
  const target = version || (versions.length === 1 ? versions[0] : "");
  if (!target) {
    return { ok: false, version: "", problems: [versions.length ? `Mais de uma versão em ${dir}: ${versions.join(", ")}. Informe a versão.` : `Nenhum artefato DiskSnoop em ${dir}.`] };
  }
  const names = expectedNames(target);
  const sumsPath = path.join(dir, SUMS_FILE);
  const sums = fs.existsSync(sumsPath) ? parseChecksums(fs.readFileSync(sumsPath, "utf8")) : null;
  if (!sums) problems.push(`${SUMS_FILE} ausente.`);

  for (const name of Object.values(names)) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      problems.push(`Artefato obrigatório ausente: ${name}.`);
      continue;
    }
    if (!sums) continue;
    const expected = sums.get(name.toLowerCase());
    if (!expected) problems.push(`${name} não está em ${SUMS_FILE}.`);
    else if (expected !== await digest(file, "sha256")) problems.push(`Checksum divergente: ${name}.`);
  }
  if (sums) {
    for (const listed of sums.keys()) {
      const actual = fs.readdirSync(dir).find((name) => name.toLowerCase() === listed);
      if (!actual) problems.push(`${SUMS_FILE} lista um arquivo que não existe: ${listed}.`);
      // latest.yml was listed by the 1.14.0 release; still accepted if it matches.
      else if (actual === "latest.yml") {
        if (sums.get(listed) !== await digest(path.join(dir, actual), "sha256")) problems.push("Checksum divergente: latest.yml.");
      } else if (!artifactsIn(dir, target).includes(actual)) problems.push(`${SUMS_FILE} lista um arquivo de outra versão: ${actual}.`);
    }
  }

  // The installed (Setup) build updates through electron-updater, which trusts
  // latest.yml. It must describe this Setup file exactly.
  const latestPath = path.join(dir, "latest.yml");
  if (!fs.existsSync(latestPath)) problems.push("latest.yml ausente (necessário para a atualização da versão instalada).");
  else if (fs.existsSync(path.join(dir, names.setup))) {
    const latest = readLatestYml(fs.readFileSync(latestPath, "utf8"));
    if (latest.version !== target) problems.push(`latest.yml aponta para a versão ${latest.version || "?"}, esperado ${target}.`);
    if (latest.path !== names.setup) problems.push(`latest.yml aponta para ${latest.path || "?"}, esperado ${names.setup}.`);
    if (latest.sha512 !== await digest(path.join(dir, names.setup), "sha512", "base64")) problems.push("latest.yml tem sha512 diferente do Setup.");
  }
  return { ok: problems.length === 0, version: target, problems };
}

function projectPackage() {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"));
}

// Without arguments (as in `npm run dist`), the build folder and the version in
// package.json are used: the folder usually also holds older releases.
function cliTarget(dirArg, versionArg) {
  if (dirArg) return { dir: path.resolve(dirArg), version: versionArg || "" };
  const pkg = projectPackage();
  return { dir: path.resolve(__dirname, "..", pkg.build?.directories?.output || "release"), version: versionArg || pkg.version };
}

async function main([command, dirArg, versionArg] = []) {
  const { dir, version } = cliTarget(dirArg, versionArg);
  if (command === "generate") {
    const result = await generate(dir, version);
    console.log(`${SUMS_FILE}: ${result.entries.length} arquivo(s) em ${dir}`);
    return 0;
  }
  if (command === "verify") {
    const result = await verify(dir, version);
    if (result.ok) {
      console.log(`Release ${result.version} verificada: Setup, Portable, blockmap, latest.yml e ${SUMS_FILE} conferem.`);
      return 0;
    }
    console.error(`Release ${result.version || "?"} NÃO pode ser publicada:\n- ${result.problems.join("\n- ")}`);
    return 1;
  }
  console.error("Uso: node scripts/release-checksums.js <generate|verify> [pasta] [versão]");
  return 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { cliTarget, SUMS_FILE, expectedNames, generate, readLatestYml, verify };
