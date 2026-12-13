"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");

const { SUMS_FILE, generate, verify } = require("../scripts/release-checksums");
const afterAllArtifactBuild = require("../scripts/after-all-artifact-build");
const { verifyDownloadedFile } = require("../src/main/update-integrity");

const workspace = path.resolve(__dirname, "..", "tmp");
const version = "9.9.9";
const names = {
  setup: `DiskSnoop-Setup-${version}-x64.exe`,
  portable: `DiskSnoop-Portable-${version}-x64.exe`,
  blockmap: `DiskSnoop-Setup-${version}-x64.exe.blockmap`
};

async function releaseFolder(t) {
  await fs.mkdir(workspace, { recursive: true });
  const dir = await fs.mkdtemp(path.join(workspace, "release-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, names.setup), "synthetic setup build");
  await fs.writeFile(path.join(dir, names.portable), "synthetic portable build");
  await fs.writeFile(path.join(dir, names.blockmap), "synthetic blockmap");
  const sha512 = crypto.createHash("sha512").update("synthetic setup build").digest("base64");
  await fs.writeFile(path.join(dir, "latest.yml"), `version: ${version}\nfiles:\n  - url: ${names.setup}\n    sha512: ${sha512}\npath: ${names.setup}\nsha512: ${sha512}\n`);
  return dir;
}

test("o hook do electron-builder gera checksums dos artefatos finais e os devolve para publicação", async (t) => {
  const dir = await releaseFolder(t);
  await fs.writeFile(path.join(dir, "DiskSnoop-Portable-1.0.0-x64.exe"), "older build in the same folder");
  const published = await afterAllArtifactBuild({ outDir: dir, artifactPaths: [path.join(dir, names.setup), path.join(dir, names.portable)] });
  assert.deepEqual(published, [path.join(dir, SUMS_FILE)]);
  const listed = (await fs.readFile(path.join(dir, SUMS_FILE), "utf8")).trim().split("\n").map((line) => line.split("  ")[1]);
  assert.deepEqual(listed, [names.portable, names.setup, names.blockmap].sort());
  assert.deepEqual(await afterAllArtifactBuild({ outDir: dir, artifactPaths: [] }), [], "nothing to checksum, nothing returned");
  assert.equal((await verify(dir, version)).ok, true);
});

test("o arquivo gerado é aceito pela verificação que o app faz antes de instalar", async (t) => {
  const dir = await releaseFolder(t);
  await generate(dir, version);
  const checksumText = await fs.readFile(path.join(dir, SUMS_FILE), "utf8");
  for (const name of [names.setup, names.portable]) {
    const result = await verifyDownloadedFile({ filePath: path.join(dir, name), assetName: name, expectedSize: (await fs.stat(path.join(dir, name))).size, checksumText });
    assert.equal(result.verified, true, name);
  }
});

test("a verificação da release recusa artefato adulterado, ausente, sem checksum ou latest.yml divergente", async (t) => {
  const dir = await releaseFolder(t);
  const problems = async () => (await verify(dir, version)).problems.join(" | ");

  assert.match(await problems(), /SHA256SUMS\.txt ausente/);
  await generate(dir, version);
  assert.equal((await verify(dir, version)).ok, true);

  await fs.appendFile(path.join(dir, names.portable), "tampered");
  assert.match(await problems(), /Checksum divergente: DiskSnoop-Portable/);
  await generate(dir, version);

  const sums = await fs.readFile(path.join(dir, SUMS_FILE), "utf8");
  await fs.writeFile(path.join(dir, SUMS_FILE), sums.split("\n").filter((line) => !line.includes(names.setup) || line.includes("blockmap")).join("\n"));
  assert.match(await problems(), /DiskSnoop-Setup-9\.9\.9-x64\.exe não está/);
  await generate(dir, version);

  await fs.rm(path.join(dir, names.blockmap));
  assert.match(await problems(), /obrigatório ausente: DiskSnoop-Setup-9\.9\.9-x64\.exe\.blockmap/);
  await fs.writeFile(path.join(dir, names.blockmap), "synthetic blockmap");
  await generate(dir, version);

  await fs.writeFile(path.join(dir, "latest.yml"), `version: ${version}\npath: ${names.setup}\nsha512: AAAA\n`);
  assert.match(await problems(), /latest\.yml tem sha512 diferente/);
  await fs.rm(path.join(dir, "latest.yml"));
  assert.match(await problems(), /latest\.yml ausente/);
});

test("o script de linha de comando falha com código diferente de zero quando a release não confere", async (t) => {
  const dir = await releaseFolder(t);
  const script = path.resolve(__dirname, "../scripts/release-checksums.js");
  assert.throws(() => execFileSync(process.execPath, [script, "verify", dir], { stdio: "pipe" }), (error) => error.status === 1);
  execFileSync(process.execPath, [script, "generate", dir], { stdio: "pipe" });
  assert.match(execFileSync(process.execPath, [script, "verify", dir], { encoding: "utf8" }), /verificada/);
});

test("o Portable extrai cada execução em uma pasta própria", () => {
  // With a fixed extraction folder (the default), opening the Portable a
  // second time wipes the folder the running copy uses: the single-instance
  // exit is immediate and the launcher then deletes the folder, so the next
  // scan fails. electron-builder 26 treats `false` like the default (a fixed
  // name); only `true` leaves UNPACK_DIR_NAME undefined, and the launcher
  // then uses $PLUGINSDIR\app, unique per launch.
  const pkg = JSON.parse(fsSync.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
  assert.equal(pkg.build.portable.unpackDirName, true);
  // The copy electron-builder itself loads, whatever else is hoisted.
  const builderRequire = require("node:module").createRequire(require.resolve("electron-builder/package.json"));
  const builderLib = path.dirname(builderRequire.resolve("app-builder-lib/package.json"));
  const target = fsSync.readFileSync(path.join(builderLib, "out", "targets", "nsis", "NsisTarget.js"), "utf8");
  assert.match(target, /typeof unpackDirName === "string" \|\| !unpackDirName/, "electron-builder changed how unpackDirName is read; review this setting");
  const template = fsSync.readFileSync(path.join(builderLib, "templates", "nsis", "portable.nsi"), "utf8");
  assert.match(template, /StrCpy \$INSTDIR "\$PLUGINSDIR\\app"\s+!ifdef UNPACK_DIR_NAME/);
});

test("sem argumentos, a verificação usa a versão do package.json mesmo com releases antigas na pasta", async (t) => {
  const { cliTarget } = require("../scripts/release-checksums");
  const pkg = JSON.parse(fsSync.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
  const defaults = cliTarget();
  assert.equal(defaults.version, pkg.version);
  assert.equal(defaults.dir, path.resolve(__dirname, "..", pkg.build.directories.output));
  assert.deepEqual(cliTarget("some-dir"), { dir: path.resolve("some-dir"), version: "" }, "an explicit folder keeps version inference");
  assert.equal(cliTarget(undefined, "9.9.9").version, "9.9.9");

  // A folder with an older release next to the new one: the new one verifies
  // once its version is named, which is what the defaults do.
  const dir = await releaseFolder(t);
  await fs.writeFile(path.join(dir, "DiskSnoop-Setup-1.0.0-x64.exe"), "older setup");
  await fs.writeFile(path.join(dir, "DiskSnoop-Portable-1.0.0-x64.exe"), "older portable");
  await generate(dir, version);
  assert.match((await verify(dir)).problems.join(" "), /Mais de uma versão/);
  assert.equal((await verify(dir, version)).ok, true);
});
