// Boot status text, shown until renderer.js takes over. Kept as a file (not
// inline) for the Content Security Policy.
(() => {
  const steps = { loading: "boot.loadingApp", ready: "boot.openingApp" };
  const status = document.querySelector("[data-boot-status]");
  let current = "loading";

  const applyStep = () => {
    status.textContent = window.diskSnoopI18n.translate(document.documentElement.lang, steps[current]);
  };

  window.diskSnoopBoot = {
    setStep(step) {
      current = step;
      applyStep();
    }
  };

  applyStep();

  // Version from package.json, passed by the main process (appVersion).
  const version = new URLSearchParams(location.search).get("appVersion") || "";
  const versionLabel = document.querySelector(".boot-version");
  if (versionLabel && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) versionLabel.textContent = `v${version}`;
})();
