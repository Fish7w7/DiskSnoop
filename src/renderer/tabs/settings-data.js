// Settings tab data (F8 of 1.15): the option lists of the tab and the accent
// color warnings. No DOM access: the theme colors are passed in.

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const ACCENT_PRESETS = [
  "#2f80ff", "#ff2e97", "#00c2a8", "#ff6b35",
  "#8b5cf6", "#f2c94c", "#e63946", "#38b000"
];

export const THEMES = ["light", "dark", "paper", "graphite", "system"];

export const CATEGORIES = [
  ["appearance", "settings.category.appearance", "settings"],
  ["analysis", "settings.category.analysis", "search"],
  ["quarantine", "settings.category.quarantine", "shield"],
  ["scope", "settings.category.scope", "folder"],
  ["shortcuts", "settings.shortcutsCategory", "list"],
  ["maintenance", "settings.category.maintenance", "database"],
  ["updates", "settings.category.updates", "refresh"]
];

// [label key, setting, options as [label, value], default]. Sizes are written
// the same way in both languages; days are translated.
export const SCAN_LIMITS = [
  ["settings.largeFileFrom", "largeFileSize", [["250 MB", 250 * MB], ["500 MB", 500 * MB], ["1 GB", GB], ["5 GB", 5 * GB], ["10 GB", 10 * GB]]],
  ["settings.largeFolderFrom", "largeFolderSize", [["500 MB", 500 * MB], ["1 GB", GB], ["2 GB", 2 * GB], ["5 GB", 5 * GB], ["10 GB", 10 * GB]]],
  ["settings.duplicateFrom", "duplicateFileSize", [["10 MB", 10 * MB], ["50 MB", 50 * MB], ["100 MB", 100 * MB], ["500 MB", 500 * MB], ["1 GB", GB]], 50 * MB],
  ["settings.oldFileAfter", "oldFileDays", [[30], [90], [180], [365]].map(([days]) => [{ days }, days])]
];

// [setting value, label key, help key].
export const SCAN_ENGINES = [
  ["automatic", "settings.engineAutomatic", "settings.engineAutomaticHelp"],
  ["native", "settings.engineNative", "settings.engineNativeHelp"],
  ["compatibility", "settings.engineCompatibility", "settings.engineCompatibilityHelp"]
];

export const DETECTORS = [
  ["settings.detectorNodeModules", "detectNodeModules"],
  ["settings.detectorBuildCaches", "detectBuildCaches"],
  ["settings.detectorOldInstallers", "detectOldInstallers"],
  ["settings.detectorOldDownloads", "detectOldDownloads"],
  ["settings.detectorOldArchives", "detectOldArchives"],
  ["settings.detectorLogsTemps", "detectLogsAndTemps"],
  ["settings.detectorVerifyHashes", "verifyDuplicateHashes"]
];

export const IGNORE_PRESETS = [
  ["generated", "settings.presetGeneratedTitle", "settings.presetGeneratedText"],
  ["caches", "settings.presetCachesTitle", "settings.presetCachesText"],
  ["downloads", "settings.presetDownloadsTitle", "settings.presetDownloadsText"]
];

export const SHORTCUTS = [
  [["Ctrl", "N"], "settings.shortcutNewScan", "settings.shortcutNewScanHelp", "+"],
  [["/"], "settings.shortcutSearch", "settings.shortcutSearchHelp", "+"],
  [["Esc"], "settings.shortcutClose", "settings.shortcutCloseHelp", "+"],
  [["↑", "↓"], "settings.shortcutNavigate", "settings.shortcutNavigateHelp", "/"],
  [["C"], "settings.shortcutCopyPath", "settings.shortcutCopyPathHelp", "+"]
];

const STATUS_COLLISION_THRESHOLD = 60;

// Warnings for a custom accent: contrast below 3:1 against the background, and
// colors too close to the danger, warning and success colors of the theme.
// They inform; the color is applied anyway.
export function accentWarningList(accent, tokens, { contrastRatio, rgbDistance }) {
  if (!accent) return [];
  const warnings = [];
  if (contrastRatio(accent, tokens.background) < 3) warnings.push({ type: "contrast", messageKey: "settings.accentWarningContrast" });
  for (const status of ["danger", "warning", "success"]) {
    if (rgbDistance(accent, tokens[status]) < STATUS_COLLISION_THRESHOLD) {
      warnings.push({ type: "status", messageKey: "settings.accentWarningStatus", status });
    }
  }
  return warnings;
}
