"use strict";
// Settlement decision. Pure: no I/O, no clock. Works in Node and in the browser.
//
// Rule (builder decision 8 Dec, like Kalshi's BRTI 60 s average): the outcome uses the mean of spot samples from
// Coinbase and Kraken taken in the 60 s before endTs. Each source's samples are averaged; the outcome uses the mean
// of the two averages. YES if that mean is at or above the strike.
// Checks, in order:
//   1. Enough samples: each source needs at least minSamples inside the window, else hold ("too few samples").
//   2. Cross-check anyone can repeat: each source's average must lie inside that source's 1-minute candle
//      [low, high] for the same window (fetched from a public URL after endTs). Else hold.
//   3. Agreement: the two averages must differ by at most agreeLimit (0.2%), else hold.
// A hold means: do not resolve. The caller retries once after 1 minute (candles can be revised); if it still holds,
// the page shows "Held: <reason>" and nobody resolves.

const DEFAULTS = Object.freeze({ windowMs: 60_000, minSamples: 8, agreeLimit: 0.002 });
const RULE =
  "YES if the mean of the Coinbase and Kraken 60-second spot averages before endTs is at or above the strike. " +
  "Each average must lie inside that exchange's 1-minute candle for the same minute. If the two averages differ " +
  "by more than 0.2%, retry once after 1 minute, then do not resolve.";

function settle({ strike, endMs, samples, candles }, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  if (!(strike > 0) || !Number.isFinite(endMs)) throw new TypeError("settle: strike > 0 and endMs are required");
  const sources = ["coinbase", "kraken"];
  const held = (reason, extra = {}) => ({ status: "held", outcome: null, heldReason: reason, rule: RULE, ...extra });

  const avgs = {};
  for (const src of sources) {
    const inWindow = (samples?.[src] ?? []).filter((s) => Number.isFinite(s.price) && s.price > 0 && s.atMs > endMs - o.windowMs && s.atMs <= endMs);
    if (inWindow.length < o.minSamples) return held(`Too few samples: ${src} has ${inWindow.length} in the last 60 s (need ${o.minSamples}).`);
    avgs[src] = inWindow.reduce((a, s) => a + s.price, 0) / inWindow.length;
  }
  for (const src of sources) {
    const c = candles?.[src];
    if (!c || !(c.low > 0) || !(c.high >= c.low)) return held(`No candle to check ${src} against.`, { averages: avgs });
    if (avgs[src] < c.low || avgs[src] > c.high) {
      return held(`${src} average ${avgs[src].toFixed(2)} is outside its candle [${c.low}, ${c.high}].`, { averages: avgs });
    }
  }
  const diff = Math.abs(avgs.coinbase / avgs.kraken - 1);
  if (diff > o.agreeLimit) {
    return held(`Sources disagree: coinbase ${avgs.coinbase.toFixed(2)} vs kraken ${avgs.kraken.toFixed(2)} (${(diff * 100).toFixed(2)}% > ${(o.agreeLimit * 100).toFixed(2)}%).`, { averages: avgs });
  }
  const mean = (avgs.coinbase + avgs.kraken) / 2;
  return { status: "resolved", outcome: mean >= strike ? "YES" : "NO", mean, averages: avgs, sourcesAgree: true, heldReason: null, rule: RULE };
}

module.exports = { settle, RULE, DEFAULTS };
