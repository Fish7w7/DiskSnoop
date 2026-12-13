"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");

// Integrity, not authenticity: the checksum list comes from the same GitHub
// release as the executable. It catches truncated, corrupted or mismatched
// downloads; only a code signature can prove who published the file.
const ALLOWED_UPDATE_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com"
]);
const MAX_REDIRECTS = 5;
const MAX_CHECKSUM_BYTES = 64 * 1024;
const CHECKSUM_ASSET = /^sha256sums(?:\.txt)?$/i;

class UpdateIntegrityError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function isAllowedUpdateUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:"
      && ALLOWED_UPDATE_HOSTS.has(url.hostname.toLowerCase())
      && !url.username
      && !url.password
      && (!url.port || url.port === "443");
  } catch {
    return false;
  }
}

function findChecksumAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  return list.find((asset) => CHECKSUM_ASSET.test(String(asset?.name || "")) && asset?.browser_download_url) || null;
}

// Parses `sha256sum` output. A name listed twice with different digests is
// treated as missing, never as either value.
function parseChecksums(text) {
  const digests = new Map();
  const conflicts = new Set();
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+?)$/i);
    if (!match) continue;
    const name = match[2].trim().toLowerCase();
    const digest = match[1].toLowerCase();
    if (digests.has(name) && digests.get(name) !== digest) conflicts.add(name);
    digests.set(name, digest);
  }
  for (const name of conflicts) digests.delete(name);
  return digests;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(filePath)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

async function verifyDownloadedFile({ filePath, assetName, expectedSize, checksumText }) {
  const stat = await fs.promises.lstat(filePath);
  if (!stat.isFile()) throw new UpdateIntegrityError("not-a-file", "O download não gerou um arquivo comum.");
  if (Number(expectedSize) > 0 && stat.size !== Number(expectedSize)) {
    throw new UpdateIntegrityError("size-mismatch", "O arquivo baixado tem tamanho diferente do publicado na release. O download foi descartado.");
  }
  const expected = parseChecksums(checksumText).get(String(assetName || "").toLowerCase());
  if (!expected) {
    throw new UpdateIntegrityError("checksum-missing", "A release não publica o checksum SHA-256 deste arquivo. Por segurança, baixe a atualização manualmente pela página de releases.");
  }
  const actual = await sha256File(filePath);
  if (actual !== expected) {
    throw new UpdateIntegrityError("checksum-mismatch", "O checksum SHA-256 do arquivo baixado não confere com o publicado na release. O download foi descartado.");
  }
  return { algorithm: "SHA-256", sha256: actual, size: stat.size, verified: true };
}

module.exports = {
  MAX_CHECKSUM_BYTES,
  MAX_REDIRECTS,
  findChecksumAsset,
  isAllowedUpdateUrl,
  parseChecksums,
  sha256File,
  verifyDownloadedFile
};
