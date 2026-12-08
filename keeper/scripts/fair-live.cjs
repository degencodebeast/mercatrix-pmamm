#!/usr/bin/env node
"use strict";
// Live check of fair.cjs. Read-only public GETs, no keys. Usage: node keeper/scripts/fair-live.cjs
// Prints F and u for strikes spot x 0.995, 1.0, 1.005, 60 minutes out. Exit 1 unless F in (0,1), u > 0 and
// u with IV >= u without.
const { EwmaVol, fairPrice } = require("../src/fair.cjs");

const getJson = async (url) => {
  const r = await fetch(url, { headers: { "user-agent": "mercatrix-keeper" } });
  if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  return r.json();
};

async function coinbase() {
  const j = await getJson("https://api.exchange.coinbase.com/products/BTC-USD/ticker");
  return { source: "coinbase", price: Number(j.price), atMs: Date.parse(j.time) };
}

async function kraken() {
  const j = await getJson("https://api.kraken.com/0/public/Ticker?pair=XBTUSD");
  const row = Object.values(j.result)[0];
  return { source: "kraken", price: Number(row.c[0]), atMs: Date.now() }; // Kraken gives no ticker time
}

function warmEwma(rows, nowMs) {
  const ewma = new EwmaVol(0.7, 3600, 0.05);
  const closed = rows.filter((c) => (c[0] + 60) * 1000 <= nowMs).sort((a, b) => a[0] - b[0]);
  for (const c of closed) ewma.update(c[4], (c[0] + 60) * 1000);
  return { ewma, candles: closed.length };
}

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
function expiryMs(name) {
  const m = /^BTC-(\d{1,2})([A-Z]{3})(\d{2})-/.exec(name);
  return m ? Date.UTC(2000 + Number(m[3]), MONTHS[m[2]], Number(m[1]), 8) : NaN;
}

const MIN_EXPIRY_LEFT_MS = 7_200_000; // the nearest expiry with at least 2 hours left

// Deribit book rows -> the mark IV at the nearest expiry with at least 2 hours left, at the strike nearest spot.
function pickIv(result, spot, nowMs) {
  const rows = result
    .map((r) => ({ name: r.instrument_name, iv: r.mark_iv, exp: expiryMs(r.instrument_name), strike: Number(r.instrument_name.split("-")[2]), atMs: r.creation_timestamp }))
    .filter((r) => r.exp >= nowMs + MIN_EXPIRY_LEFT_MS && r.iv > 0);
  if (rows.length === 0) throw new Error("deribit: no expiry with at least 2 hours left");
  const exp = Math.min(...rows.map((r) => r.exp));
  const atExp = rows.filter((r) => r.exp === exp);
  const best = atExp.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a));
  return { markIv: best.iv / 100, markIvAtMs: best.atMs, name: best.name };
}

async function deribitIv(spot) {
  const j = await getJson("https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option");
  return pickIv(j.result, spot, Date.now());
}

async function run() {
  const spots = await Promise.all([coinbase(), kraken()]);
  const candleRows = await getJson("https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60");
  const mid = (spots[0].price + spots[1].price) / 2;
  const lines = [];
  let iv = null;
  try { iv = await deribitIv(mid); } catch (e) { lines.push(`deribit unavailable (${e.message}); u stays at its EWMA value`); }
  const nowMs = Date.now();
  const { ewma, candles } = warmEwma(candleRows, nowMs);

  lines.push(`now ${new Date(nowMs).toISOString()}`);
  for (const s of spots) lines.push(`${s.source.padEnd(8)} ${s.price.toFixed(2)}  age ${((nowMs - s.atMs) / 1000).toFixed(1)} s`);
  lines.push(`ewma sigma ${ewma.sigma.toFixed(4)} from ${candles} closed 1-min candles`);
  if (iv) lines.push(`deribit ${iv.name} mark_iv ${(iv.markIv * 100).toFixed(2)}%  age ${((nowMs - iv.markIvAtMs) / 1000).toFixed(1)} s`);

  let pass = true;
  const rows = [];
  const endMs = nowMs + 3_600_000;
  for (const k of [0.995, 1.0, 1.005]) {
    const strike = Math.round(mid * k);
    const base = { spots, strike, endMs, nowMs, sigma: ewma.sigma };
    const a = fairPrice(base);
    const b = fairPrice({ ...base, ...(iv && { markIv: iv.markIv, markIvAtMs: iv.markIvAtMs }) });
    const ok = a.F > 0 && a.F < 1 && a.u > 0 && b.u >= a.u && b.F === a.F;
    pass = pass && ok;
    rows.push({ strike, without: a, withIv: b, ok });
    lines.push(`K ${strike} (x${k})  F ${a.F.toFixed(4)}  u ${a.u.toFixed(4)} [band ${a.uParts.band.toFixed(4)} age ${a.uParts.age.toFixed(4)}]  u_with_iv ${b.u.toFixed(4)} [iv +${b.uParts.iv.toFixed(4)}, ivUsed ${b.ivUsed}]  ${ok ? "PASS" : "FAIL"}`);
  }
  lines.push(pass ? "live check PASS" : "live check FAIL");
  return { pass, iv, rows, lines };
}

if (require.main === module) {
  run()
    .then(({ pass, lines }) => { for (const l of lines) console.log(l); process.exit(pass ? 0 : 1); })
    .catch((e) => { console.log(`live check FAIL: ${e.message}`); process.exit(1); });
}

module.exports = { run, pickIv };
