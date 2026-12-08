"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const FIX = path.join(ROOT, "dashboard", "tests", "fixtures", "pmamm");
const SRC = path.join(FIX, "sources");
const model = () => import("../../dashboard/js/pmamm/evidence-model.mjs");
const state = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
const LABELS = new Set(["Devnet", "Live", "Simulation", "Backtest", "Scripted trader", "Scripted fault"]);

const DATA = path.join(ROOT, "dashboard", "data");
const data = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8"));
const readSource = (rel) => fs.readFileSync(path.join(SRC, path.basename(rel)), "utf8");
const at = (obj, p) => p.split(".").reduce((o, k) => o[k], obj);

function claims(m) {
  const out = [];
  const walk = (o, where) => {
    if (o && typeof o === "object" && "snippet" in o) out.push([where, o]);
    else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, `${where}.${k}`);
  };
  walk(m.BACKTEST, "BACKTEST");
  walk(m.SIMULATION, "SIMULATION");
  walk(m.RUN2, "RUN2");
  return out;
}

test("every Backtest and Simulation number equals the number in its source file", async () => {
  const m = await model();
  const all = claims(m);
  assert.ok(all.length >= 30, `found ${all.length} numbers`);
  for (const [where, c] of all) {
    const lines = readSource(c.file).split("\n");
    assert.ok(lines[c.line - 1].includes(c.snippet), `${where}: line ${c.line} of ${c.file} lacks "${c.snippet}"`);
    const bare = (x) => x.replace(/^[+-]/, "");
    assert.ok(c.json?.rounded || c.snippet.includes(bare(c.text)), `${where}: shown ${c.text} not in snippet ${c.snippet}`);
    if (c.json?.rounded) assert.equal(Number(c.snippet.match(/\d\.\d+/)[0]).toFixed(c.json.digits), c.text, `${where}: shown ${c.text} not the source rounded`);
    if (c.json) {
      const v = at(JSON.parse(readSource(c.json.file)), c.json.path) * (c.json.scale || 1);
      assert.equal(Math.abs(Number(v.toFixed(c.json.digits))), Math.abs(Number(c.text)), `${where}: json ${v} vs shown ${c.text}`);
    }
  }
});

test("the shown sources match the originals in docs/probes when present", () => {
  const dir = path.join(ROOT, "..", "..", "docs", "probes");
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(SRC).filter((x) => fs.existsSync(path.join(dir, x)))) assert.equal(fs.readFileSync(path.join(SRC, f), "utf8"), fs.readFileSync(path.join(dir, f), "utf8"), f);
});

test("the horizon backtest files exist in docs/probes and equal the shown copies", () => {
  for (const f of ["BACKTEST_HORIZONS.md", "backtest-horizons-results.json"]) {
    const orig = path.join(ROOT, "docs", "probes", f);
    assert.ok(fs.existsSync(orig), `${f} missing from docs/probes`);
    assert.equal(fs.readFileSync(path.join(SRC, f), "utf8"), fs.readFileSync(orig, "utf8"), f);
  }
});

test("devnet model of the settled fixture", async () => {
  const { devnetModel } = await model();
  const m = devnetModel(state("state.settled.example.json"), "x.json");
  assert.equal(m.pending, false);
  assert.deepEqual(m.pools.map((p) => p.id), ["mercatrix", "naive", "seeded"]);
  assert.equal(m.pools[0].total.text, "-30.9 mUSDC");
  assert.deepEqual(m.pools[0].parts.map(([, x]) => x.text), ["-30.2 mUSDC", "-1.1 mUSDC", "+0.4 mUSDC"]);
  assert.equal(m.trades.length, 4);
  assert.ok(m.trades[0].url.startsWith("https://solscan.io/tx/") && m.trades[0].url.endsWith("?cluster=devnet"));
  assert.equal(m.trades[0].time >= m.trades[1].time, true);
  assert.equal(m.holds.length, 2);
  assert.match(m.holds[0].reason, /Stale|Sources/);
  assert.equal(m.settlement.status, "resolved");
  assert.equal(m.settlement.outcome, "NO");
  assert.equal(m.settlement.method, "60-second spot averages");
  assert.deepEqual(m.settlement.sources.map((s) => s.source), ["coinbase", "kraken"]);
  assert.equal(m.settlement.mean.text, "47,701.05");
  assert.equal(m.settlement.sigs.length, 3);
  assert.match(m.source, /^Source: x\.json/);
});

test("settlement uses sources[] and method when the state has them", async () => {
  const { devnetModel } = await model();
  const s = state("state.settled.example.json");
  s.settlement.method = "candle-close";
  s.settlement.sources = s.settlement.averages.map((a) => ({ source: a.source, value: a.average, kind: "candle close", samples: null, candle: a.candle }));
  delete s.settlement.averages;
  const m = devnetModel(s, "x");
  assert.equal(m.settlement.method, "Candle closes");
  assert.equal(m.settlement.sources[0].samples, null);
});

test("running fixture shows not settled; no state shows pending", async () => {
  const { devnetModel, LAST_RUN } = await model();
  const m = devnetModel(state("state.example.json"), "x");
  assert.equal(m.settlement.status, "pending");
  assert.equal(m.pools[0].basis, "marked to fair, not settled");
  const p = devnetModel(null, LAST_RUN);
  assert.equal(p.pending, true);
  assert.match(p.source, /dashboard\/data\/last-run\.json/);
});

test("every number in the devnet model carries an allowed label", async () => {
  const { devnetModel } = await model();
  for (const f of ["state.example.json", "state.settled.example.json"]) {
    const m = devnetModel(state(f), "x");
    const metrics = [];
    for (const p of m.pools) metrics.push(p.total, p.seed, p.price, p.gap, p.trades, ...p.parts.map((x) => x[1]));
    metrics.push(...m.controls.limits.map((x) => x[1]), ...m.settlement.sources?.map((x) => x.value) ?? [], ...(m.settlement.strike ? [m.settlement.strike] : []));
    for (const x of metrics) assert.ok(LABELS.has(x.label), `${f}: ${x.text} has label ${x.label}`);
    for (const t of m.trades) assert.ok(LABELS.has(t.label), t.label);
  }
});

test("run 2 copy takes its numbers from the published run files", async () => {
  const { devnetModel } = await model();
  const m = devnetModel(data("last-run.json"), "x", data("run1.json"));
  const r = m.run2;
  assert.equal(r.fault.swaps, "17");
  assert.equal(r.fault.label, "Scripted fault");
  assert.equal(r.accounting.diffRaw, "0");
  assert.equal(r.accounting.signatures, "93");
  assert.equal(r.ranking.ahead, true);
  assert.deepEqual([r.ranking.naive.text, r.ranking.mercatrix.text], ["-18.2 mUSDC", "-22.6 mUSDC"]);
  assert.equal(r.run1.diffRaw, "0");
  assert.deepEqual(r.run1.rows.map((x) => x.trades.text), ["20", "74", "10"]);
  for (const x of [r.accounting.total, r.accounting.own, ...r.run1.rows.flatMap((p) => [p.total, p.trades])]) assert.equal(x.label, "Devnet");
  assert.equal(devnetModel(state("state.settled.example.json"), "x", data("run1.json")).run2, null);
});

test("every pool of the published runs reconciles to the wallet", () => {
  for (const f of ["last-run.json", "run1.json"]) {
    const w = data(f).settlement.walletCheck;
    assert.equal(w.ok, true, f);
    assert.equal(Math.round(w.diff * 1e6), 0, f);
  }
});

test("the page text avoids the words the copy rules forbid", async () => {
  const mod = await model();
  const texts = [mod.TITLE, mod.PENDING_NOTE, mod.LIMITS, mod.BACKTEST.source, mod.SIMULATION.guard.source, mod.SIMULATION.keeping.source, mod.RUN2.source,
    JSON.stringify(mod.devnetModel(data("last-run.json"), "x", data("run1.json")).run2, (k, v) => (k === "snippet" ? undefined : v))];
  for (const f of ["state.example.json", "state.settled.example.json"]) texts.push(JSON.stringify(mod.devnetModel(state(f), "x")).replace(/"reason":"[^"]*"/g, ""));
  const ev = fs.readFileSync(path.join(ROOT, "dashboard", "js", "pmamm", "evidence.mjs"), "utf8");
  texts.push(...[...ev.matchAll(/[(,] ?"([^"\n]{12,})"(?=[,)])/g)].map((x) => x[1]));
  for (const t of texts) assert.doesNotMatch(t, /profit|break-even|breakeven|\bfirst\b|markout|oracle|beats seeding|keeping beats/i, t.slice(0, 60));
  assert.doesNotMatch(texts.join(" "), /Deribit/i);
});

test("a run that reports holds never shows a 0 holds stat in Controls", async () => {
  const m = await model();
  const run = data("last-run.json");
  const stats = m.devnetModel(run, m.LAST_RUN, data("run1.json")).controls.limits.filter(([t]) => /holds/i.test(t));
  assert.equal(stats.length, 1);
  assert.equal(stats[0][1].text, "55");
  assert.equal(stats[0][1].label, "Devnet");
  const bare = structuredClone(run);
  delete bare.controls.stale.holdsInFaultWindow;
  assert.deepEqual(m.devnetModel(bare, m.LAST_RUN, data("run1.json")).controls.limits.filter(([t]) => /holds/i.test(t)), []);
});

test("a settled market shows the outcome and last pool price, not fair and gap; the ranking line comes from the pools", async () => {
  const fx = await import("../../dashboard/tests/helpers.mjs");
  fx.installFakeDom();
  const { poolCards } = await import("../../dashboard/js/pmamm/evidence-cards.mjs");
  const { devnetModel } = await model();
  const settled = devnetModel(state("state.settled.example.json"), "x");
  const text = (m) => fx.textOf(poolCards(m)[0]) + fx.textOf(poolCards(m)[1]);
  const t = text(settled);
  assert.match(t, /OUTCOME\s*NO/);
  assert.match(t, /LAST POOL PRICE/);
  assert.doesNotMatch(t, /FAIR|GAP/);
  const run = devnetModel(data("last-run.json"), "x", data("run1.json"));
  assert.match(fx.textOf(poolCards(run)[0]), /^In this single devnet run the naive script ended ahead on money \(lost 18\.2 vs 22\.6 mUSDC\)\. .*The run tests the bad-data hold; the 300-run simulation measures creator loss\./);
  const live = devnetModel(state("state.example.json"), "x");
  assert.doesNotMatch(fx.textOf(poolCards(live)), /single devnet run/);
});
