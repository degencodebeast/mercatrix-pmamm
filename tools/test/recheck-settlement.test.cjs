"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { recheck, ASSETS } = require("../recheck-settlement.cjs");

const END_MS = Date.parse("2025-12-08T14:07:00Z");
const START_MS = END_MS - 60_000;
const START_S = 1765202760;
const END_S = 1765202820;
const NOW_MS = END_MS + 5_000;
const END_ISO = new Date(END_MS).toISOString();
const START_ISO = new Date(START_MS).toISOString();

const FIXTURES = path.join(__dirname, "fixtures");
const readFixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

const CB_URL =
  `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60` +
  `&start=${START_ISO}&end=${END_ISO}`;
const KR_URL = `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=${START_S}`;

function fakeFetch(urlToBody) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const body = urlToBody[url];
    if (body === undefined) throw new Error(`fakeFetch: unexpected url ${url}`);
    return { ok: true, json: async () => JSON.parse(body) };
  };
  fn.calls = calls;
  return fn;
}

const goodFetch = () =>
  fakeFetch({
    [CB_URL]: readFixture("coinbase-two.json"),
    [KR_URL]: readFixture("kraken-ok.json"),
  });

test("YES when the mean is above the strike, and YES when exactly equal", async () => {
  const fetch = goodFetch();
  const above = await recheck({ asset: "BTC", strike: 97469, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.equal(above.status, "resolved");
  assert.equal(above.outcome, "YES");
  assert.equal(above.mean, 97470);
  assert.equal(above.method, "candle-close");
  assert.equal(above.endIso, END_ISO);
  assert.equal(above.heldReason, null);

  const equal = await recheck({ asset: "BTC", strike: 97470, endMs: END_MS, nowMs: NOW_MS }, {
    fetch: goodFetch(),
  });
  assert.equal(equal.outcome, "YES");
  assert.equal(equal.mean, 97470);
});

test("sources carry close, candle start and url, and the User-Agent header is sent", async () => {
  const fetch = goodFetch();
  const r = await recheck({ asset: "BTC", strike: 97470, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.deepEqual(
    r.sources.map((s) => s.source),
    ["coinbase", "kraken"]
  );
  assert.deepEqual(
    r.sources.map((s) => s.close),
    [97460, 97480]
  );
  for (const s of r.sources) {
    assert.equal(s.candleStartIso, START_ISO);
  }
  assert.equal(r.sources[0].url, CB_URL);
  assert.equal(r.sources[1].url, KR_URL);
  assert.equal(fetch.calls.length, 2);
  for (const c of fetch.calls) {
    assert.equal(c.opts?.headers?.["User-Agent"], "mercatrix-recheck");
  }
});

test("NO when the mean is below the strike", async () => {
  const r = await recheck({ asset: "BTC", strike: 97470.5, endMs: END_MS, nowMs: NOW_MS }, {
    fetch: goodFetch(),
  });
  assert.equal(r.status, "resolved");
  assert.equal(r.outcome, "NO");
  assert.equal(r.mean, 97470);
});

test("held when sources disagree just above 0.2%", async () => {
  const fetch = fakeFetch({
    [CB_URL]: readFixture("coinbase-high.json"),
    [KR_URL]: readFixture("kraken-low.json"),
  });
  const r = await recheck({ asset: "BTC", strike: 100000, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.equal(r.status, "held");
  assert.equal(r.outcome, null);
  assert.equal(r.mean, null);
  assert.equal(
    r.heldReason,
    "Sources disagree: coinbase 100250.00 vs kraken 100000.00 (0.25% > 0.20%)"
  );
  assert.ok(Math.abs(r.diffPct - 0.25) < 1e-9);
});

test("resolved just below the disagreement limit", async () => {
  const fetch = fakeFetch({
    [CB_URL]: readFixture("coinbase-narrow.json"),
    [KR_URL]: readFixture("kraken-low.json"),
  });
  const r = await recheck({ asset: "BTC", strike: 100099, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.equal(r.status, "resolved");
  assert.equal(r.outcome, "YES");
  assert.equal(r.mean, 100099.5);
  assert.ok(Math.abs(r.diffPct - 0.199) < 1e-6);
});

test("held when coinbase has no candle for that minute", async () => {
  const fetch = fakeFetch({
    [CB_URL]: readFixture("coinbase-missing.json"),
    [KR_URL]: readFixture("kraken-ok.json"),
  });
  const r = await recheck({ asset: "BTC", strike: 97470, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.equal(r.status, "held");
  assert.equal(r.outcome, null);
  assert.equal(r.heldReason, `No coinbase candle for the minute ending ${END_ISO}`);
  assert.equal(r.sources[0].close, null);
  assert.equal(r.sources[1].close, 97480);
});

test("held when kraken has no candle for that minute", async () => {
  const fetch = fakeFetch({
    [CB_URL]: readFixture("coinbase-two.json"),
    [KR_URL]: readFixture("kraken-missing.json"),
  });
  const r = await recheck({ asset: "BTC", strike: 97470, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.equal(r.status, "held");
  assert.equal(r.heldReason, `No kraken candle for the minute ending ${END_ISO}`);
  assert.equal(r.sources[1].close, null);
});

test("a forming row is not used when nowMs < endMs", async () => {
  const fetch = goodFetch();
  const r = await recheck({ asset: "BTC", strike: 97470, endMs: END_MS, nowMs: END_MS - 1_000 }, { fetch });
  assert.equal(r.status, "held");
  assert.equal(r.outcome, null);
  assert.equal(r.sources[0].close, null);
  assert.equal(r.sources[1].close, null);
});

test("an end time not on a whole minute is rejected", async () => {
  const fetch = goodFetch();
  await assert.rejects(
    recheck({ asset: "BTC", strike: 97470, endMs: END_MS + 30_000, nowMs: NOW_MS }, { fetch }),
    /whole minute/
  );
});

test("the parser picks the candle starting at end - 60 s, not the one starting at end", async () => {
  const fetch = fakeFetch({
    [CB_URL]: readFixture("coinbase-two.json"),
    [KR_URL]: readFixture("kraken-two.json"),
  });
  const r = await recheck({ asset: "BTC", strike: 97470, endMs: END_MS, nowMs: NOW_MS }, { fetch });
  assert.equal(r.status, "resolved");
  assert.deepEqual(
    r.sources.map((s) => s.close),
    [97460, 97480]
  );
  assert.equal(r.mean, 97470);
  assert.equal(r.outcome, "YES");
});

test("asset and strike are validated", async () => {
  const fetch = goodFetch();
  await assert.rejects(
    recheck({ asset: "DOGE", strike: 1, endMs: END_MS, nowMs: NOW_MS }, { fetch }),
    /asset/
  );
  await assert.rejects(
    recheck({ asset: "BTC", strike: 0, endMs: END_MS, nowMs: NOW_MS }, { fetch }),
    /strike/
  );
});

test("asset to pair mapping is pinned", () => {
  assert.deepEqual(ASSETS, {
    BTC: { coinbase: "BTC-USD", kraken: "XBTUSD" },
    SOL: { coinbase: "SOL-USD", kraken: "SOLUSD" },
    ETH: { coinbase: "ETH-USD", kraken: "ETHUSD" },
  });
});
