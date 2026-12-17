// Preloaded into the scanner process by tests/hardlinks.test.js
// (BENCH_PRELOAD). Adds 2^60 to every file id, as NTFS ids with a high
// sequence number look: the regular lstat then gives a rounded Number (ids
// close to each other collide) and the BigInt lstat the exact value.
const fsp = require("node:fs/promises");

const OFFSET = 2n ** 60n;
const lstat = fsp.lstat;
fsp.lstat = async function lstatWithLargeIds(file, options) {
  const stat = await lstat.call(this, file, options);
  if (options?.bigint) stat.ino += OFFSET;
  else stat.ino = Number(BigInt(stat.ino) + OFFSET);
  return stat;
};
