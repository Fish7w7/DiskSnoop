// Settings tab rendered with lit-html (F8 of 1.15). It reads state.settings
// and the helpers in ctx; its actions stay in the renderer's delegated
// handlers (data-action, data-setting, data-setting-toggle, data-field).
// Form controls bind their value as a live property, so a value set outside
// the control (reset, undo, a failed save) always reaches the element.
import { html, nothing } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { icon, message } from "./shared.js";
import { ACCENT_PRESETS, CATEGORIES, DETECTORS, IGNORE_PRESETS, SCAN_ENGINES, SCAN_LIMITS, SHORTCUTS, THEMES, accentWarningList } from "./settings-data.js";

function heading(ctx, iconName, title, subtitle) {
  return html`<div class="settings-detail-heading"><span>${icon(iconName)}</span><div><h2>${title}</h2><p>${subtitle}</p></div></div>`;
}

function themePicker(ctx, currentTheme) {
  return html`
    <div class="theme-picker">
      ${THEMES.map((value) => html`
        <button class="theme-card ${value === currentTheme ? "is-active" : ""}" data-action="select-theme" data-value=${value} type="button">
          <span class="theme-swatches" data-theme-preview=${value}>
            <span class="swatch swatch-bg"></span>
            <span class="swatch swatch-surface"></span>
            <span class="swatch swatch-accent"></span>
          </span>
          <span class="theme-card-label">${ctx.themeLabel(value)}</span>
          ${value === currentTheme ? icon("check") : nothing}
        </button>
      `)}
    </div>
  `;
}

// While the native color picker is open, the accent is previewed (applied and
// stored in state) but not saved: the reset button and the swatch preview
// follow the accent that was active when the picker opened. The warnings
// container has no whitespace of its own: the CSS hides it with :empty.
function accentPicker(ctx, accent) {
  const { t } = ctx;
  const previewing = ctx.accentPreviewStart() !== undefined;
  const committed = previewing ? ctx.accentPreviewStart() : accent;
  const warnings = accentWarningList(accent, ctx.themeColorTokens(), ctx.colorUtils);
  return html`
    <div class="accent-picker">
      ${ACCENT_PRESETS.map((hex) => html`
        <button class="accent-swatch ${hex === accent ? "is-active" : ""}" data-action="select-accent" data-value=${hex} style="background:${hex};" aria-label=${hex} type="button"></button>
      `)}
      <label class="accent-custom">
        <input type="color" data-action="select-accent-custom" .value=${live(accent || "#2f80ff")}>
        ${t("settings.accentCustom")}
      </label>
    </div>
    <div class="accent-preview" data-accent-preview style=${previewing && accent ? `background: ${accent};` : nothing}></div>
    <div class="accent-warnings" data-accent-warnings>${warnings.map((warning) => html`
      <p class="accent-warning" data-warning-type=${warning.type}>
        ${icon("warning")}${t(warning.messageKey, warning.status ? { status: t(`status.${warning.status}`) } : undefined)}
      </p>
    `)}</div>
    ${committed ? html`
      <button class="secondary reset-accent-button" data-action="reset-accent" type="button">
        ${icon("reset")}${t("settings.resetAccent")}
      </button>
    ` : nothing}
  `;
}

function options(list, current, label) {
  return list.map(([text, value]) => html`<option value=${value} .selected=${live(String(current) === String(value))}>${label(text)}</option>`);
}

function languageSelect(ctx) {
  const label = ctx.t("settings.languageLabel");
  return html`<div class="select-shell wide-select language-select"><select data-field="language" aria-label=${label}>${options(ctx.languageOptions, ctx.language(), (text) => text)}</select>${icon("chevron")}</div>`;
}

function settingSelect(ctx, [labelKey, field, list, fallback]) {
  const current = ctx.state.settings[field] || fallback || ctx.state.settings[field];
  const label = (text) => (typeof text === "object" ? ctx.t("settings.days", { count: text.days }) : text);
  return html`
    <div class="setting-row">
      <span>${ctx.t(labelKey)}</span>
      <div class="select-shell"><select data-setting=${field}>${options(list, Number(current), label)}</select>${icon("chevron")}</div>
    </div>
  `;
}

function engineSelect(ctx) {
  const { t } = ctx;
  const current = SCAN_ENGINES.find(([value]) => value === ctx.state.settings.scanEngine) || SCAN_ENGINES[0];
  return html`
    <div class="setting-row">
      <span>${t("settings.engineLabel")}</span>
      <div class="select-shell"><select data-setting="scanEngine" data-setting-text>${options(SCAN_ENGINES.map(([value, key]) => [key, value]), current[0], t)}</select>${icon("chevron")}</div>
    </div>
    <span>${t(current[2])}</span>
  `;
}

function checkLine(ctx, [labelKey, field]) {
  return html`<label class="check-line"><input type="checkbox" data-setting-toggle=${field} .checked=${live(ctx.state.settings[field] !== false)}>${ctx.t(labelKey)}</label>`;
}

function pathList(ctx, paths, type) {
  const { t } = ctx;
  if (!paths.length) return html`<div class="path-empty">${t(type === "included" ? "settings.noIncluded" : "settings.noIgnored")}</div>`;
  return html`
    <div class="path-list">
      ${paths.map((itemPath, index) => html`
        <div class="path-row">
          <span translate="no" title=${itemPath}>${itemPath}</span>
          <button class="icon-button" data-action="open-config-path" data-path=${itemPath} title=${t("settings.openPath")}>${icon("external")}</button>
          <button class="icon-button" data-action=${`remove-${type}-path`} data-index=${index} title=${t("settings.removePath")}>${icon("trash")}</button>
        </div>
      `)}
    </div>
  `;
}

function ignoredPresets(ctx) {
  const { t } = ctx;
  return html`
    <div class="ignored-suggestions">
      ${IGNORE_PRESETS.map(([key, titleKey, textKey]) => {
        const count = ctx.ignoredPresetCount(key);
        return html`
          <article class="ignored-suggestion ${count ? "" : "is-empty"}">
            <div class="ignored-suggestion-copy">
              <strong>${t(titleKey)}</strong>
              <p>${t(textKey)}</p>
            </div>
            <div class="ignored-suggestion-footer">
              <span class="ignored-suggestion-count">
                <strong>${count}</strong>
                <small>${t("settings.presetFound")}</small>
              </span>
              <button class="secondary ignored-suggestion-action" data-action="apply-ignore-preset" data-preset=${key} ?disabled=${!count}>${t("settings.presetIgnore")}</button>
            </div>
          </article>
        `;
      })}
    </div>
  `;
}

function shortcutRow(ctx, [keys, titleKey, helpKey, separator]) {
  return html`
    <div class="shortcut-setting-row">
      <div class="shortcut-keys" aria-label=${keys.join(` ${separator} `)}>
        ${keys.map((key, index) => html`${index ? html`<span aria-hidden="true">${separator}</span>` : nothing}<kbd>${key}</kbd>`)}
      </div>
      <div class="shortcut-description">
        <strong>${ctx.t(titleKey)}</strong>
        <span>${ctx.t(helpKey)}</span>
      </div>
    </div>
  `;
}

const SECTIONS = {
  appearance: (ctx) => {
    const { state, t } = ctx;
    return html`
      ${heading(ctx, "settings", t("settings.appearanceTitle"), t("settings.appearanceSubtitle"))}
      <section class="settings-card">
        <div><p>${t("settings.currentTheme")}</p><span>${t("settings.themeHelp")}</span></div>
        ${themePicker(ctx, state.settings.theme)}
      </section>
      <section class="settings-card vertical accent-settings-card">
        <div><p>${t("settings.accentLabel")}</p><span>${t("settings.accentHelp")}</span></div>
        ${accentPicker(ctx, state.settings.appearance?.customAccent || null)}
      </section>
      <section class="settings-card">
        <div><p>${t("settings.languageLabel")}</p><span>${t("settings.languageHelp")}</span></div>
        ${languageSelect(ctx)}
      </section>
    `;
  },
  analysis: (ctx) => {
    const { t } = ctx;
    return html`
      ${heading(ctx, "search", t("settings.category.analysis"), t("settings.analysisSubtitle"))}
      <section class="settings-card vertical">
        <h3>${t("settings.scanLimits")}</h3>
        ${SCAN_LIMITS.map((limit) => settingSelect(ctx, limit))}
      </section>
      <section class="settings-card vertical">
        <h3>${t("settings.engineTitle")}</h3>
        ${engineSelect(ctx)}
      </section>
      <section class="settings-card vertical">
        <h3>${t("settings.detectors")}</h3>
        ${DETECTORS.map((detector) => checkLine(ctx, detector))}
        <span>${t("settings.detectorsSafetyNote")}</span>
        <span>${t("settings.detectorsContextNote")}</span>
      </section>
    `;
  },
  quarantine: (ctx) => {
    const { state, t } = ctx;
    const location = state.settings.quarantinePath || state.appPaths?.defaultQuarantine || t("settings.dataFolderFallback");
    return html`
      ${heading(ctx, "shield", t("settings.category.quarantine"), t("settings.quarantineSubtitle"))}
      <section class="settings-card vertical">
        <div class="settings-stats"><span><strong>${ctx.activeQuarantineCount()}</strong> ${t("settings.quarantineItems")}</span><span><strong>${ctx.compactBytes(ctx.totalQuarantined())}</strong> ${t("settings.quarantineProtected")}</span></div>
        <p>${message(ctx, "settings.quarantineLocationLine", { path: location })}</p>
        <div class="detail-actions">
          <button class="secondary" data-action="choose-quarantine">${icon("folder")}${t("settings.changeFolder")}</button>
          <button class="secondary" data-action="open-quarantine">${icon("external")}${t("settings.openQuarantine")}</button>
          <button class="secondary" data-action="reset-quarantine-path">${icon("reset")}${t("settings.useDefault")}</button>
        </div>
        <span>${t("settings.quarantineSameDiskNote")}</span>
      </section>
    `;
  },
  scope: (ctx) => {
    const { state, t } = ctx;
    const included = state.settings.includedPaths || [];
    const ignored = state.settings.ignoredPaths || [];
    return html`
      ${heading(ctx, "folder", t("settings.category.scope"), t("settings.scopeSubtitle"))}
      <section class="settings-card vertical">
        <div class="scope-head"><div><p>${t("settings.includedFolders")} <strong>${included.length}</strong></p><span>${t("settings.includedHelp")}</span></div><button class="secondary" data-action="add-included-folder">${icon("folder")}${t("settings.addFolder")}</button></div>
        ${pathList(ctx, included, "included")}
        <div class="detail-actions compact-actions"><button class="secondary" data-action="clear-included" ?disabled=${!included.length}>${icon("trash")}${t("settings.clearIncluded")}</button></div>
      </section>
      <section class="settings-card vertical">
        <div class="scope-head"><div><p>${t("settings.ignoredFolders")} <strong>${ignored.length}</strong></p><span>${t("settings.ignoredHelp")}</span></div><button class="secondary" data-action="add-ignored-folder">${icon("folder")}${t("settings.addFolder")}</button></div>
        ${ignoredPresets(ctx)}
        ${pathList(ctx, ignored, "ignored")}
        <div class="detail-actions compact-actions"><button class="secondary" data-action="show-ignored" ?disabled=${!ignored.length}>${icon("list")}${t("settings.showIgnored")}</button><button class="secondary" data-action="reset-ignored" ?disabled=${!ignored.length}>${icon("reset")}${t("settings.resetIgnored")}</button></div>
      </section>
    `;
  },
  shortcuts: (ctx) => html`
    ${heading(ctx, "list", ctx.t("settings.shortcutsTitle"), ctx.t("settings.shortcutsSubtitle"))}
    <section class="settings-card vertical shortcuts-card">
      ${SHORTCUTS.map((shortcut) => shortcutRow(ctx, shortcut))}
    </section>
  `,
  maintenance: (ctx) => {
    const { state, t } = ctx;
    const historyCount = Array.isArray(state.history) ? state.history.length : 0;
    const loadedCount = state.scanResult ? 1 : 0;
    const cached = ctx.hasCachedScan();
    const dataLocation = state.appPaths?.userData || t("settings.dataFolderFallback");
    return html`
      ${heading(ctx, "database", t("settings.category.maintenance"), t("settings.maintenanceSubtitle"))}
      <section class="settings-card vertical">
        <div class="settings-stats"><span><strong>${historyCount}</strong> ${t(historyCount === 1 ? "settings.historyCountOne" : "settings.historyCountMany")}</span><span><strong>${loadedCount}</strong> ${t(loadedCount === 1 ? "settings.loadedScanOne" : "settings.loadedScanMany")}</span><span><strong>${t(cached ? "settings.yes" : "settings.no")}</strong> ${t("settings.cachedReport")}</span></div>
        <p>${message(ctx, "settings.appDataLine", { path: dataLocation })}</p>
        <p>${message(ctx, "settings.auditLogLine", { path: state.appPaths?.auditLog || `${dataLocation}\\audit-log.jsonl` })}</p>
        <div class="detail-actions"><button class="secondary" data-action="open-data-folder">${icon("external")}${t("settings.openAppData")}</button><button class="secondary" data-action="clear-local-scan" ?disabled=${!cached}>${icon("trash")}${t("settings.clearLocalScan")}</button><button class="secondary" data-action="clear-history">${icon("trash")}${t("settings.clearHistory")}</button><button class="outline-danger" data-action="reset-settings">${icon("reset")}${t("settings.resetSettings")}</button></div>
        <span>${t("settings.maintenanceNote")}</span>
      </section>
    `;
  },
  updates: (ctx) => {
    const { t } = ctx;
    // "v" and the version in one text node, as in the legacy markup: split
    // in two, the pair "v1" loses its kerning (a visible pixel difference).
    return html`
      ${heading(ctx, "refresh", t("settings.category.updates"), t("settings.updatesSubtitle"))}
      <section class="settings-card vertical settings-update-shortcut">
        <p>${t("settings.installedVersion")} <strong>${`v${ctx.appVersion()}`}</strong></p>
        <span>${t("settings.updatesShortcutNote")}</span>
        <div class="detail-actions"><button class="primary" data-action="tab" data-tab="updates">${icon("refresh")}${t("settings.openUpdates")}</button></div>
      </section>
    `;
  }
};

export function settingsView(ctx) {
  const { state, t } = ctx;
  const section = SECTIONS[state.settingsSection] ? state.settingsSection : "appearance";
  return html`
    <section class="settings-view">
      <div class="page-heading">
        <h1>${t("settings.title")}</h1>
        <p>${t("settings.subtitle")}</p>
      </div>
      <div class="settings-layout">
        <nav class="settings-categories" aria-label=${t("settings.categoriesAria")}>
          ${CATEGORIES.map(([id, labelKey, iconName]) => html`<button class=${section === id ? "active" : ""} data-action="settings-section" data-section=${id}>${icon(iconName)}<span>${t(labelKey)}</span></button>`)}
        </nav>
        <main class="settings-detail">${SECTIONS[section](ctx)}</main>
      </div>
    </section>
  `;
}
