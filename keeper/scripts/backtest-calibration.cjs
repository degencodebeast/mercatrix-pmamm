#!/usr/bin/env node
"use strict";
// Calibration backtest of the launch price. Set-up fixed in docs/probes/BACKTEST_CALIBRATION.md before the run.
// Usage: node scripts/backtest-calibration.cjs fetch   (public read-only GETs, caches to runs/backtest/)
//        node scripts/backtest-calibration.cjs run <out.json> [horizonMinutes=60]
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "runs", "backtest");
const DAYS = 30, YEAR = 365 * 86400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const N = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
function erf(x) { // Abramowitz-Stegun 7.1.26, error < 1.5e-7
  const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}

async function getJson(url) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { headers: { "user-agent": "backtest-script" } });
    if (r.status === 429) { await sleep(1000 * (i + 1)); continue; }
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${new URL(url).host}`);
    return r.json();
  }
  throw new Error("rate limited");
}

async function fetchAll() {
  fs.mkdirSync(DIR, { recursive: true });
  const end = Math.floor(Date.now() / 60000) * 60 - 60, start = end - DAYS * 86400 - 2 * 3600;
  const candles = new Map();
  for (let t = start; t < end; t += 300 * 60) {
    const s = new Date(t * 1000).toISOString(), e = new Date(Math.min(t + 299 * 60, end) * 1000).toISOString();
    const rows = await getJson(`https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${s}&end=${e}`);
    for (const [ts, , , , close] of rows) candles.set(ts, close); // [time, low, high, open, close, volume]
    await sleep(150);
  }
  const dv = await getJson(`https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=BTC&start_timestamp=${start * 1000}&end_timestamp=${end * 1000}&resolution=3600`);
  const dvol = (dv.result?.data ?? []).map(([ms, , , , c]) => [Math.floor(ms / 1000), c]);
  const c = [...candles.entries()].sort((a, b) => a[0] - b[0]);
  fs.writeFileSync(path.join(DIR, "candles.json"), JSON.stringify({ start, end, source: "coinbase BTC-USD 1m close", rows: c }));
  fs.writeFileSync(path.join(DIR, "dvol.json"), JSON.stringify({ source: "deribit BTC DVOL hourly close", rows: dvol }));
  console.log(`fetched ${c.length} candles (${((c.length / (DAYS * 1440)) * 100).toFixed(1)}% of minutes), ${dvol.length} DVOL hours`);
}

// Pure: candles [[ts, close]] (ts = minute start, close at ts + 60) and DVOL rows [[ts, close]] in time order.
// For each start hour h, inputs use only data known at h; the outcome uses the close at h + 3600.
function events(c, dv, horizonMin = 60) {
  const HS = horizonMin * 60; // horizon in seconds; events start on multiples of HS and do not overlap
  const close = new Map(c);
  const dvolAt = (ts) => { let best = null; for (const [t, v] of dv) { if (t <= ts) best = v; else break; } return best; };
  let rate = 0.25 / YEAR, last = null; const sigmaAt = new Map();
  const hl = 900;
  for (const [ts, px] of c) {
    if (last && ts > last[0]) { const dt = ts - last[0], r = Math.log(px / last[1]), d = 0.5 ** (dt / hl); rate = d * rate + (1 - d) * (r * r / dt); }
    last = [ts, px]; sigmaAt.set(ts, Math.max(0.2, Math.sqrt(rate * YEAR)));
  }
  const Z = [-2, -1, -0.5, 0.5, 1, 2];
  const prob = (S, K, sg) => { const s = sg * Math.sqrt(HS / YEAR); return N(Math.log(S / K) / s - s / 2); };
  const out = [];
  const first = c[0][0] + 3600;
  for (let h = Math.ceil(first / HS) * HS; h + HS <= c[c.length - 1][0]; h += HS) {
    const S0 = close.get(h - 60), S1 = close.get(h + HS - 60), sE = sigmaAt.get(h - 60), iv = dvolAt(h - 60);
    if (!S0 || !S1 || !sE || !iv) { out.push({ h, skipped: true }); continue; }
    const sI = iv / 100, vE = (0.2 * sE) ** 2, vI = (0.1 * sI) ** 2, sB = (sE / vE + sI / vI) / (1 / vE + 1 / vI);
    const s1h = sB * Math.sqrt(HS / YEAR);
    const strikes = Z.map((z) => S0 * Math.exp(z * s1h));
    const preds = strikes.map((K) => ({ K, fifty: 0.5, flat: prob(S0, K, 0.5), ewma: prob(S0, K, sE), blend: prob(S0, K, sB) }));
    out.push({ h, skipped: false, inputs: { S0, sE, iv }, preds, outcomes: strikes.map((K) => (S1 >= K ? 1 : 0)) });
  }
  return out;
}

function run(out, horizonMin = 60) {
  const c = JSON.parse(fs.readFileSync(path.join(DIR, "candles.json"), "utf8")).rows;
  const dv = JSON.parse(fs.readFileSync(path.join(DIR, "dvol.json"), "utf8")).rows;
  const clip = (p) => Math.min(0.999, Math.max(0.001, p));
  const models = ["fifty", "flat", "ewma", "blend"], per = { brier: {}, logloss: {} }, rel = Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 }));
  for (const m of models) { per.brier[m] = []; per.logloss[m] = []; }
  const ev = events(c, dv, horizonMin);
  let n = 0, skipped = 0;
  for (const e of ev) {
    if (e.skipped) { skipped++; continue; }
    const acc = {}; for (const m of models) acc[m] = { b: 0, l: 0 };
    e.preds.forEach((p, k) => {
      const y = e.outcomes[k];
      for (const m of models) { const q = clip(p[m]); acc[m].b += (q - y) ** 2; acc[m].l += -(y * Math.log(q) + (1 - y) * Math.log(1 - q)); }
      const bin = Math.min(9, Math.floor(p.blend * 10)); rel[bin].n++; rel[bin].p += p.blend; rel[bin].y += y;
    });
    for (const m of models) { per.brier[m].push(acc[m].b / e.preds.length); per.logloss[m].push(acc[m].l / e.preds.length); }
    n++;
  }
  const events_ = n;
  const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
  const se = (v) => { const m = mean(v); return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1) / v.length); };
  const summary = {};
  for (const metric of ["brier", "logloss"]) {
    summary[metric] = {};
    for (const m of models) {
      const d = per[metric][m].map((x, i) => x - per[metric].blend[i]);
      summary[metric][m] = { mean: +mean(per[metric][m]).toFixed(4), se: +se(per[metric][m]).toFixed(4), minusBlend: m === "blend" ? null : { mean: +mean(d).toFixed(4), se: +se(d).toFixed(4) } };
    }
  }
  const reliability = rel.map((r, i) => ({ bin: `${i / 10}-${(i + 1) / 10}`, n: r.n, meanPredicted: r.n ? +(r.p / r.n).toFixed(3) : null, observed: r.n ? +(r.y / r.n).toFixed(3) : null }));
  const firstEv = ev.find((e) => !e.skipped), lastEv = [...ev].reverse().find((e) => !e.skipped);
  const res = { horizonMinutes: horizonMin, events: events_, skipped, firstHour: new Date(firstEv.h * 1000).toISOString(), lastHour: new Date(lastEv.h * 1000).toISOString(), summary, reliability };
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  console.log(JSON.stringify({ events: events_, skipped, brier: summary.brier, logloss: summary.logloss }, null, 1));
  console.log(reliability.map((r) => `${r.bin} n=${r.n} pred=${r.meanPredicted} obs=${r.observed}`).join("\n"));
}

module.exports = { events };

const cmd = require.main === module ? process.argv[2] : null;
if (cmd === null) { /* required as a module */ }
else if (cmd === "fetch") fetchAll().catch((e) => { console.error(e.message); process.exit(1); });
else if (cmd === "run") run(process.argv[3] || path.join(DIR, "results.json"), Number(process.argv[4] || 60));
else { console.error("usage: fetch | run <out.json>"); process.exit(2); }
