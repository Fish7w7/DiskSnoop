"use strict";

// Recovery of quarantine operations interrupted by a crash, power loss or a
// forced close. Every function here proves, from the file system itself, that a
// step is safe before taking it: no file is overwritten, and a name is only
// removed when another name for the same data, or a verified original, exists.

const fs = require("node:fs/promises");
const path = require("node:path");
const { pathKey } = require("../renderer/candidate-space");
const { statIdentity } = require("../scanner/cleanup-context");
const { checkAncestors } = require("./quarantine-source");

// statIdentity = [dev, ino, size, mtimeMs, ctimeMs, birthtimeMs]. Creating or
// removing a hard link changes ctime, so recovery compares everything else.
const STABLE_FIELDS = [0, 1, 2, 3, 5];
// Removing entries inside a folder changes its size and mtime; dev, ino and
// birthtime still identify the same folder.
const OBJECT_FIELDS = [0, 1, 5];

async function lstatOrNull(itemPath) {
  if (!itemPath) return null;
  try {
    return await fs.lstat(itemPath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

function matchesIdentity(stat, identity, fields = STABLE_FIELDS) {
  if (!stat || !Array.isArray(identity) || identity.length !== 6) return false;
  const actual = statIdentity(stat);
  return fields.every((index) => actual[index] === identity[index]);
}

function sameFile(a, b) {
  return Boolean(a && b) && a.isFile() && b.isFile()
    && a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs
    && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

// The literal path is the real location: no junction, link or redirection in
// it or in any parent folder.
async function isDirectPath(itemPath) {
  try {
    await checkAncestors(itemPath);
    return pathKey(await fs.realpath(itemPath)) === pathKey(itemPath);
  } catch {
    return false;
  }
}

// A restore links the quarantined file at its original path, then removes the
// quarantine name. Interrupted in between, both names point to the same file.
// Removing the quarantine name then loses nothing: the data stays at the
// original path.
async function completeLinkedRestore(record, { allowed = async () => true } = {}) {
  const [target, original] = await Promise.all([lstatOrNull(record.quarantinePath), lstatOrNull(record.originalPath)]);
  if (!sameFile(target, original) || target.nlink !== 2 || original.nlink !== 2) return false;
  if (record.quarantineIdentity ? !matchesIdentity(target, record.quarantineIdentity) : Number(record.size) !== target.size) return false;
  if (!await allowed() || !await isDirectPath(record.quarantinePath) || !await isDirectPath(record.originalPath)) return false;
  // Checked again right before the only destructive step.
  const [targetNow, originalNow] = await Promise.all([lstatOrNull(record.quarantinePath), lstatOrNull(record.originalPath)]);
  if (!sameFile(targetNow, target) || !sameFile(originalNow, original) || targetNow.nlink !== 2) return false;
  await fs.unlink(record.quarantinePath);
  const restored = await lstatOrNull(record.originalPath);
  return Boolean(restored && sameFile(restored, original));
}

// A restore that finished on disk but crashed before the record was saved: the
// quarantine name is gone and the original path holds the same file or folder.
async function finishedRestore(record) {
  if (!record.quarantineIdentity || await lstatOrNull(record.quarantinePath)) return false;
  const original = await lstatOrNull(record.originalPath);
  return Boolean(original) && !original.isSymbolicLink()
    && matchesIdentity(original, record.quarantineIdentity)
    && await isDirectPath(record.originalPath);
}

// A cross-volume move copies the file into the quarantine, then removes the
// source. Interrupted in between, both exist. When the source is still exactly
// the file that was analysed, the copy is redundant and is removed; the move is
// treated as never having happened.
async function discardInterruptedCopy(record, { allowed = async () => true } = {}) {
  const [source, target] = await Promise.all([lstatOrNull(record.originalPath), lstatOrNull(record.quarantinePath)]);
  if (!source || !target || !source.isFile() || !target.isFile() || source.nlink !== 1 || target.nlink !== 1) return false;
  if (source.dev === target.dev && source.ino === target.ino) return false;
  if (!matchesIdentity(source, record.sourceIdentity) || target.size > source.size) return false;
  if (!await allowed() || !await isDirectPath(record.originalPath) || !await isDirectPath(record.quarantinePath)) return false;
  const [sourceNow, targetNow] = await Promise.all([lstatOrNull(record.originalPath), lstatOrNull(record.quarantinePath)]);
  if (!sameFile(sourceNow, source) || !sameFile(targetNow, target)) return false;
  await fs.unlink(record.quarantinePath);
  return true;
}

// Number of files, folders and bytes under a quarantined item, without
// following links. Used to tell whether an interrupted permanent deletion
// removed anything.
async function treeFootprint(itemPath) {
  const stat = await fs.lstat(itemPath);
  const footprint = { files: 0, folders: 0, bytes: 0 };
  if (stat.isSymbolicLink()) return { ...footprint, files: 1 };
  if (!stat.isDirectory()) return { files: 1, folders: 0, bytes: stat.size };
  footprint.folders = 1;
  for (const entry of await fs.readdir(itemPath)) {
    const child = await treeFootprint(path.join(itemPath, entry));
    footprint.files += child.files;
    footprint.folders += child.folders;
    footprint.bytes += child.bytes;
  }
  return footprint;
}

function sameFootprint(a, b) {
  return Boolean(a && b) && a.files === b.files && a.folders === b.folders && a.bytes === b.bytes;
}

// State of a permanent deletion that was started and may have been
// interrupted: "done" (nothing left), "untouched" (nothing was removed, the
// intent can be cleared) or "partial" (only finishing the deletion is allowed).
async function deletionState(record) {
  const target = await lstatOrNull(record.quarantinePath);
  if (!target) return "done";
  if (!matchesIdentity(target, record.deletionIdentity, OBJECT_FIELDS)) return "partial";
  try {
    return sameFootprint(await treeFootprint(record.quarantinePath), record.deletionFootprint) ? "untouched" : "partial";
  } catch {
    return "partial";
  }
}

module.exports = {
  OBJECT_FIELDS,
  completeLinkedRestore,
  deletionState,
  discardInterruptedCopy,
  finishedRestore,
  matchesIdentity,
  treeFootprint
};
