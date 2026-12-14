const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compare, nextBaseline } = require("../scripts/lint");

const baseline = { "src/a.js": { "no-empty": 2, "no-unused-vars": 1 } };

test("lint: problema novo falha", () => {
  const result = compare({ "src/a.js": { "no-empty": 3, "no-unused-vars": 1 } }, baseline);
  assert.deepEqual(result.regressions, [{ file: "src/a.js", rule: "no-empty", amount: 3, allowed: 2 }]);
  assert.equal(compare({ "src/b.js": { "no-eval": 1 } }, baseline).regressions.length, 1);
});

test("lint: problema corrigido exige baixar o baseline, para não poder voltar", () => {
  const result = compare({ "src/a.js": { "no-empty": 1, "no-unused-vars": 1 } }, baseline);
  assert.deepEqual(result.regressions, []);
  assert.deepEqual(result.stale, [{ file: "src/a.js", rule: "no-empty", amount: 1, allowed: 2 }]);
  // After lowering, the fixed problem coming back is a regression again.
  const { next } = nextBaseline({ "src/a.js": { "no-empty": 1, "no-unused-vars": 1 } }, baseline, false);
  assert.deepEqual(next, { "src/a.js": { "no-empty": 1, "no-unused-vars": 1 } });
  assert.equal(compare({ "src/a.js": { "no-empty": 2, "no-unused-vars": 1 } }, next).regressions.length, 1);
  // A rule fixed completely leaves the baseline.
  assert.deepEqual(nextBaseline({ "src/a.js": { "no-empty": 2 } }, baseline, false).next, { "src/a.js": { "no-empty": 2 } });
});

test("lint: atualizar o baseline não aceita problemas novos sem --allow-new", () => {
  const current = { "src/a.js": { "no-empty": 4, "no-unused-vars": 1 }, "src/b.js": { "no-eval": 1 } };
  const refused = nextBaseline(current, baseline, false);
  assert.deepEqual(refused.next, baseline);
  assert.equal(refused.refused.length, 2);
  assert.deepEqual(nextBaseline(current, baseline, true).next, current);
  // Parse errors are never accepted.
  assert.equal(compare({ "src/a.js": { fatal: 1 } }, { "src/a.js": { fatal: 1 } }).regressions.length, 1);
});

test("lint: o baseline do repositório só lista problemas que existem", () => {
  const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "eslint-baseline.json"), "utf8"));
  for (const [file, rules] of Object.entries(recorded)) {
    assert.ok(fs.existsSync(path.join(__dirname, "..", file)), file);
    for (const amount of Object.values(rules)) assert.ok(Number.isInteger(amount) && amount > 0);
  }
});
