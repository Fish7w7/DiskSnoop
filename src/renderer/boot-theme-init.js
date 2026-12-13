// Runs before the stylesheet so the first frame already uses the saved theme
// and language. Kept as a file (not inline) for the Content Security Policy.
const bootLanguage = new URLSearchParams(location.search).get("bootLanguage");
document.documentElement.lang = bootLanguage === "pt-BR" ? "pt-BR" : "en-US";
try {
  const bootTheme = new URLSearchParams(location.search).get("bootTheme");
  const savedTheme = localStorage.getItem("disksnoop-theme");
  const legacyThemes = { hacker: "graphite", neon: "graphite" };
  const supportedThemes = ["light", "dark", "paper", "graphite", "system"];
  const normalizeTheme = (value) => {
    const theme = String(value || "").toLowerCase();
    if (supportedThemes.includes(theme)) return theme;
    return legacyThemes[theme] || "dark";
  };
  const normalizedSavedTheme = normalizeTheme(savedTheme);
  document.documentElement.dataset.theme = savedTheme
    ? normalizedSavedTheme
    : bootTheme
      ? normalizeTheme(bootTheme)
      : normalizedSavedTheme;
  if (savedTheme && savedTheme !== normalizedSavedTheme) {
    localStorage.setItem("disksnoop-theme", normalizedSavedTheme);
  }
} catch {}
