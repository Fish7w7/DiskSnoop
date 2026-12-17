// Tabs rendered with lit-html (F8 of 1.15): Settings, History and Update.
//
// renderer.js keeps the single state object, the app shell and the delegated
// event handlers. For a migrated tab it creates one root element inside the
// content area, calls render() on every app render and unmount() when the
// tab is left. lit-html keeps the DOM of the root and changes only the
// bindings whose values changed, so a render with the same state changes
// nothing. Each view takes `ctx`, the state and helpers renderer.js passes.
//
// The root carries the i18n "managed" marker: its text comes from translation
// keys, and the legacy rendered-text translator (i18n.js) skips it.
import { nothing, render } from "lit-html";
import { historyView } from "./history.js";
import { iconPathsMarkup, illustrationMarkup } from "./icons.js";
import { settingsView } from "./settings.js";
import { createUpdateController, updatesView } from "./updates.js";

const VIEWS = { settings: settingsView, history: historyView, updates: updatesView };

function createRoot(id) {
  const root = document.createElement("div");
  root.className = "tab-root";
  root.setAttribute(window.diskSnoopI18n.MANAGED_ATTRIBUTE, id);
  return root;
}

window.diskSnoopTabs = Object.freeze({
  isMigrated: (id) => Object.hasOwn(VIEWS, id),
  createRoot,
  render(id, root, ctx) {
    render(VIEWS[id](ctx), root);
  },
  unmount(root) {
    render(nothing, root);
  },
  createUpdateController,
  iconPathsMarkup,
  illustrationMarkup
});
