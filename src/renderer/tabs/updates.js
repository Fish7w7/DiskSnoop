// Update tab rendered with lit-html (F8 of 1.15), and its actions. The update
// state lives in state.update (filled by the main process); this module only
// asks main for changes and renders what it returns.
import { html, nothing } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { icon, progressBar } from "./shared.js";
import {
  localChangelogSections,
  localizedBuildMode,
  localizedUpdateChannel,
  updateChangelogSections,
  updateDate,
  updateMode,
  updateStatusMeta
} from "./updates-data.js";

export function createUpdateController(ctx) {
  const { api, state } = ctx;

  async function refresh() {
    if (!api.getUpdateState) return;
    state.update = await api.getUpdateState();
    if (state.screen === "app") ctx.render();
  }

  async function check(manual = true) {
    if (!api.checkForUpdates) return;
    state.update = { ...state.update, status: "checking", progress: 0, error: "" };
    if (state.screen !== "welcome") ctx.render();
    try {
      state.update = await api.checkForUpdates({ manual });
      if (state.screen !== "welcome") ctx.render();
      if (manual) ctx.setToast(updateStatusMeta(ctx.t, state.update.status).label);
    } catch (error) {
      state.update = { ...state.update, status: "error", error: ctx.cleanIpcError(error), progress: 0 };
      ctx.render();
      if (manual) ctx.setToast(ctx.cleanIpcError(error));
    }
  }

  async function download() {
    if (!api.downloadUpdate) return;
    state.update = { ...state.update, status: "downloading", progress: 0, error: "" };
    ctx.render();
    try {
      state.update = await api.downloadUpdate();
      ctx.render();
      if (state.update.status === "downloaded") ctx.setToast("Atualização baixada.");
      if (state.update.status === "error" || state.update.status === "offline") ctx.setToast(state.update.error || "Download interrompido.");
    } catch (error) {
      state.update = { ...state.update, status: "error", error: ctx.cleanIpcError(error), progress: 0 };
      ctx.render();
      ctx.setToast(ctx.cleanIpcError(error));
    }
  }

  async function withErrorToast(call) {
    try {
      await call();
    } catch (error) {
      ctx.setToast(ctx.cleanIpcError(error));
    }
  }

  async function installAndRestart() {
    const ok = await ctx.confirmModal({
      title: "Reiniciar para atualizar",
      message: "O DiskSnoop será fechado e reaberto pelo instalador para aplicar a atualização baixada. Faça isso apenas quando nenhum scan ou ação de quarentena estiver em andamento.",
      confirmText: "Reiniciar",
      icon: "refresh"
    });
    if (ok) await withErrorToast(() => api.installUpdateAndRestart());
  }

  const actions = {
    "update-check": () => check(true),
    "update-download": download,
    "update-open-releases": () => api.openReleases(),
    "update-open-release": () => api.openUpdateRelease(),
    "update-open-downloaded": () => withErrorToast(() => api.openDownloadedUpdate()),
    "update-show-downloaded": () => withErrorToast(() => api.showDownloadedUpdate()),
    "update-install-restart": installAndRestart,
    "update-ignore": async () => {
      state.update = await api.ignoreUpdateVersion();
      ctx.render();
      ctx.setToast("Versão ignorada.");
    },
    "update-remind": async () => {
      state.update = await api.rememberUpdateLater();
      ctx.render();
      ctx.setToast("Vou lembrar de novo amanhã.");
    }
  };

  return {
    refresh,
    check,
    download,
    statusLabel: (status) => updateStatusMeta(ctx.t, status).label,
    // Runs the action named by a data-action of the tab. False when the
    // action is not one of the update actions.
    async handleAction(action) {
      const run = actions[action];
      if (!run) return false;
      await run();
      return true;
    }
  };
}

function button(kind, action, iconName, label, { disabled = false } = {}) {
  return html`<button class=${kind} data-action=${action || nothing} ?disabled=${disabled}>${icon(iconName)}${label}</button>`;
}

function stateActions(ctx, update, mode) {
  const { t } = ctx;
  const checkNow = button("primary", "update-check", "refresh", t("updates.checkNow"));
  switch (update.status) {
    case "checking":
      return button("primary", "", "refresh", t("updates.checking"), { disabled: true });
    case "available":
      return html`
        ${button("primary", "update-download", "download", t("updates.download"), { disabled: !mode.canDownload })}
        ${button("secondary", "update-remind", "clock", t("updates.remind"))}
        ${button("secondary", "update-ignore", "ban", t("updates.ignore"))}
      `;
    case "downloading":
      return button("primary", "", "download", t("updates.downloading", { progress: Math.round(update.progress || 0) }), { disabled: true });
    case "downloaded":
      return html`
        ${button("primary", "update-open-downloaded", "external", t("updates.openDownloaded"))}
        ${button("secondary", "update-show-downloaded", "folder", t("updates.showInFolder"))}
        ${button("secondary", "", "refresh", t("updates.restartUnavailablePortable"), { disabled: true })}
      `;
    case "restart-required":
      return button("primary", "update-install-restart", "refresh", t("updates.restart"));
    case "error":
      return button("primary", "update-check", "refresh", t("updates.retry"));
    case "offline":
      return button("primary", "update-check", "refresh", t("updates.checkAgain"));
    default:
      return checkNow;
  }
}

function statusText(ctx, update) {
  const { t } = ctx;
  if (update.status === "available") return t("updates.availableText");
  if (update.status === "downloaded") return t("updates.downloadedText");
  if (update.status === "restart-required") return t("updates.restartText");
  // Errors come from the main process in Portuguese; they go through the
  // rendered-text dictionary, as they did before this tab used lit-html.
  if (update.error) return ctx.localizedRenderedText(update.error);
  return t("updates.defaultText");
}

function detailRow(label, value) {
  return html`<div class="update-detail-row"><span>${label}</span><strong>${value}</strong></div>`;
}

function preference(ctx, field, labelKey, checked, { disabled = false, helpKey = "" } = {}) {
  const input = html`<input type="checkbox" data-update-pref=${field} .checked=${live(checked)} ?disabled=${disabled}>`;
  if (!helpKey) {
    return html`<div class="preference-item"><label>${input}<span class="preference-label-text">${ctx.t(labelKey)}</span></label></div>`;
  }
  return html`
    <div class="preference-item">
      <div class="preference-line">
        <label>
          ${input}
          <span class="preference-texts">
            <span class="preference-label-text">${ctx.t(labelKey)}</span>
            <span class="preference-note">${ctx.t(helpKey)}</span>
          </span>
        </label>
      </div>
    </div>
  `;
}

export function updatesView(ctx) {
  const { state, t } = ctx;
  const update = state.update || {};
  const preferences = state.settings?.update || {};
  const language = ctx.language();
  const appVersion = ctx.appVersion();
  const status = updateStatusMeta(t, update.status);
  const mode = updateMode(update, preferences, state.appPaths);
  const remote = updateChangelogSections(update.release?.body, t("updates.whatsNew"));
  const local = localChangelogSections(ctx.localChangelog(), update.currentVersion || appVersion, language, appVersion);
  const changelog = remote.length ? remote : local;
  const dataLocation = state.appPaths?.userData || t("settings.dataFolderFallback");
  const progress = Math.round(update.progress || 0);
  return html`
    <section>
      <div class="page-heading update-heading">
        <span class="page-heading-icon">${icon("download")}</span>
        <div>
          <h1>${t("updates.title")}</h1>
          <p>${t("updates.subtitle")}</p>
        </div>
      </div>

      <section class="update-grid">
        <article class="panel update-card update-status-card">
          <div class="update-card-title">
            <span class="update-hero-icon">${icon("download")}</span>
            <div>
              <span class="status-pill ${status.kind}">${status.label}</span>
              <h2>${update.status === "available" ? `DiskSnoop ${update.latestVersion ?? ""}` : t("updates.safeTitle")}</h2>
              <p>${statusText(ctx, update)}</p>
            </div>
          </div>
        </article>

        <article class="settings-card vertical update-card update-version-details">
          <h2>${t("updates.versionDetails")}</h2>
          <div class="update-detail-list">
            ${detailRow(t("updates.installedVersion"), update.currentVersion || appVersion)}
            ${detailRow(t("updates.latestVersion"), update.latestVersion || t("common.notAvailable"))}
            ${detailRow(t("updates.lastCheck"), updateDate(t, language, update.lastCheckAt))}
            ${detailRow(t("updates.channel"), localizedUpdateChannel(t, update.channel))}
            ${detailRow(t("updates.mode"), t(mode.modeKey))}
            ${detailRow(t("updates.artifact"), mode.isAutoUpdate ? t("updates.installerManaged") : update.asset?.name || t("updates.notSelected"))}
          </div>
          ${update.status === "downloading" ? html`<div class="update-progress">${progressBar(update.progress || 0)}<span>${`${progress}%`}</span></div>` : nothing}
          <div class="detail-actions update-actions">
            ${stateActions(ctx, update, mode)}
            ${button("secondary", "update-open-releases", "external", t("updates.openReleases"))}
            ${update.release?.url ? button("secondary", "update-open-release", "list", t("updates.openThisRelease")) : nothing}
          </div>
          <p class="update-action-note">${t(mode.isAssisted ? "updates.assistedText" : "updates.autoText")}</p>
        </article>

        <details class="settings-card update-card update-technical-details">
          <summary>${t("updates.technicalDetails")}</summary>
          <p>${t("updates.diagnosticsText")}</p>
          <div class="technical-details-grid">
            ${detailRow(t("updates.appMode"), localizedBuildMode(t, mode.buildMode))}
            ${detailRow(t("updates.engine"), t(mode.engineKey))}
            ${detailRow(t("updates.expectedRelease"), t(mode.releaseKey))}
            <div class="update-detail-row"><span>${t("updates.localData")}</span><strong class="update-local-data" translate="no" title=${dataLocation}>${dataLocation}</strong></div>
          </div>
          ${mode.noteKey ? html`<p class="muted">${t(mode.noteKey)}</p>` : nothing}
          <div class="detail-actions update-actions">
            ${button("secondary", "open-data-folder", "external", t("updates.openData"))}
          </div>
        </details>

        <article class="settings-card vertical update-card update-changelog-card">
          <h2>${t("updates.changelog")}</h2>
          ${!remote.length && local.length ? html`<p class="muted">${t("updates.localChangelog")}</p>` : nothing}
          ${changelog.length
            ? html`
              <div class="update-changelog" translate=${remote.length ? "no" : nothing}>
                ${changelog.map((section) => html`
                  <section>
                    <h3>${section.title}</h3>
                    <ul>${section.items.map((item) => html`<li>${item}</li>`)}</ul>
                  </section>
                `)}
              </div>
            `
            : html`<p class="muted">${t("updates.noChangelog")}</p>`}
        </article>

        <article class="settings-card vertical update-card update-preferences-card">
          <h2>${t("updates.preferences")}</h2>
          <div class="update-preferences">
            ${preference(ctx, "checkOnStartup", "updates.prefCheckStartup", preferences.checkOnStartup !== false)}
            ${preference(ctx, "includeBeta", "updates.prefBeta", preferences.includeBeta !== false)}
            ${preference(ctx, "autoDownload", "updates.prefAutoDownload", preferences.autoDownload !== false, { disabled: Boolean(preferences.preferManual), helpKey: "updates.prefAutoDownloadHelp" })}
            ${preference(ctx, "preferManual", "updates.prefManual", Boolean(preferences.preferManual))}
          </div>
          ${update.ignoredVersion ? html`<p class="muted">${t("updates.ignored", { version: update.ignoredVersion })}</p>` : nothing}
          ${update.remindAfter ? html`<p class="muted">${t("updates.reminder", { date: updateDate(t, language, update.remindAfter) })}</p>` : nothing}
        </article>
      </section>
    </section>
  `;
}
