"use strict";

// Hard link accounting of a scan (measurementVersion 2). Measurement only:
// nothing here decides what can be moved or deleted (files with more than
// one link stay "linkedContent", blocked from moving, as before).
//
// Identity: volume (dev) + file id (ino), compared by exact value, never by
// a rounded Number. Node's regular lstat gives both as Number: an integer up
// to Number.MAX_SAFE_INTEGER (2^53 - 1) converts without loss, and a larger
// one always converts to a value above that limit. So a Number at or below
// the limit is the exact id; above it, the id is read again with
// lstat({ bigint: true }) (NTFS file ids carry a sequence number in their
// top 16 bits and often pass 2^53). Only files whose lstat reports
// nlink > 1 are tracked, so cost and memory follow the number of
// hard-linked files, not the size of the scan.
//
// No identity is guessed. A link is counted once per path (no deduplication)
// when:
//   - the volume's file system is not NTFS (or unknown): other file systems
//     (ReFS with 128-bit ids, FAT, network shares) do not give Node a file id
//     this code can trust;
//   - an id is 0, negative or not an integer, or the BigInt lstat fails;
//   - the file changed between the two lstat calls (size or nlink differ);
//   - the same identity shows another size than its first link (the file
//     changed while it was being scanned).
//
// Attribution to folders: the bytes of a file with several links in the
// scope belong to the link with the smallest normalized path (ordinal
// comparison of the lowercase path key). Two different paths can have the
// same key (folders or files whose names differ only in case, in a
// case-sensitive folder): the tie is broken by the ordinal comparison of the
// paths as written. The winner is kept incrementally, so the final result
// does not depend on the order in which folders were read. Every folder on
// the path of a losing link (up to its scan root) gets a debit of the file
// size: its uniqueSize = size - debit. Debits are kept by the exact folder
// path, so two folders with the same key never share them. Logical sizes
// are never changed.

const path = require("node:path");

function exactNumber(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function exactBigInt(value) {
  return typeof value === "bigint" && value > 0n;
}

// The exact (dev, ino) of a file, or null. A Number id is used only when it
// is exact; otherwise the BigInt stat of the same path is needed.
function exactIdentity(stat, bigStat) {
  if (exactNumber(stat?.dev) && exactNumber(stat?.ino)) return { dev: stat.dev, ino: stat.ino };
  if (!bigStat || !exactBigInt(bigStat.dev) || !exactBigInt(bigStat.ino)) return null;
  if (Number(bigStat.size) !== stat.size || Number(bigStat.nlink) !== stat.nlink) return null;
  // The same id is always the same type: a BigInt only above the limit.
  const narrow = (value) => (value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value);
  return { dev: narrow(bigStat.dev), ino: narrow(bigStat.ino) };
}

// True when the regular lstat alone gives the exact identity.
function needsBigIntStat(stat) {
  return !(exactNumber(stat?.dev) && exactNumber(stat?.ino));
}

function isReliableFileSystem(fileSystem) {
  return String(fileSystem || "").trim().toUpperCase() === "NTFS";
}

// Ordinal comparison of dirA\nameA and dirB\nameB without building them.
// With path keys (pathKey: lowercase, never ending in "\") and lowercase
// names, dir + "\" + name is the file's key.
function compareJoinedKeys(dirA, nameA, dirB, nameB) {
  if (dirA === dirB) return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
  const lengthA = dirA.length + 1 + nameA.length;
  const lengthB = dirB.length + 1 + nameB.length;
  const at = (dir, name, index) => (index < dir.length ? dir.charCodeAt(index) : index === dir.length ? 92 : name.charCodeAt(index - dir.length - 1));
  const shared = Math.min(lengthA, lengthB);
  for (let index = 0; index < shared; index += 1) {
    const a = at(dirA, nameA, index);
    const b = at(dirB, nameB, index);
    if (a !== b) return a - b;
  }
  return lengthA - lengthB;
}

// The parent of a path ("c:\\windows" -> "c:", "C:\\Windows" -> "C:"),
// or "" at the top.
function parentPath(value) {
  const separator = value.lastIndexOf("\\");
  return separator > 0 ? value.slice(0, separator) : "";
}

// A folder path as debits are kept: normalized as the scanner writes child
// paths (path.join), without a trailing separator ("C:\\" -> "C:"). Case is
// kept.
function exactFolder(value) {
  const normalized = path.win32.normalize(String(value || ""));
  return normalized.length > 1 && normalized.endsWith("\\") ? normalized.slice(0, -1) : normalized;
}

// Order of two links: path key first, then the path as written (the tie
// between different paths with the same key). 0 only for the same path.
function compareLinks(a, b) {
  return compareJoinedKeys(a.dirKey, a.name.toLowerCase(), b.dirKey, b.name.toLowerCase())
    || compareJoinedKeys(a.dir, a.name, b.dir, b.name);
}

// pathKey: the same normalization the scanner and the quarantine use. For
// each link the scanner passes its folder as written (dir), the path key of
// that folder (dirKey) and the scan root (exactFolder form); the folder
// strings are computed once per folder and shared by its files.
function createHardLinkLedger({ reliable, reason = "" }) {
  // dev -> ino -> { size, links, nlink, dirKey, dir, name, root } for the
  // winning link, while the scan can still find other links of the file.
  const volumes = new Map();
  const debits = new Map();
  let identityCount = 0;
  let sharedIdentities = 0;
  const totals = {
    linkedFiles: 0, // paths with nlink > 1 seen in the scope
    excludedBytes: 0,
    identityUnavailable: 0,
    identityChanged: 0
  };

  // Every folder from dir up to the scan root.
  function debitAncestors(dir, size, root) {
    for (let folder = exactFolder(dir); folder; folder = parentPath(folder)) {
      debits.set(folder, (debits.get(folder) || 0) + size);
      if (folder === root) return;
    }
  }

  // One path of a file whose lstat reports nlink > 1: the entry name in the
  // folder dir. bigStat: the BigInt lstat of the same path, needed only when
  // needsBigIntStat(stat) (null if it was not read or failed). Returns how
  // the link was counted.
  function add({ dir, dirKey, name, root, stat, bigStat = null }) {
    totals.linkedFiles += 1;
    if (!reliable) {
      totals.identityUnavailable += 1;
      return "unreliable";
    }
    const identity = exactIdentity(stat, bigStat);
    if (!identity) {
      totals.identityUnavailable += 1;
      return "unavailable";
    }
    const size = stat.size;
    let files = volumes.get(identity.dev);
    if (!files) volumes.set(identity.dev, (files = new Map()));
    const known = files.get(identity.ino);
    if (!known) {
      files.set(identity.ino, { size, links: 1, nlink: stat.nlink, dirKey, dir, name: String(name), root });
      identityCount += 1;
      return "first";
    }
    if (known.size !== size) {
      // Changed while the scan was running: this path is counted as its own.
      totals.identityChanged += 1;
      return "changed";
    }
    known.links += 1;
    if (known.links === 2) sharedIdentities += 1;
    if (stat.nlink > known.nlink) known.nlink = stat.nlink;
    totals.excludedBytes += size;
    const link = { dirKey, dir, name: String(name), root };
    if (compareLinks(link, known) < 0) {
      // The new path wins: the previous winner's folders get the debit.
      debitAncestors(known.dir, size, known.root);
      Object.assign(known, link);
    } else {
      debitAncestors(dir, size, root);
    }
    // Every link was seen: no other path can match this identity, so it does
    // not need to be kept (most identities of C:\Windows end here).
    if (known.links >= known.nlink) files.delete(identity.ino);
    return "deduplicated";
  }

  // Bytes of a folder counted under another folder (by the policy above).
  function debit(folderPath) {
    return debits.get(exactFolder(folderPath)) || 0;
  }

  // How complete the unique total is: "exact" when every linked path had a
  // trusted identity, "partial" when some were counted per path,
  // "notDeduplicated" when identities could not be used at all.
  function uniqueBytesStatus() {
    if (!reliable) return "notDeduplicated";
    return totals.identityUnavailable || totals.identityChanged ? "partial" : "exact";
  }

  function summary() {
    let outside = 0;
    for (const files of volumes.values()) {
      for (const item of files.values()) {
        if (item.nlink > item.links) outside += 1;
      }
    }
    return {
      identityReliable: reliable,
      ...(reason && { identityReason: reason }),
      linkedFiles: totals.linkedFiles,
      // Files (identities) reached through more than one path in the scope.
      sharedIdentities,
      // Identities with links the scan did not see (outside the scope or
      // ignored): their bytes count once, in the scope.
      identitiesWithLinksOutsideScope: outside,
      identityUnavailable: totals.identityUnavailable,
      identityChanged: totals.identityChanged,
      trackedIdentities: identityCount,
      foldersWithDebit: debits.size
    };
  }

  return { add, debit, summary, uniqueBytesStatus, get excludedBytes() { return totals.excludedBytes; } };
}

module.exports = { createHardLinkLedger, compareJoinedKeys, exactFolder, exactIdentity, needsBigIntStat, isReliableFileSystem };
