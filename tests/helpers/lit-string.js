"use strict";

// Joins a lit-html template result into one string, for assertions in Node
// (no DOM). Values are inserted as they are, without escaping: escaping and
// DOM updates are tested in the real page (tests/e2e/tabs.spec.js). Handles
// the directives the tabs use: live(value) and repeat(items, key, template).
const NOTHING = Symbol.for("lit-nothing");

function litString(value) {
  if (value == null || value === NOTHING) return "";
  if (Array.isArray(value)) return value.map(litString).join("");
  if (value._$litType$) {
    return value.strings.reduce((out, text, index) => out + text + (index < value.values.length ? litString(value.values[index]) : ""), "");
  }
  if (value._$litDirective$) {
    const args = value.values;
    if (Array.isArray(args[0]) && typeof args.at(-1) === "function" && args.length >= 2) {
      const template = args.at(-1);
      return args[0].map((item, index) => litString(template(item, index))).join("");
    }
    return litString(args[0]);
  }
  return String(value);
}

module.exports = { litString };
