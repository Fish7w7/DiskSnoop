"use strict";

// Contract between the scanner and the engines that enumerate files.
//
// scanner.js is the only place that adds sizes, applies the cleanup rules and
// decides protections. An engine only answers "what is in this folder":
//
//   engine.name                          "node" | "native"
//   engine.measuresAllocated             stats carry `allocated`
//   await engine.openRoot(path, stat)    before the first folder of a root
//   engine.readFolder(path, depth)       entries of a folder, in listing
//                                        order (or a promise of them)
//   engine.stat(fullPath, entry)         metadata (or a promise of it)
//   await engine.isMountedVolume(fullPath, entry)
//                                        for an entry reported as a link: is it
//                                        another volume, which is not read?
//   await engine.finishRoot()            after the last folder of a root:
//                                        throws if the engine did not finish
//   engine.closeRoot()                   the root is done or was abandoned
//   engine.usage()                       CPU and memory of a helper process
//   engine.dispose()                     stops everything, at any time
//
// Folders are asked for in depth-first order: a folder, then its subfolders
// in listing order. Folders may be skipped, never revisited.
//
// entry: name, isFile(), isDirectory() as fs.Dirent (a reparse point is
// neither). stat: dev, ino, size, nlink, mtimeMs, ctimeMs, birthtimeMs,
// mtime, isFile(), isDirectory(), isSymbolicLink() as fs.lstat, plus:
//   allocated    bytes allocated on the volume (native engine)
//   cloud        managed by a cloud provider or with content not on this disk
//   remoteList   a folder whose listing is not on this disk: never opened
//   exactStat()  { dev, ino, size, nlink } as BigInt, or a promise of it
//
// A failure that concerns one path is thrown with a `code`, as fs does, and
// the scan goes on. An EngineError means that the engine itself cannot be
// trusted any more: everything it delivered is discarded.

class EngineError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "EngineError";
    this.code = code;
  }
}

module.exports = { EngineError };
