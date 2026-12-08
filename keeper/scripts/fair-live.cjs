#!/usr/bin/env node
"use strict";
// Live check of fair.cjs. Read-only public GETs, no keys. Usage: node keeper/scripts/fair-live.cjs
// Fetches Coinbase and Kraken BTC spot, warms the EWMA on closed Coinbase 1-minute candles, and reads Deribit
// mark IV (nearest expiry, strike nearest spot; one get_book_summary_by_currency call; soft dependency).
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

async function warmEwma(nowMs) {
  const ewma = new EwmaVol(0.7, 3600, 0.05);
  const rows = await getJson("https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60");
  const closed = rows.filter((c) => (c[0] + 60) * 1000 <= nowMs).sort((a, b) => a[0] - b[0]);
  for (const c of closed) ewma.update(c[4], (c[0] + 60) * 1000);
  return { ewma, candles: closed.length };
}

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
function expiryMs(name) {
  const m = /^BTC-(\d{1,2})([A-Z]{3})(\d{2})-/.exec(name);
  return m ? Date.UTC(2000 + Number(m[3]), MONTHS[m[2]], Number(m[1]), 8) : NaN;
}

async function deribitIv(spot, nowMs) {
  const j = await getJson("https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option");
  const rows = j.result
    .map((r) => ({ name: r.instrument_name, iv: r.mark_iv, exp: expiryMs(r.instrument_name), strike: Number(r.instrument_name.split("-")[2]), atMs: r.creation_timestamp }))
    .filter((r) => r.exp > nowMs && r.iv > 0);
  const exp = Math.min(...rows.map((r) => r.exp));
  const atExp = rows.filter((r) => r.exp === exp);
  const best = atExp.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a));
  return { markIv: best.iv / 100, markIvAtMs: best.atMs, name: best.name };
}

(async () => {
  const spots = await Promise.all([coinbase(), kraken()]);
  const nowMs = Date.now(); // after the fetches: a reading is never newer than now
  const { ewma, candles } = await warmEwma(nowMs);
  const mid = (spots[0].price + spots[1].price) / 2;
  let iv = null;
  try { iv = await deribitIv(mid, nowMs); } catch (e) { console.log(`deribit unavailable (${e.message}); u stays at its EWMA value`); }

  console.log(`now ${new Date(nowMs).toISOString()}`);
  for (const s of spots) console.log(`${s.source.padEnd(8)} ${s.price.toFixed(2)}  age ${((nowMs - s.atMs) / 1000).toFixed(1)} s`);
  console.log(`ewma sigma ${ewma.sigma.toFixed(4)} from ${candles} closed 1-min candles`);
  if (iv) console.log(`deribit ${iv.name} mark_iv ${(iv.markIv * 100).toFixed(2)}%  age ${((nowMs - iv.markIvAtMs) / 1000).toFixed(1)} s`);

  let pass = true;
  const endMs = nowMs + 3_600_000;
  for (const k of [0.995, 1.0, 1.005]) {
    const strike = Math.round(mid * k);
    const base = { spots, strike, endMs, nowMs, ewma };
    const a = fairPrice(base);
    const b = fairPrice({ ...base, ...(iv && { markIv: iv.markIv, markIvAtMs: iv.markIvAtMs }) });
    const ok = a.F > 0 && a.F < 1 && a.u > 0 && b.u >= a.u && b.F === a.F;
    pass = pass && ok;
    console.log(`K ${strike} (x${k})  F ${a.F.toFixed(4)}  u ${a.u.toFixed(4)} [band ${a.uParts.band.toFixed(4)} age ${a.uParts.age.toFixed(4)}]  u_with_iv ${b.u.toFixed(4)} [iv +${b.uParts.iv.toFixed(4)}, ivUsed ${b.ivUsed}]  ${ok ? "PASS" : "FAIL"}`);
  }
  console.log(pass ? "live check PASS" : "live check FAIL");
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.log(`live check FAIL: ${e.message}`); process.exit(1); });
