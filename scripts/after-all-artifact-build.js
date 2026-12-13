"use strict";

// electron-builder hook (afterAllArtifactBuild): runs after every artifact is
// final and before anything is published. It writes SHA256SUMS.txt and returns
// it, so electron-builder uploads it together with the executables. If the
// checksums cannot be written, the build fails and nothing is published.

const path = require("node:path");
const { generate } = require("./release-checksums");

module.exports = async function afterAllArtifactBuild(buildResult) {
  const version = buildResult.artifactPaths
    .map((file) => path.basename(file).match(/^DiskSnoop-(?:Setup|Portable)-(.+)-x64\.exe$/)?.[1])
    .find(Boolean);
  if (!version) return [];
  const { file } = await generate(buildResult.outDir, version);
  return [file];
};
