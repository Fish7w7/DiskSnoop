// Entry of the renderer bundle (scripts/build-renderer.js). The imports keep
// the order of the former <script> tags in index.html. Each script still
// publishes its API on window, as before; esbuild only joins them into
// dist/renderer.bundle.js. The early boot scripts (boot-theme-init.js,
// i18n.js and boot-status.js) stay as separate files in index.html because
// they must run before the stylesheet and the boot screen.
import "../shared/codes.js";
import "./local-changelog.js";
import "./color-utils.js";
import "./overview-comparison.js";
import "./large-folder-tree.js";
import "./content-browser.js";
import "./candidate-ai-analysis.js";
import "./candidate-batch-actions.js";
import "./candidate-space.js";
import "./custom-select.js";
// Settings, History and Update, rendered with lit-html (F8 of 1.15).
import "./tabs/index.js";
import "./renderer.js";
