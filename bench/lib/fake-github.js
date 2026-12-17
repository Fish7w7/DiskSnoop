"use strict";

// A simulated GitHub for the update flow (tests and benchmarks): https.get in
// the Electron main process is replaced, known URLs are answered from a table
// (in chunks, as a network would) and any other URL fails as offline. No
// request leaves the machine. Used by tests/e2e/tabs.spec.js and
// bench/tabs-bench.js (F8 of 1.15).

const crypto = require("node:crypto");

// The release list of the API, one Portable asset and SHA256SUMS.txt, each
// asset behind the 302 redirect GitHub uses. tamper: the checksum does not
// match the file.
function release({ version = "1.99.0", tamper = false, notes, chunks = 48, delayMs = 12 } = {}) {
  const VERSION = version;
  const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  const base = `https://github.com/Fish7w7/DiskSnoop/releases/download/v${VERSION}`;
  const portableName = `DiskSnoop-Portable-${VERSION}-x64.exe`;
  const portable = "P".repeat(96 * 1024);
  const sums = `${sha(tamper ? "other" : portable)}  ${portableName}\n`;
  const asset = (name, body) => ({ name, size: Buffer.byteLength(body), browser_download_url: `${base}/${name}` });
  const routes = {
    "https://api.github.com/repos/Fish7w7/DiskSnoop/releases": {
      body: JSON.stringify([{ id: 1, tag_name: `v${VERSION}`, name: `DiskSnoop ${VERSION}`, draft: false, prerelease: false, published_at: "2026-12-17T00:00:00Z", html_url: base, body: notes, assets: [asset(portableName, portable), asset("SHA256SUMS.txt", sums)] }])
    }
  };
  for (const [name, body, parts] of [[portableName, portable, chunks], ["SHA256SUMS.txt", sums, 1]]) {
    const cdn = `https://objects.githubusercontent.com/release-asset/${name}`;
    routes[`${base}/${name}`] = { status: 302, headers: { location: cdn } };
    routes[cdn] = { body, chunks: parts, delayMs };
  }
  return routes;
}

async function simulateGitHub(app, routes) {
  await app.evaluate((_electron, table) => {
    const https = process.getBuiltinModule("node:https");
    const { EventEmitter } = process.getBuiltinModule("node:events");
    const { Readable } = process.getBuiltinModule("node:stream");
    globalThis.__simulatedGitHub = { routes: table, requested: [] };
    https.get = (url, options, callback) => {
      if (typeof options === "function") callback = options;
      const request = new EventEmitter();
      request.destroy = (error) => { if (error) process.nextTick(() => request.emit("error", error)); };
      globalThis.__simulatedGitHub.requested.push(String(url));
      process.nextTick(() => {
        const route = globalThis.__simulatedGitHub.routes[String(url)];
        if (!route) {
          request.emit("error", Object.assign(new Error(`getaddrinfo ENOTFOUND ${url}`), { code: "ENOTFOUND" }));
          return;
        }
        // route.file: the body is read from that file (an executable).
        const body = route.file ? process.getBuiltinModule("node:fs").readFileSync(route.file) : Buffer.from(route.body || "");
        const size = Math.ceil(body.length / (route.chunks || 1)) || 1;
        let offset = 0;
        const response = new Readable({
          read() {
            if (offset >= body.length) {
              setTimeout(() => this.push(null), 10);
              return;
            }
            const chunk = body.subarray(offset, offset + size);
            offset += size;
            setTimeout(() => this.push(chunk), route.delayMs || 0);
          }
        });
        response.statusCode = route.status || 200;
        response.headers = { "content-length": String(body.length), ...(route.headers || {}) };
        callback(response);
      });
      return request;
    };
  }, routes);
}

module.exports = { release, simulateGitHub };
