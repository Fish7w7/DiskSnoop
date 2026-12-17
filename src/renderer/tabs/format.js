// Date formatters of the migrated tabs, created once per language and options
// (F8 of 1.15): a render of History formats dozens of dates, and creating an
// Intl.DateTimeFormat costs far more than using one. Same output.

const formatters = new Map();

export function dateFormat(language, options) {
  const key = `${language}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(language, options);
    formatters.set(key, formatter);
  }
  return formatter;
}
