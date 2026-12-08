"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { windowCandle } = require("../src/node/feed.cjs");

const M = (h, m) => Date.UTC(2026, 11, 8, h, m);
const rows = [{ startMs: M(11, 59), low: 99, high: 101, close: 100 }, { startMs: M(12, 0), low: 98, high: 100, close: 99 }];

test("an endTs inside a minute is checked against the two candles that cover the last 60 s", () => {
  const endMs = M(12, 0) + 30_000;
  const c = windowCandle({ url: "u", rows }, endMs - 60_000, endMs, M(12, 1) + 5_000);
  assert.deepEqual(c, { low: 98, high: 101, url: "u", minutes: 2 });
  assert.equal(windowCandle({ url: "u", rows }, endMs - 60_000, endMs, M(12, 0) + 45_000), null, "the 12:00 candle is still forming");
});

test("a whole-minute endTs uses the one candle that ends there", () => {
  const c = windowCandle({ url: "u", rows }, M(12, 0) - 60_000, M(12, 0), M(12, 1) + 5_000);
  assert.deepEqual(c, { low: 99, high: 101, url: "u", minutes: 1 });
});

test("liveFeed.candles with an endTs at :30 asks both exchanges and returns the two-minute window", async () => {
  const { liveFeed } = require("../src/node/feed.cjs");
  const endMs = M(12, 0) + 30_000;
  const realFetch = global.fetch;
  const realNow = Date.now;
  Date.now = () => M(12, 1) + 5_000;
  global.fetch = async (url) => {
    const u = String(url);
    const json = u.includes("coinbase")
      ? [[M(12, 0) / 1000, 98, 100, 99, 99, 1], [M(11, 59) / 1000, 99, 101, 100, 100, 1]]
      : { error: [], result: { XXBTZUSD: [[M(11, 59) / 1000, "1", "101", "99", "100"], [M(12, 0) / 1000, "1", "100", "98", "99"]], last: 1 } };
    return { ok: true, json: async () => json };
  };
  try {
    const c = await liveFeed({ asset: "BTC" }).candles({ startMs: endMs - 60_000, endMs });
    assert.equal(c.coinbase?.minutes, 2);
    assert.equal(c.kraken?.minutes, 2);
  } finally { global.fetch = realFetch; Date.now = realNow; }
});
