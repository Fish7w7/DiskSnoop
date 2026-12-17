"use strict";

// ESLint for DiskSnoop. Rules: @eslint/js "recommended" plus the rules that
// protect the Content Security Policy (no code compiled from strings). No
// formatting rules: legacy code is not reformatted.
//
// Problems that already existed when ESLint was introduced (1.15.0, F2) are
// recorded per file and rule in eslint-baseline.json. `npm run lint` fails
// only when a file gets more problems of a rule than the baseline allows, so
// new code must be clean while legacy problems stay visible.

const js = require("@eslint/js");

const shared = [
  "console", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "structuredClone",
  "globalThis", "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "AbortController", "AbortSignal",
  "performance", "fetch", "Intl", "WebAssembly"
];
const node = [
  ...shared, "require", "module", "exports", "__dirname", "__filename", "process", "Buffer", "setImmediate", "clearImmediate"
];
const browser = [
  ...shared, "window", "document", "navigator", "location", "history", "localStorage", "sessionStorage",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "matchMedia", "alert", "confirm",
  "Node", "NodeFilter", "Element", "HTMLElement", "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLButtonElement",
  "Event", "CustomEvent", "KeyboardEvent", "MouseEvent", "PointerEvent", "FocusEvent",
  "MutationObserver", "ResizeObserver", "IntersectionObserver", "DOMParser", "CSS", "Image", "Blob", "FileReader", "DOMRect", "XMLHttpRequest"
];
const toGlobals = (names, extra = {}) => ({ ...Object.fromEntries(names.map((name) => [name, "readonly"])), ...extra });

const securityRules = {
  "no-eval": "error",
  "no-implied-eval": "error",
  "no-new-func": "error",
  "no-script-url": "error"
};

module.exports = [
  {
    ignores: ["node_modules/**", "release/**", "tmp/**", "bench/out/**", "src/renderer/dist/**", "coverage/**"]
  },
  js.configs.recommended,
  {
    rules: securityRules,
    linterOptions: { reportUnusedDisableDirectives: "error" }
  },
  {
    // Main process, preload, scanner, build scripts and unit tests.
    files: ["src/main/**/*.js", "src/scanner/**/*.js", "scripts/**/*.js", "tests/*.js", "tests/helpers/**/*.js", "eslint.config.js", "playwright.config.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "commonjs", globals: toGlobals(node) }
  },
  {
    // Renderer scripts run as classic scripts in the sandboxed page. The
    // UMD-style modules also export through `module` when tests load them.
    files: ["src/renderer/**/*.js", "src/shared/**/*.js"],
    ignores: ["src/renderer/bundle-entry.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "script", globals: toGlobals(browser, { module: "readonly" }) }
  },
  {
    // Only these UMD modules read the shared codes with `require`, guarded by
    // `typeof require`: in main, scanner and tests. In the page, esbuild has
    // already resolved that require inside the bundle.
    files: ["src/renderer/candidate-space.js", "src/renderer/content-browser.js", "src/renderer/candidate-batch-actions.js"],
    languageOptions: { globals: toGlobals(browser, { module: "readonly", require: "readonly" }) }
  },
  {
    // Tabs rendered with lit-html (F8 of 1.15): ES modules joined by esbuild.
    files: ["src/renderer/tabs/**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: toGlobals(browser) }
  },
  {
    files: ["src/renderer/bundle-entry.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: {} }
  },
  {
    // Benchmarks and end-to-end tests run in Node and pass functions to the
    // page (page.evaluate), so both sets of globals apply.
    files: ["bench/**/*.js", "tests/e2e/**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "commonjs", globals: toGlobals([...node, ...browser]) }
  }
];
