"use strict";

// ESLint with a ratchet over the problems that predate ESLint (see
// eslint.config.js).
//
//   node scripts/lint.js                       fail on any new problem, and
//                                              on a baseline above reality
//   node scripts/lint.js --update-baseline     lower the baseline to the
//                                              current problems
//   node scripts/lint.js --update-baseline --allow-new
//                                              also accept new problems
//                                              (needs a reviewed reason)
//
// The baseline counts problems per file and rule. A run fails when:
//   - a file has more problems of a rule than recorded (a new problem);
//   - a file has fewer problems than recorded (a fixed problem): the
//     baseline must be lowered in the same change, so the fixed problem
//     cannot come back unnoticed later;
//   - any file fails to parse.

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BASELINE = path.join(ROOT, "eslint-baseline.json");

function key(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function count(results) {
  const counts = {};
  for (const result of results) {
    for (const message of result.messages) {
      const rule = message.ruleId || "fatal";
      const file = key(result.filePath);
      counts[file] ||= {};
      counts[file][rule] = (counts[file][rule] || 0) + 1;
    }
  }
  return counts;
}

// Compares problem counts with the baseline. Pure, for the tests.
function compare(current, baseline) {
  const regressions = [];
  const stale = [];
  let tracked = 0;
  for (const [file, rules] of Object.entries(current)) {
    for (const [rule, amount] of Object.entries(rules)) {
      const allowed = rule === "fatal" ? 0 : baseline[file]?.[rule] || 0;
      tracked += Math.min(amount, allowed);
      if (amount > allowed) regressions.push({ file, rule, amount, allowed });
    }
  }
  for (const [file, rules] of Object.entries(baseline)) {
    for (const [rule, allowed] of Object.entries(rules)) {
      const amount = current[file]?.[rule] || 0;
      if (amount < allowed) stale.push({ file, rule, amount, allowed });
    }
  }
  return { regressions, stale, tracked };
}

// The baseline after --update-baseline: never above the old one unless new
// problems are explicitly accepted.
function nextBaseline(current, baseline, allowNew) {
  const next = {};
  const refused = [];
  for (const file of Object.keys(current).sort()) {
    for (const rule of Object.keys(current[file]).sort()) {
      const amount = current[file][rule];
      const allowed = rule === "fatal" ? 0 : baseline[file]?.[rule] || 0;
      const value = allowNew ? amount : Math.min(amount, allowed);
      if (amount > value) refused.push({ file, rule, amount, allowed });
      if (value > 0) {
        next[file] ||= {};
        next[file][rule] = value;
      }
    }
  }
  return { next, refused };
}

async function main(argv) {
  const { ESLint } = require("eslint");
  const eslint = new ESLint({ cwd: ROOT });
  const results = await eslint.lintFiles(["."]);
  const current = count(results);
  const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : {};

  if (argv.includes("--update-baseline")) {
    const { next, refused } = nextBaseline(current, baseline, argv.includes("--allow-new"));
    fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
    const total = Object.values(next).reduce((sum, rules) => sum + Object.values(rules).reduce((a, b) => a + b, 0), 0);
    console.log(`Baseline updated: ${total} existing problems in ${Object.keys(next).length} files.`);
    for (const { file, rule, amount, allowed } of refused) {
      console.error(`Not accepted (new problem): ${file} — ${rule}: ${amount} (baseline ${allowed}). Fix it, or rerun with --allow-new.`);
    }
    if (refused.length) process.exitCode = 1;
    return;
  }

  const { regressions, stale, tracked } = compare(current, baseline);
  if (regressions.length) {
    const formatter = await eslint.loadFormatter("stylish");
    const flagged = new Set(regressions.map(({ file, rule }) => `${file}|${rule}`));
    const relevant = results
      .map((result) => ({ ...result, messages: result.messages.filter((message) => flagged.has(`${key(result.filePath)}|${message.ruleId || "fatal"}`)) }))
      .filter((result) => result.messages.length)
      .map((result) => ({ ...result, errorCount: result.messages.length, warningCount: 0, fatalErrorCount: result.messages.filter((message) => message.fatal).length }));
    console.error(formatter.format(relevant));
    for (const { file, rule, amount, allowed } of regressions) {
      console.error(`New problem: ${file} — ${rule}: ${amount} (baseline ${allowed})`);
    }
  }
  for (const { file, rule, amount, allowed } of stale) {
    console.error(`Fixed problem still in the baseline: ${file} — ${rule}: ${amount} (baseline ${allowed}). Run npm run lint:baseline to lower it.`);
  }
  if (regressions.length || stale.length) process.exitCode = 1;
  console.log(`ESLint: ${results.length} files, ${tracked} existing problems tracked by the baseline, ${regressions.length} new, ${stale.length} stale.`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { compare, nextBaseline };
