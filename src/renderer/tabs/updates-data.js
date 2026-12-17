// Update tab data (F8 of 1.15): status, mode and release notes. Pure
// functions of the update state; `t` is passed in for the localized labels.

import { dateFormat } from "./format.js";

const STATUS = {
  idle: ["status.idle", "neutral"],
  checking: ["status.checking", "info"],
  "up-to-date": ["status.upToDate", "success"],
  available: ["status.available", "warning"],
  downloading: ["status.downloading", "info"],
  downloaded: ["status.downloaded", "success"],
  "restart-required": ["status.restartRequired", "warning"],
  error: ["status.error", "danger"],
  offline: ["status.offline", "neutral"],
  ignored: ["status.ignored", "neutral"]
};

export function updateStatusMeta(t, status) {
  const [key, kind] = STATUS[status] || STATUS.idle;
  return { label: t(key), kind };
}

export function updateDate(t, language, value) {
  if (!value) return t("updates.notChecked");
  return dateFormat(language, { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export function localizedUpdateChannel(t, value) {
  return value === "Estável" ? t("updates.channelStable") : value || t("updates.channelStable");
}

const BUILD_MODES = { Desenvolvimento: "updates.buildDevelopment", Portable: "updates.buildPortable", Instalado: "updates.buildInstalled" };

export function localizedBuildMode(t, value) {
  return BUILD_MODES[value] ? t(BUILD_MODES[value]) : value || t("updates.buildDevelopment");
}

// How this build updates itself, as message keys.
export function updateMode(update, preferences, appPaths) {
  const buildMode = update.buildMode || appPaths?.buildMode || "Desconhecido";
  const installed = buildMode === "Instalado";
  const isAutoUpdate = update.updateMode === "auto" && update.buildMode === "Instalado";
  return {
    buildMode,
    isAutoUpdate,
    isAssisted: !isAutoUpdate || Boolean(preferences.preferManual),
    canDownload: isAutoUpdate || Boolean(update.asset?.url),
    modeKey: isAutoUpdate ? "updates.autoMode" : installed && preferences.preferManual ? "updates.manualPreferenceMode" : "updates.assistedMode",
    engineKey: isAutoUpdate
      ? "updates.engineActive"
      : installed && preferences.preferManual
        ? "updates.engineManualPreference"
        : installed && update.autoUpdaterAvailable === false
          ? "updates.engineMissing"
          : "updates.engineAssisted",
    releaseKey: installed && !preferences.preferManual ? "updates.expectedInstalled" : "updates.expectedAssisted",
    noteKey: installed && preferences.preferManual ? "updates.manualNote" : preferences.includeBeta ? "updates.betaNote" : ""
  };
}

function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function normalizeReleaseNotesBody(body) {
  return decodeHtmlEntities(String(body || ""))
    .replace(/\r/g, "")
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\s*h([1-4])[^>]*>/gi, (_match, level) => `\n${"#".repeat(Number(level))} `)
    .replace(/<\s*\/h[1-4]\s*>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n- ")
    .replace(/<\s*\/li\s*>/gi, "\n")
    .replace(/<\s*\/?(ul|ol)[^>]*>/gi, "\n")
    .replace(/<\s*p[^>]*>/gi, "\n")
    .replace(/<\s*\/p\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function cleanReleaseNotesText(value) {
  return decodeHtmlEntities(value)
    .replace(/<\/?[^>]+>/g, "")
    .replace(/^\s*[-*]\s+/, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function shouldShowChangelogSection(title) {
  const normalized = String(title || "").toLowerCase();
  if (!normalized) return false;
  if (/^disksnoop\s+v?\d/i.test(normalized)) return false;
  return !["como instalar", "limites conhecidos", "how to install", "known limits"].includes(normalized);
}

// Sections of the published release notes. Their text is shown as published:
// the notes are data, not interface text. Bullets without a heading go in one
// section whose title is `fallbackTitle`.
export function updateChangelogSections(body, fallbackTitle) {
  const text = normalizeReleaseNotesBody(body);
  if (!text) return [];
  const sections = [];
  const fallbackItems = [];
  let current = null;
  const pushCurrent = () => {
    if (current?.items.length) sections.push(current);
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,4}\s+/.test(line)) {
      const heading = cleanReleaseNotesText(line.replace(/^#+\s*/, "").trim());
      pushCurrent();
      current = shouldShowChangelogSection(heading) ? { title: heading, items: [] } : null;
      continue;
    }
    const bullet = line.match(/^[-*]\s+(.+)$/) || line.match(/^\d+[.)]\s+(.+)$/);
    const item = cleanReleaseNotesText(bullet?.[1] || "");
    if (item && current) current.items.push(item);
    else if (item) fallbackItems.push(item);
  }
  pushCurrent();
  if (!sections.length && fallbackItems.length) sections.push({ title: fallbackTitle, items: fallbackItems });
  return sections.slice(0, 6).map((section) => ({ title: section.title, items: section.items.slice(0, 8) }));
}

// Notes bundled with the app (local-changelog.js), in the interface language.
export function localChangelogSections(entries, version, language, appVersion) {
  const versionEntry = entries?.[String(version || appVersion)] || entries?.[appVersion];
  const entry = versionEntry?.[language] || versionEntry?.["pt-BR"] || versionEntry;
  if (!entry || !Array.isArray(entry.sections)) return [];
  return entry.sections
    .filter((section) => section?.title && Array.isArray(section.items) && section.items.length)
    .slice(0, 6)
    .map((section) => ({ title: section.title, items: section.items.filter(Boolean).slice(0, 8) }));
}
