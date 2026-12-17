"use strict";

// Child process for the interrupted snapshot migration test: opens the scan
// store of <userData> (which copies scan-snapshots.json into scans/) over and
// over, until it is killed.

const { createScanStore } = require("../../src/main/scan-store");

const [userData] = process.argv.slice(2);

(async () => {
  process.stdout.write("READY\n");
  for (;;) await createScanStore({ userData }).ready();
})();
