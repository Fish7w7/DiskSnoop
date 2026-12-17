// Icons and empty-state illustrations (F8 of 1.15). Each one is written once,
// as a lit-html template without bindings. The tabs rendered by lit-html use
// the templates; the legacy HTML-string templates of renderer.js use their
// markup, which is the only string such a template holds.
import { html, svg, nothing } from "lit-html";

const ICON_PATHS = {
  logo: svg`<path d="M12 2C8 6.2 5 9.5 5 13.4A7 7 0 0 0 19 13.4C19 9.5 16 6.2 12 2Z"/><path d="M12 10a3 3 0 0 0-3 3 3 3 0 0 0 6 0" class="icon-cut"/>`,
  home: svg`<path d="m3 11 9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>`,
  folder: svg`<path d="M3 6h7l2 2h9v11H3z"/>`,
  clipboard: svg`<path d="M8 4h8l1 3H7z"/><path d="M6 6H5v15h14V6h-1"/><path d="M9 11h6M9 15h6"/>`,
  shield: svg`<path d="M12 3 20 6v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-5"/>`,
  lock: svg`<rect x="6" y="10" width="12" height="10" rx="2"/><path d="M9 10V7a3 3 0 0 1 6 0v3"/>`,
  settings: svg`<path d="M12.2 2h-.4l-1 3.1a7.5 7.5 0 0 0-1.7.7L6.2 4.3l-1.9 1.9 1.5 2.9c-.3.5-.5 1.1-.7 1.7L2 11.8v.4l3.1 1c.2.6.4 1.2.7 1.7l-1.5 2.9 1.9 1.9 2.9-1.5c.5.3 1.1.5 1.7.7l1 3.1h.4l1-3.1c.6-.2 1.2-.4 1.7-.7l2.9 1.5 1.9-1.9-1.5-2.9c.3-.5.5-1.1.7-1.7l3.1-1v-.4l-3.1-1a7.5 7.5 0 0 0-.7-1.7l1.5-2.9-1.9-1.9-2.9 1.5a7.5 7.5 0 0 0-1.7-.7z"/><circle cx="12" cy="12" r="3"/>`,
  disk: svg`<path d="M5 6c0-2 14-2 14 0v12c0 2-14 2-14 0z"/><path d="M5 6c0 2 14 2 14 0"/><circle cx="12" cy="14" r="2"/>`,
  file: svg`<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/>`,
  copy: svg`<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>`,
  cube: svg`<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12 4 7.5M12 12l8-4.5M12 12v9"/>`,
  search: svg`<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>`,
  chevron: svg`<path d="m7 10 5 5 5-5"/>`,
  globe: svg`<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>`,
  download: svg`<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>`,
  database: svg`<path d="M5 6c0-2 14-2 14 0s-14 2-14 0v12c0 2 14 2 14 0V6"/><path d="M5 12c0 2 14 2 14 0"/>`,
  clock: svg`<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>`,
  list: svg`<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h1M3 12h1M3 18h1"/>`,
  ban: svg`<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>`,
  refresh: svg`<path d="M21 12a9 9 0 0 1-15.1 6.6"/><path d="M3 12A9 9 0 0 1 18.1 5.4"/><path d="M6 18.6H2.5V22"/><path d="M18 5.4h3.5V2"/>`,
  reset: svg`<path d="M9 7H4V2"/><path d="M4.6 7A8 8 0 1 1 4 12"/>`,
  trash: svg`<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 14h10l1-14"/><path d="M9 7V4h6v3"/>`,
  external: svg`<path d="M14 3h7v7"/><path d="M21 3 10 14"/><path d="M19 14v7H3V5h7"/>`,
  check: svg`<path d="m5 12 4 4 10-10"/>`
};

const ILLUSTRATIONS = {
  folder: html`<svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 18h19l6 7h23v25H8z"/><path d="M8 26h48"/><path d="M25 38h14"/></svg>`,
  search: html`<svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="28" cy="28" r="18"/><path d="m41 41 13 13"/><path d="M21 28h14"/></svg>`,
  history: html`<svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="33" cy="33" r="22"/><path d="M33 20v14l9 6"/><path d="M11 14v12h12"/><path d="M13 24A24 24 0 0 1 33 9"/></svg>`
};

function staticMarkup(template) {
  return template ? template.strings.join("") : "";
}

export function icon(name, className = "") {
  return html`<svg class="icon ${className}" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] || nothing}</svg>`;
}

export function illustration(kind) {
  return ILLUSTRATIONS[kind] || ILLUSTRATIONS.search;
}

export function iconPathsMarkup(name) {
  return staticMarkup(ICON_PATHS[name]);
}

export function illustrationMarkup(kind) {
  return staticMarkup(illustration(kind));
}
