"use strict";
// Live public price feed for run.cjs: spot from Coinbase and Kraken, Deribit IV, 1-minute candles. Read-only GETs,
// no keys. Every reading carries the source time; a source time up to 5 s ahead of this clock (skew) counts as now,
// further ahead is dropped, so run.cjs never sees a reading from after its decision time.
const { pickIv } = require("../../scripts/fair-live.cjs");

const SKEW_MS = 5000;
const TIMEOUT_MS = 4000;
const KRAKEN_PAIR = { BTC: "XBTUSD", ETH: "ETHUSD", SOL: "SOLUSD" };

const getJson = async (url) => {
  const r = await fetch(url, { headers: { "user-agent": "mercatrix-keeper" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  return r.json();
};
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

function atOrBeforeNow(atMs, nowMs = Date.now()) {
  if (!Number.isFinite(atMs)) return null;
  if (atMs <= nowMs) return atMs;
  return atMs - nowMs < SKEW_MS ? nowMs : null;
}

async function coinbaseSpot(asset) {
  const j = await getJson(`https://api.exchange.coinbase.com/products/${asset}-USD/ticker`);
  const atMs = atOrBeforeNow(Date.parse(j.time));
  if (atMs === null) throw new Error("coinbase: ticker time is in the future");
  return { source: "coinbase", price: Number(j.price), atMs };
}

async function krakenSpot(asset) {
  const j = await getJson(`https://api.kraken.com/0/public/Ticker?pair=${KRAKEN_PAIR[asset]}`);
  const row = Object.values(j.result)[0];
  return { source: "kraken", price: Number(row.c[0]), atMs: Date.now() }; // Kraken gives no ticker time
}

// Closed 1-minute Coinbase candles [{low, high, close, startMs}], oldest first.
async function coinbaseCandles(asset, startMs, endMs) {
  const url = `https://api.exchange.coinbase.com/products/${asset}-USD/candles?granularity=60&start=${iso(startMs)}&end=${iso(endMs)}`;
  const rows = await getJson(url);
  return { url, rows: rows.map((c) => ({ startMs: c[0] * 1000, low: c[1], high: c[2], close: c[4] })).sort((a, b) => a.startMs - b.startMs) };
}

async function krakenCandles(asset, startMs) {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${KRAKEN_PAIR[asset]}&interval=1&since=${Math.floor(startMs / 1000) - 60}`;
  const j = await getJson(url);
  const rows = Object.entries(j.result).find(([k]) => k !== "last")[1];
  return { url, rows: rows.map((c) => ({ startMs: c[0] * 1000, low: Number(c[3]), high: Number(c[2]), close: Number(c[4]) })) };
}

// The candles that cover the settlement window (startMs, endMs]: every minute must be present and closed.
function windowCandle({ url, rows }, startMs, endMs, nowMs) {
  const first = Math.floor((startMs + 1) / 60_000) * 60_000;
  const last = Math.floor((endMs - 1) / 60_000) * 60_000;
  const need = [];
  for (let t = first; t <= last; t += 60_000) need.push(t);
  if (last + 60_000 > nowMs) return null;
  const got = need.map((t) => rows.find((r) => r.startMs === t));
  if (got.some((r) => !r)) return null;
  return { low: Math.min(...got.map((r) => r.low)), high: Math.max(...got.map((r) => r.high)), url, minutes: got.length };
}

function liveFeed({ asset = "BTC" } = {}) {
  if (!KRAKEN_PAIR[asset]) throw new Error(`feed: unknown asset ${asset}`);
  return {
    async spots() {
      const got = await Promise.allSettled([coinbaseSpot(asset), krakenSpot(asset)]);
      return got.filter((g) => g.status === "fulfilled" && g.value.price > 0).map((g) => g.value);
    },
    async history(asOfMs) {
      const { rows } = await coinbaseCandles(asset, asOfMs - 290 * 60_000, asOfMs);
      return rows.filter((c) => c.startMs + 60_000 <= asOfMs).map((c) => ({ price: c.close, atMs: c.startMs + 60_000 }));
    },
    async iv(spot) {
      const j = await getJson(`https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${asset}&kind=option`);
      const nowMs = Date.now();
      const iv = pickIv(j.result, spot, nowMs);
      const atMs = atOrBeforeNow(iv.markIvAtMs, nowMs);
      return atMs === null ? null : { markIv: iv.markIv, markIvAtMs: atMs };
    },
    async candles({ startMs, endMs }) {
      const nowMs = Date.now();
      const [cb, kr] = await Promise.allSettled([coinbaseCandles(asset, startMs - 60_000, endMs + 60_000), krakenCandles(asset, startMs)]);
      return {
        coinbase: cb.status === "fulfilled" ? windowCandle(cb.value, startMs, endMs, nowMs) : null,
        kraken: kr.status === "fulfilled" ? windowCandle(kr.value, startMs, endMs, nowMs) : null,
      };
    },
  };
}

module.exports = { SKEW_MS, atOrBeforeNow, windowCandle, liveFeed };
