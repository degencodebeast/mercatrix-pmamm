"use strict";
// Future-change test for the calibration backtest: change every candle and DVOL value at or after time H; every
// event that starts at or before H must keep the same inputs and predictions. Outcomes may change only for events
// whose hour ends after H.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { events } = require("../scripts/backtest-calibration.cjs");

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; }; }
function synth(seed, hours) {
  const r = rng(seed), c = [], dv = [];
  let px = 50000; const t0 = 1_796_000_400; // a whole hour
  for (let i = 0; i < hours * 60; i++) { px *= Math.exp(0.0008 * (r() - 0.5)); c.push([t0 + i * 60, px]); }
  for (let h = 0; h < hours; h++) dv.push([t0 + h * 3600, 40 + 20 * r()]);
  return { c, dv };
}
// Candles closing after H and DVOL rows stamped H or later change. A DVOL row stamped H - 3600 is known by H.
function perturbFrom(data, H, seed) {
  const r = rng(seed);
  return { c: data.c.map(([t, p]) => [t, t + 60 > H ? p * (1 + 0.05 * (r() - 0.5)) : p]), dv: data.dv.map(([t, v]) => [t, t >= H ? v * 1.5 : v]) };
}
function check(data, H) {
  const a = events(data.c, data.dv), b = events(...Object.values(perturbFrom(data, H, 99)));
  assert.equal(a.length, b.length);
  let compared = 0, changedAfter = 0;
  a.forEach((e, i) => {
    const f = b[i];
    if (e.h <= H) {
      assert.deepEqual(f.skipped, e.skipped);
      if (!e.skipped) { assert.deepEqual(f.inputs, e.inputs, `inputs at ${e.h}`); assert.deepEqual(f.preds, e.preds, `preds at ${e.h}`); compared++; }
      if (!e.skipped && e.h + 3600 <= H) assert.deepEqual(f.outcomes, e.outcomes, `outcome at ${e.h}`);
    } else if (!e.skipped && JSON.stringify(e.preds) !== JSON.stringify(f.preds)) changedAfter++;
  });
  return { compared, changedAfter };
}

test("synthetic data: predictions up to H do not see data after H", () => {
  const data = synth(7, 72);
  for (const k of [5, 20, 40, 60]) {
    const H = data.c[0][0] + k * 3600;
    const r = check(data, H);
    assert.ok(r.compared >= k - 2, "events before H were compared");
    assert.ok(r.changedAfter > 0, "the perturbation must change later predictions (positive control)");
  }
});

test("real cached data (if present): predictions up to H do not see data after H", (t) => {
  const dir = path.join(__dirname, "..", "runs", "backtest");
  if (!fs.existsSync(path.join(dir, "candles.json"))) return t.skip("no cached candles");
  const data = { c: JSON.parse(fs.readFileSync(path.join(dir, "candles.json"), "utf8")).rows, dv: JSON.parse(fs.readFileSync(path.join(dir, "dvol.json"), "utf8")).rows };
  for (const frac of [0.25, 0.6]) {
    const H = Math.floor(data.c[Math.floor(data.c.length * frac)][0] / 3600) * 3600;
    const r = check(data, H);
    assert.ok(r.compared > 100 && r.changedAfter > 0);
  }
});
