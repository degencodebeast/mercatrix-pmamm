"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const dash = (...p) => pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", ...p)).href;
const NOW = Date.parse("2026-12-08T14:01:00Z");
const actions = new Proxy({}, { get: () => () => {} });

async function view() {
  const helpers = await import(dash("tests", "helpers.mjs"));
  helpers.installFakeDom();
  const [launch, run, fx] = await Promise.all([import(dash("js", "pmamm", "launch.mjs")), import(dash("js", "pmamm", "launchrun.mjs")), import(dash("js", "pmamm", "launchfixtures.mjs"))]);
  const find = (node, id) => { let hit = null; helpers.walk(node, (n) => { if (!hit && n.attrs && n.attrs.id === id) hit = n; }); return hit; };
  return { ...launch, ...run, ...fx, textOf: helpers.textOf, find };
}
const setupView = (v, form, usdc = 5_000_000) => {
  const s = v.fixtureSnapshot("wallet", NOW);
  return v.renderLaunch({ ...s, wallet: { ...s.wallet, usdc }, form: { ...s.form, ...form }, run: null }, actions);
};

test("clampForm offers 7, 30 and 60 minutes only", async () => {
  const { clampForm } = await view();
  assert.deepEqual([5, 7, 20, 30, 45, 60, 90].map((m) => clampForm({ strike: 1, minutes: m }).minutes), [7, 7, 30, 30, 30, 60, 60]);
});

test("keeping is off for 7 minutes and kept off for it even when asked", async () => {
  const { clampForm } = await view();
  assert.equal(clampForm({ strike: 1, minutes: 7, keep: true }).keep, false);
  assert.equal(clampForm({ strike: 1, minutes: 30, keep: true }).keep, true);
  assert.equal(clampForm({ strike: 1, minutes: 60 }).keep, false);
});

test("the toggle is disabled at 7 minutes with the reason, enabled at 30 and 60 with the tab-open note", async () => {
  const v = await view();
  const sw = (m) => v.find(setupView(v, { minutes: m }), "keep-switch");
  assert.notEqual(sw(7).attrs.disabled, undefined);
  assert.match(v.textOf(v.find(setupView(v, { minutes: 7 }), "keep-note")), /Not available on 7-minute markets/);
  for (const m of [30, 60]) {
    assert.equal(sw(m).attrs.disabled, undefined);
    assert.equal(sw(m).attrs["aria-checked"], "false");
    const note = v.textOf(v.find(setupView(v, { minutes: m }), "keep-note"));
    assert.match(note, /heavy uninformed flow/);
    assert.match(note, /Keep this tab open; it never re-prices in the last 10 minutes\./);
  }
});

test("the duration choice labels each length with its backtest", async () => {
  const v = await view();
  const t = (m) => v.textOf(v.find(setupView(v, { minutes: 7 }), `dur-${m}`));
  assert.match(t(7), /7 min.*Backtested on 6,179 seven-minute BTC events \(Brier 0\.12 vs 0\.25 for a 50% guess\).*BACKTEST/);
  assert.match(t(30), /30 min.*Backtested on 1,441 thirty-minute BTC events \(Brier 0\.12 vs 0\.25\)/);
  assert.match(t(60), /Backtested on 720 one-hour BTC events \(Brier 0\.13 vs 0\.25\)/);
  assert.doesNotMatch(t(7) + t(30), /Not tested/);
});

test("the deposit is capped at 3 when keeping is on, 4 when off", async () => {
  const { clampForm } = await view();
  assert.equal(clampForm({ strike: 1, minutes: 30, keep: true, deposit: 4 }).deposit, 3);
  assert.equal(clampForm({ strike: 1, minutes: 30, keep: false, deposit: 4 }).deposit, 4);
});

test("the budget split uses the real burner balance", async () => {
  const v = await view();
  const split = (usdc, form) => v.textOf(v.find(setupView(v, { minutes: 30, ...form }, usdc), "budget-split"));
  assert.equal(split(5_000_000, { deposit: 3 }), "Deposit 3 mUSDC · keeper budget 2 mUSDC");
  assert.equal(split(4_000_000, { deposit: 3 }), "Deposit 3 mUSDC · keeper budget 1 mUSDC");
});

test("keeperPlan derives the max trade and max loss from the budget", async () => {
  const { keeperPlan } = await view();
  const lim = { maxTrade: 1, maxLoss: 2, minEdge: 0.01 };
  assert.deepEqual(keeperPlan({ deposit: 3, keep: true, limits: lim }, 5e6), { balance: 5, budget: 2, maxLoss: 2, maxTrade: 1 });
  assert.deepEqual(keeperPlan({ deposit: 3, keep: true, limits: lim }, 3.5e6), { balance: 3.5, budget: 0.5, maxLoss: 0.5, maxTrade: 0.5 });
  assert.equal(keeperPlan({ deposit: 3, keep: true, limits: lim }, null).budget, 2);
  assert.equal(keeperPlan({ deposit: 3, keep: true, limits: { ...lim, maxLoss: 9, maxTrade: 9 } }, 5e6).maxLoss, 2);
  assert.deepEqual(keeperPlan({ deposit: 4, keep: false, limits: lim }, 4e6), { balance: 4, budget: 0, maxLoss: 2, maxTrade: 1 });
});

test("the keep-on view shows the keeper's max trade from the budget", async () => {
  const v = await view();
  const cap = v.textOf(v.find(setupView(v, { minutes: 30, keep: true, deposit: 3 }), "keep-cap"));
  assert.match(cap, /max trade 1\.00 mUSDC · max loss 2\.00 mUSDC.*2 mUSDC budget/);
});

test("fixture states for a 30-minute market with keeping on render the chart, countdown and trade log", async () => {
  const v = await view();
  for (const kind of ["repricing-30", "settled-30"]) {
    const s = v.fixtureSnapshot(kind, NOW);
    assert.equal(s.run.form.minutes, 30);
    assert.equal(s.run.endTs * 1000 - s.run.startMs, 30 * 60_000);
    const root = v.renderLaunch({ ...s, trade: { side: "YES", trade: null } }, actions);
    assert.ok(v.find(root, "trade-log"));
    assert.ok(v.find(root, "pool-card"));
  }
  assert.equal(v.fixtureSnapshot("repricing-30", NOW).run.kind, "repricing");
  assert.equal(v.fixtureSnapshot("settled-30", NOW).run.kind, "settled");
});
