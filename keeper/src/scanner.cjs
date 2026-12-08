"use strict";
// The scanner core: decoded markets + a price feed in, `mercatrix.scan/1` out. Pure: no I/O, no clock (callers pass
// `nowMs`). Uses the shared core: fair (price, u), curve (pool price, size), policy (stale and disagreement checks).

const { EwmaVol, fairPrice } = require("./fair.cjs");
const { FEE_BPS, price, sizeTo } = require("./curve.cjs");
const { DEFAULTS, checkPrices } = require("./policy.cjs");
const { parseName } = require("./names.cjs");

const SCHEMA = "mercatrix.scan/1";
const FEE = FEE_BPS / 10_000;
const USDC = 1_000_000;
const MAX_SIZE_RAW = 10 * USDC;
const MIN_TRADE_LEFT_S = 120;
const TESTED_LEFT_S = [30 * 60, 120 * 60];
const VOL_PRIOR = { BTC: 0.5, SOL: 0.75, ETH: 0.65 };
const VOL_HALF_LIFE_S = 3600;
const VOL_FLOOR = 0.05;
const NO_GROUP = "11111111111111111111111111111111";

const metric = (value, label) => ({ value, label });
const pct = (p) => `${(p * 100).toFixed(1)}%`;
const pts = (p) => `${(Math.abs(p) * 100).toFixed(1)} pts`;
const short = (key) => (key.length > 9 ? `${key.slice(0, 4)}...${key.slice(-4)}` : key);

// Annualized sigma from Coinbase candle rows [time, low, high, open, close, volume]. A candle counts only once it
// has closed (time + 60 s <= now), so candles at or after `nowMs` change nothing (point-in-time).
function sigmaFromCandles(asset, candles, nowMs) {
  const ewma = new EwmaVol(VOL_PRIOR[asset], VOL_HALF_LIFE_S, VOL_FLOOR);
  const closed = candles
    .filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[4]) && (c[0] + 60) * 1000 <= nowMs)
    .sort((a, b) => a[0] - b[0]);
  for (const c of closed) ewma.update(c[4], (c[0] + 60) * 1000);
  return ewma.sigma;
}

const isOpen = (m, nowS) => !m.resolved && m.winningSide === 0 && m.endTs > nowS;

// markets: decoded accounts with `pda` (marketCodec fields). feed.assets: { BTC: { spots: [{source, price, atMs} x2], sigma } }.
function scanRows({ markets, feed, nowMs }) {
  const nowS = Math.floor(nowMs / 1000);
  const checks = {};
  const spotOut = [];
  let sourcesAgree = true;
  let stale = false;
  for (const [asset, f] of Object.entries(feed.assets)) {
    checks[asset] = checkPrices(f.spots, nowMs);
    stale = stale || checks[asset].cause === "stale";
    const [a, b] = f.spots;
    sourcesAgree = sourcesAgree && Math.abs(a.price / b.price - 1) <= DEFAULTS.agreeLimit;
    for (const s of f.spots) spotOut.push({ asset, source: s.source, price: s.price, ageS: Math.max(0, Math.round((nowMs - s.atMs) / 1000)) });
  }

  const counts = { markets: markets.length, open: 0, parsed: 0, unparsed: 0, flagged: 0 };
  const rows = [];
  for (const m of markets) {
    if (!isOpen(m, nowS)) continue;
    counts.open++;
    const named = m.group === NO_GROUP ? parseName(m.name) : null;
    const f = named && feed.assets[named.asset];
    if (!f) continue;
    const row = priceMarket(m, named, f, checks[named.asset], nowMs, nowS);
    if (!row) continue;
    counts.parsed++;
    if (row.flagged) rows.push(row.row);
  }
  counts.unparsed = counts.open - counts.parsed;
  rows.sort((a, b) => Math.abs(b.gap.value) - b.u.value - (Math.abs(a.gap.value) - a.u.value));
  counts.flagged = rows.length;
  return { schema: SCHEMA, scannedAt: new Date(nowMs).toISOString(), feed: { spot: spotOut, sourcesAgree, stale }, counts, rows };
}

// Returns {flagged, row} or null when the pool or the price cannot be computed.
function priceMarket(m, { asset, strike }, f, check, nowMs, nowS) {
  try {
    const pool = { reserveYes: m.reserveYes, reserveNo: m.reserveNo, lZero: m.lZero, endTs: m.endTs, lastAccrualTs: m.lastAccrualTs, resolved: m.resolved, winningSide: m.winningSide };
    const poolPrice = price(pool);
    const { F, u } = fairPrice({ spots: f.spots, strike, endMs: m.endTs * 1000, nowMs, sigma: f.sigma });
    const gap = poolPrice - F;
    if (!(Math.abs(gap) > u + FEE)) return { flagged: false };
    const sized = sizeTo(pool, (poolPrice + F) / 2, MAX_SIZE_RAW, nowS);
    const secondsLeft = m.endTs - nowS;
    const blocked = secondsLeft < MIN_TRADE_LEFT_S ? `Under ${MIN_TRADE_LEFT_S} s left.` : check.ok ? null : check.reason;
    const side = gap > 0 ? "NO" : "YES";
    const suggested = sized.amountIn / USDC;
    return {
      flagged: true,
      row: {
        pda: m.pda,
        marketId: m.marketId,
        name: m.name,
        asset,
        strike,
        endTs: m.endTs,
        secondsLeft,
        creator: short(m.authority),
        poolPrice: metric(poolPrice, "Devnet"),
        fair: metric(F, "Live"),
        u: metric(u, "Live"),
        gap: metric(gap, "Live"),
        side,
        suggestedUsdc: metric(suggested, "Devnet"),
        priceAfter: metric(sized.priceAfter, "Devnet"),
        reason: `Pool says ${pct(poolPrice)} YES, fair is ${pct(F)} (${pts(gap)} ${gap > 0 ? "too high" : "too low"}, more than the ${pts(u)} band plus the ${pts(FEE)} fee). Buy ${side} for ${suggested.toFixed(2)} mUSDC to move the pool to ${pct(sized.priceAfter)}.`,
        idleMin: Math.max(0, Math.floor((nowS - m.lastAccrualTs) / 60)),
        tested: asset === "BTC" && secondsLeft >= TESTED_LEFT_S[0] && secondsLeft <= TESTED_LEFT_S[1],
        tradable: blocked === null,
        blockedReason: blocked,
      },
    };
  } catch {
    return null;
  }
}

const ROW_METRICS = { poolPrice: "Devnet", fair: "Live", u: "Live", gap: "Live", suggestedUsdc: "Devnet", priceAfter: "Devnet" };
const ROW_PLAIN = { pda: "string", marketId: "string", name: "string", asset: "string", strike: "number", endTs: "number", secondsLeft: "number", creator: "string", side: "string", reason: "string", idleMin: "number", tested: "boolean", tradable: "boolean" };

// Returns a list of problems; empty means the body matches section 14 of the architecture plan.
function validateScan(body) {
  const bad = [];
  const is = (v, t) => typeof v === t && (t !== "number" || Number.isFinite(v));
  const exact = (obj, keys, where) => {
    if (!obj || typeof obj !== "object") return bad.push(`${where}: not an object`);
    const have = Object.keys(obj).sort().join();
    if (have !== [...keys].sort().join()) bad.push(`${where}: fields ${have}`);
  };
  exact(body, ["schema", "scannedAt", "feed", "counts", "rows"], "body");
  if (body.schema !== SCHEMA) bad.push("schema");
  if (!is(body.scannedAt, "string") || Number.isNaN(Date.parse(body.scannedAt))) bad.push("scannedAt");
  exact(body.feed, ["spot", "sourcesAgree", "stale"], "feed");
  exact(body.counts, ["markets", "open", "parsed", "unparsed", "flagged"], "counts");
  if (!Array.isArray(body.feed?.spot) || !body.feed.spot.every((s) => is(s.source, "string") && is(s.price, "number") && is(s.ageS, "number"))) bad.push("feed.spot");
  if (!is(body.feed?.sourcesAgree, "boolean") || !is(body.feed?.stale, "boolean")) bad.push("feed flags");
  for (const k of ["markets", "open", "parsed", "unparsed", "flagged"]) if (!Number.isInteger(body.counts?.[k]) || body.counts[k] < 0) bad.push(`counts.${k}`);
  if (!Array.isArray(body.rows)) return [...bad, "rows"];
  if (body.counts.flagged !== body.rows.length) bad.push("counts.flagged != rows.length");
  body.rows.forEach((r, i) => {
    const where = `rows[${i}]`;
    exact(r, [...Object.keys(ROW_PLAIN), ...Object.keys(ROW_METRICS), "blockedReason"], where);
    for (const [k, t] of Object.entries(ROW_PLAIN)) if (!is(r[k], t)) bad.push(`${where}.${k}`);
    for (const [k, label] of Object.entries(ROW_METRICS)) if (!(r[k] && is(r[k].value, "number") && r[k].label === label)) bad.push(`${where}.${k}`);
    if (!["BTC", "SOL", "ETH"].includes(r.asset)) bad.push(`${where}.asset`);
    if (r.side !== "YES" && r.side !== "NO") bad.push(`${where}.side`);
    if (!(r.blockedReason === null || is(r.blockedReason, "string"))) bad.push(`${where}.blockedReason`);
    if (r.tradable !== (r.blockedReason === null)) bad.push(`${where}.tradable`);
    if (!(Math.abs(r.gap?.value) > r.u?.value + FEE)) bad.push(`${where} not flagged by |gap| > u + fee`);
    if (r.suggestedUsdc?.value > 10) bad.push(`${where}.suggestedUsdc over cap`);
  });
  return bad;
}

module.exports = { SCHEMA, sigmaFromCandles, scanRows, validateScan };
