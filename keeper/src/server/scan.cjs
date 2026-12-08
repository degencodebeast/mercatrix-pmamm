"use strict";
const { FALLBACK_URL, loadCfg, upstream } = require("./_lib/upstream.cjs");
const { PROGRAM_ID, DATA_SIZE, decodeMarket } = require("../marketcodec.cjs");
const { sigmaFromCandles, scanRows } = require("../scanner.cjs");

const CACHE_MS = 60_000;
const GPA_TIMEOUT_MS = 10_000;
const FEED_TIMEOUT_MS = 5_000;
const RETRY_STATUS = (s) => s === 0 || s === 401 || s === 403 || s === 429 || s >= 500;
const PAIRS = { BTC: ["BTC-USD", "XBTUSD"], SOL: ["SOL-USD", "SOLUSD"], ETH: ["ETH-USD", "ETHUSD"] };

const ERR = {
  method: [405, "method not allowed"],
  rpc: [502, "rpc unavailable"],
  feed: [502, "price feed unavailable"],
  scan: [502, "scan unavailable"],
};

function send(res, status, body, extra = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(body);
}
const fail = (res, kind) => send(res, ERR[kind][0], JSON.stringify({ error: ERR[kind][1] }), kind === "method" ? { allow: "GET" } : {});
class ScanError extends Error { constructor(kind) { super(kind); this.kind = kind; } }

async function http(fetchFn, url, init, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { ...init, signal: ac.signal, redirect: "error" });
    return { status: r.status, text: await r.text() };
  } catch { return { status: 0, text: "" }; }
  finally { clearTimeout(timer); }
}

// All Market accounts, decoded. Tries the keyed upstream first, then public devnet on an HTTP error, a timeout or a
// JSON-RPC error in the reply. Returns null when both fail.
async function readMarkets(fetchFn, up, timeoutMs) {
  const body = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "getProgramAccounts",
    params: [PROGRAM_ID, { encoding: "base64", commitment: "confirmed", filters: [{ dataSize: DATA_SIZE }] }],
  });
  const targets = [...(up ? [up] : []), { url: FALLBACK_URL, headers: { "content-type": "application/json" } }];
  for (const t of targets) {
    const r = await http(fetchFn, t.url, { method: "POST", headers: t.headers, body }, timeoutMs);
    if (r.status !== 200) continue;
    let j;
    try { j = JSON.parse(r.text); } catch { continue; }
    if (!j || j.error || !Array.isArray(j.result)) continue;
    const markets = [];
    for (const a of j.result) {
      try { markets.push({ pda: a.pubkey, ...decodeMarket(Buffer.from(a.account.data[0], "base64")) }); } catch { /* not a Market we can read */ }
    }
    return markets;
  }
  return null;
}

async function getJson(fetchFn, url, timeoutMs) {
  const r = await http(fetchFn, url, { method: "GET", headers: { accept: "application/json", "user-agent": "mercatrix-scan" } }, timeoutMs);
  if (r.status !== 200) throw new Error("feed http");
  return JSON.parse(r.text);
}

// One asset: Coinbase and Kraken spots plus the EWMA sigma from Coinbase 1-minute candles. Throws if any part fails.
async function readAsset(fetchFn, asset, nowMs, timeoutMs) {
  const [cb, kr] = PAIRS[asset];
  const [ticker, candles, kraken] = await Promise.all([
    getJson(fetchFn, `https://api.exchange.coinbase.com/products/${cb}/ticker`, timeoutMs),
    getJson(fetchFn, `https://api.exchange.coinbase.com/products/${cb}/candles?granularity=60`, timeoutMs),
    getJson(fetchFn, `https://api.kraken.com/0/public/Ticker?pair=${kr}`, timeoutMs),
  ]);
  const k = Object.values(kraken.result)[0];
  const spots = [
    { source: "coinbase", price: Number(ticker.price), atMs: Date.parse(ticker.time) },
    { source: "kraken", price: Number(k.c[0]), atMs: nowMs }, // Kraken gives no ticker time: the fetch time
  ];
  if (!spots.every((s) => s.price > 0 && Number.isFinite(s.atMs))) throw new Error("feed values");
  return { spots, sigma: sigmaFromCandles(asset, candles, nowMs) };
}

async function readFeed(fetchFn, nowMs, timeoutMs) {
  const assets = {};
  await Promise.all(Object.keys(PAIRS).map(async (a) => {
    try { assets[a] = await readAsset(fetchFn, a, nowMs, timeoutMs); } catch { /* this asset stays unpriced */ }
  }));
  return { assets };
}

function createScanHandler(opts = {}) {
  const up = upstream(loadCfg(opts.env || process.env));
  const fetchFn = opts.fetch || globalThis.fetch;
  const now = opts.now || Date.now;
  const gpaTimeout = opts.gpaTimeoutMs || GPA_TIMEOUT_MS;
  const feedTimeout = opts.feedTimeoutMs || FEED_TIMEOUT_MS;
  let cached = null; // { atMs, promise }

  async function scan(nowMs) {
    const [markets, feed] = await Promise.all([readMarkets(fetchFn, up, gpaTimeout), readFeed(fetchFn, nowMs, feedTimeout)]);
    if (!markets) throw new ScanError("rpc");
    if (Object.keys(feed.assets).length === 0) throw new ScanError("feed");
    return JSON.stringify(scanRows({ markets, feed, nowMs }));
  }

  return async function handler(req, res) {
    try {
      if (req.method !== "GET") return fail(res, "method");
      const t = now();
      const hit = cached !== null && t - cached.atMs < CACHE_MS;
      let entry = cached;
      if (!hit) {
        const fresh = { atMs: t, promise: scan(t) };
        fresh.promise.catch(() => { if (cached === fresh) cached = null; });
        cached = entry = fresh;
      }
      const body = await entry.promise;
      send(res, 200, body, { "cache-control": `s-maxage=${Math.ceil((CACHE_MS - (t - entry.atMs)) / 1000)}`, "x-scan-cache": hit ? "hit" : "miss" });
    } catch (e) { fail(res, e instanceof ScanError ? e.kind : "scan"); }
  };
}

module.exports = { createScanHandler };
