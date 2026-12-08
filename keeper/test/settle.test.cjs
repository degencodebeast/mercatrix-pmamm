"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { settle } = require("../src/settle.cjs");

const END = 1_796_727_600_000;
// 12 samples, one every 5 s in the 60 s before END, around `level`.
const series = (level, n = 12, jitter = 0) => Array.from({ length: n }, (_, i) => ({ price: level + (i % 2 ? jitter : -jitter), atMs: END - 55_000 + i * 5_000 }));
const candle = (lo, hi) => ({ low: lo, high: hi });
const ok = { coinbase: candle(47600, 47800), kraken: candle(47600, 47800) };

test("agree and YES: mean at or above the strike", () => {
  const r = settle({ strike: 47700, endMs: END, samples: { coinbase: series(47710, 12, 5), kraken: series(47706) }, candles: ok });
  assert.equal(r.status, "resolved");
  assert.equal(r.outcome, "YES");
  assert.equal(r.mean, 47708);
});

test("agree and NO", () => {
  const r = settle({ strike: 47780, endMs: END, samples: { coinbase: series(47702), kraken: series(47700) }, candles: ok });
  assert.equal(r.outcome, "NO");
});

test("exactly at the strike is YES (at or above)", () => {
  assert.equal(settle({ strike: 47700, endMs: END, samples: { coinbase: series(47700), kraken: series(47700) }, candles: ok }).outcome, "YES");
});

test("samples outside the 60 s window are ignored", () => {
  const old = Array.from({ length: 12 }, (_, i) => ({ price: 99999, atMs: END - 120_000 + i * 1000 }));
  const late = [{ price: 99999, atMs: END + 1000 }];
  const r = settle({ strike: 47700, endMs: END, samples: { coinbase: [...old, ...series(47710), ...late], kraken: series(47710) }, candles: ok });
  assert.equal(r.averages.coinbase, 47710);
});

test("too few samples: held", () => {
  const r = settle({ strike: 47700, endMs: END, samples: { coinbase: series(47710, 5), kraken: series(47710) }, candles: ok });
  assert.equal(r.status, "held");
  assert.equal(r.outcome, null);
  assert.match(r.heldReason, /^Too few samples: coinbase has 5/);
});

test("average outside its own candle: held", () => {
  const r = settle({ strike: 47700, endMs: END, samples: { coinbase: series(47710), kraken: series(47710) }, candles: { coinbase: candle(47600, 47650), kraken: candle(47600, 47800) } });
  assert.equal(r.status, "held");
  assert.match(r.heldReason, /^coinbase average 47710\.00 is outside its candle/);
});

test("sources disagree by more than 0.2%: held with both values", () => {
  const r = settle({ strike: 47700, endMs: END, samples: { coinbase: series(47800), kraken: series(47650) }, candles: ok });
  assert.equal(r.status, "held");
  assert.match(r.heldReason, /^Sources disagree: coinbase 47800\.00 vs kraken 47650\.00 \(0\.31% > 0\.20%\)\.$/);
});

test("missing candle: held, not resolved", () => {
  const r = settle({ strike: 47700, endMs: END, samples: { coinbase: series(47710), kraken: series(47710) }, candles: { coinbase: candle(47600, 47800) } });
  assert.equal(r.status, "held");
  assert.match(r.heldReason, /^No candle to check kraken/);
});
