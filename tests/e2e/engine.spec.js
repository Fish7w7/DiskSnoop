"use strict";

// 1.16: the scan engine setting in the real app, what the report says about
// the engine, and the scan screen updated in place.

const path = require("node:path");
const { test, expect } = require("@playwright/test");
const e2e = require("./support");

async function startScan(page, root) {
  await page.click(`[data-action="start-scan"][data-drive="${path.parse(root).root.slice(0, 2).toUpperCase()}"]`);
}

const lastScan = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan")));

for (const [mode, used] of [["automatic", "native"], ["native", "native"], ["compatibility", "node"]]) {
  test(`motor ${mode}: o scan usa ${used} e o relatório informa`, async () => {
    const fixture = e2e.createScanFixture();
    const { app, page, problems } = await e2e.start(e2e.newProfile(`engine-${mode}`), {
      "settings.json": e2e.settings({ language: "en-US", includedPaths: [fixture.root], scanEngine: mode })
    });
    try {
      await page.click('[data-action="show-disks"]');
      await startScan(page, fixture.root);
      await page.waitForSelector(".nav-item[data-tab]", { timeout: 120000 });
      const scan = await lastScan(page);
      expect(scan.files).toBe(fixture.fileCount);
      expect(scan.measurement.engine).toMatchObject({ requested: mode, used, fallbackReason: "" });
      const overview = await page.locator("#app").innerText();
      expect(overview).toContain(used === "native" ? "Native" : "Compatibility");
      expect(overview.includes("Space used on disk")).toBe(used === "native");

      await e2e.openTab(page, "settings");
      await page.click('[data-action="settings-section"][data-section="analysis"]');
      const select = page.locator('select[data-setting="scanEngine"]');
      await expect(select).toHaveValue(mode);
      // The choice is saved as text, and a value that does not exist is not.
      const saved = await page.evaluate(async () => {
        const changed = await window.diskScope.saveSettings({ scanEngine: "native" });
        const invalid = await window.diskScope.saveSettings({ scanEngine: "outro" });
        return [changed.scanEngine, invalid.scanEngine];
      });
      expect(saved).toEqual(["native", "automatic"]);
      expect(problems).toEqual([]);
    } finally {
      await app.close();
    }
  });
}

test("o que o scan deixou de fora aparece com o motivo e não vai para a rechecagem elevada", async () => {
  const fixture = e2e.createScanFixture();
  const { app, page, problems } = await e2e.start(e2e.newProfile("engine-left-out"), { "settings.json": e2e.settings({ language: "pt-BR", includedPaths: [fixture.root] }) });
  const show = async (skippedPaths) => {
    await page.evaluate((items) => {
      const report = JSON.parse(localStorage.getItem("disksnoop:lastScan"));
      localStorage.setItem("disksnoop:lastScan", JSON.stringify({ ...report, skipped: items.length, skippedPaths: items }));
    }, skippedPaths);
    await page.reload();
    await e2e.harness.waitReady(page);
    await e2e.openTab(page, "overview");
  };
  const cloud = { path: "C:\\Nuvem", reason: "CLOUD_ONLY" };
  const volume = { path: "C:\\Montado", reason: "MOUNTED_VOLUME" };
  try {
    await page.click('[data-action="show-disks"]');
    await startScan(page, fixture.root);
    await page.waitForSelector(".nav-item[data-tab]", { timeout: 120000 });
    await show([cloud, volume]);
    await expect(page.locator(".inaccessible-row span")).toHaveText(["Só na nuvem (não aberta, para não baixar)", "Outro volume montado nesta pasta"]);
    await expect(page.locator('[data-action="retry-inaccessible"]')).toHaveCount(0);

    // With a path Windows refused, only that one is rechecked.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("access:recheckElevated");
      ipcMain.handle("access:recheckElevated", (_event, paths) => {
        globalThis.recheckedPaths = paths;
        return { ok: true, value: { status: "cancelled" } };
      });
    });
    await show([cloud, { path: "C:\\Negado", reason: "EPERM" }, volume]);
    await page.click('[data-action="retry-inaccessible"]');
    await expect.poll(() => app.evaluate(() => globalThis.recheckedPaths)).toEqual(["C:\\Negado"]);
    expect(problems).toEqual([]);
  } finally {
    await app.close();
  }
});

test("a tela de progresso é atualizada no lugar, sem ser recriada", async () => {
  const fixture = e2e.createScanFixture();
  const { app, page } = await e2e.start(e2e.newProfile("engine-progress"), { "settings.json": e2e.settings({ language: "en-US", includedPaths: [fixture.root] }) });
  const progress = (payload) => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send("scan:progress", value), payload);
  try {
    // The scan never starts: only the reports sent below reach the screen.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("scan:start");
      ipcMain.handle("scan:start", () => ({ ok: true }));
    });
    await page.click('[data-action="show-disks"]');
    await startScan(page, fixture.root);
    const base = { progress: 10, currentPath: "C:\\Histórico\\<b>a</b>", files: 1234, skipped: 0, mappedBytes: 1024, candidates: 0 };
    await progress(base);
    await expect(page.locator('[data-progress="files"]')).toHaveText("1,234");
    await page.evaluate(() => { document.querySelector(".scan-card").dataset.mark = "kept"; });
    await progress({ ...base, progress: 55, currentPath: "C:\\Candidatos", files: 99999, skipped: 7, candidates: 3 });
    await expect(page.locator('[data-progress="files"]')).toHaveText("99,999");
    await expect(page.locator('[data-progress="path"]')).toHaveText("C:\\Candidatos");
    await expect(page.locator('[data-progress="skipped"]')).toHaveText("7");
    expect(await page.evaluate(() => document.querySelector(".progress-fill").style.width)).toBe("55%");
    expect(await page.evaluate(() => document.querySelector(".scan-card").dataset.mark)).toBe("kept");
  } finally {
    await app.close();
  }
});
