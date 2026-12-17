// Template helpers shared by the tabs rendered with lit-html (F8 of 1.15).
import { html, nothing } from "lit-html";
import { illustration } from "./icons.js";

export { icon } from "./icons.js";

// A message with data. The text comes from the translation and each {param}
// goes in <bdi translate="no">, the same markup formatHtml gives the legacy
// templates. lit-html binds every piece as text: no value is parsed as HTML.
export function message(ctx, key, params) {
  return ctx.parts(key, params).map((part) => (part.param ? html`<bdi translate="no">${part.value}</bdi>` : part.text));
}

export function emptyPanel(kind, title, text = "") {
  return html`
    <section class="empty-panel">
      <div class="empty-illustration">${illustration(kind)}</div>
      <div>
        <h3>${title}</h3>
        ${text ? html`<p>${text}</p>` : nothing}
      </div>
    </section>
  `;
}

export function progressBar(percent) {
  return html`<div class="progress"><span class="progress-fill" style="width:${Math.max(0, Math.min(100, percent))}%"></span></div>`;
}
