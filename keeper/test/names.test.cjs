"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseName } = require("../src/names.cjs");

// The 30 most common recorded "asset above strike" shapes (docs/probes/pmamm-scan-devnet-3.json), one real name each.
const SHAPES = [
  ["SOL > $59 at 04:45 UTC", "SOL", 59],
  ["SOL > $61.64 by 08:47?", "SOL", 61.64],
  ["AC SOL>72.25 @1796087363", "SOL", 72.25],
  ["Pulse 15m | SOL > $72.21 | 03:15 UTC", "SOL", 72.21],
  ["SOL > $72.95 @1796149395", "SOL", 72.95],
  ["SOL>89.8@1794074400", "SOL", 89.8],
  ["BTC>66300@1794700800", "BTC", 66300],
  ["SOL > 62.00 @ 2026-12-06T21:21:41Z", "SOL", 62],
  ["Becky lives if SOL >= $62.01", "SOL", 62.01],
  ["Sats lives if BTC >= $46769.54", "BTC", 46769.54],
  ["SOL above $62.2 at 21:00 UTC 4 Dec", "SOL", 62.2],
  ["SOL ≥ $59.5184 · Dec 07 20:20 UTC · 5m", "SOL", 59.5184],
  ["BTC above $48500 in 7m?", "BTC", 48500],
  ["ETH > 1400.00 @ 2026-12-05T11:37:13Z", "ETH", 1400],
  ["BTC ≥ $43389.34 · Dec 05 19:00 UTC · 15m", "BTC", 43389.34],
  ["SOL > $67.8 · 3 Dec 20:42 UTC", "SOL", 67.8],
  ["SOL above $66.70 at 2026-12-04 08:00 UTC", "SOL", 66.7],
  ["Will SOL be above $73.65 at 19:16 UTC?", "SOL", 73.65],
  ["BTC > $49100 at 12-05 19:00 UTC?", "BTC", 49100],
  ["SOL > 59.85 @ 17:44 UTC", "SOL", 59.85],
  ["ETH > $1315 at 12-06 19:00 UTC?", "ETH", 1315],
  ["SOL>=91.50 by 2026-11-14 08:00Z", "SOL", 91.5],
  ["SOL > $61.5 on Dec 7 13:00 UTC · 6h", "SOL", 61.5],
  ["ETH > $1,430 on Dec 8 01:00 UTC · 24h", "ETH", 1430],
  ["BTC > $48,700 on Dec 5 09:00 UTC · 12h", "BTC", 48700],
  ["SOL ≥ $59.5232 · Dec 07 22:00 UTC · 1h", "SOL", 59.5232],
  ["Will ETH be above $1456.98 at 2026-12-04 08:00 UTC?", "ETH", 1456.98],
  ["BTC>=44500 by 2026-12-05 10:42Z", "BTC", 44500],
  ["BTC above $100k at Dec 8 12:00 UTC", "BTC", 100000],
  ["ETH ≥ $1456.98 · Dec 07 20:35 UTC · 5m", "ETH", 1456.98],
];

test("parses the 30 most common recorded shapes", () => {
  assert.equal(SHAPES.length, 30);
  for (const [name, asset, strike] of SHAPES) assert.deepEqual(parseName(name), { asset, strike }, name);
});

test("refuses below-strike, up/down, other assets, other pairs and missing strikes", () => {
  for (const name of [
    "SOL<=74.50 by 2026-11-14 08:00Z",
    "Liq cover: SOL <= $59 at 04:45 UTC (5x long)",
    "SOL up or down? 5m round",
    "BTC up or down in 15 min?",
    "ODDSAY SOL/USD 15m 2026-12-06T22:15:00Z",
    "ABG:SOL:DN:58.1900:1796556562:D",
    "Flinch BTC 0.662% 5m",
    "SOL/USD above $62 at expiry",
    "IF NO · BTC/USD above $62 at expiry",
    "$JIMMY above $433K at 16:08 UTC?",
    "WBTC above $48500 at 04:45 UTC",
    "SOLANA above $62 at 04:45 UTC",
    "GOLD>=3670 12-02T19:01Z",
    "Mainnet TPS beats 1,600 over the next 30 min?",
    "SOL > $0 at 04:45 UTC",
    "SOL > $59.5.1 at 04:45 UTC",
    "SOL > $59 pada 22:22 WIB",
    "Alpha test",
    "",
    null,
  ]) assert.equal(parseName(name), null, String(name));
});

test("ratio names are refused: the asset is part of a pair", () => {
  for (const name of [
    "ETH/BTC > 0.05 at 5",
    "BTC/ETH > 3000 at 5",
    "ETH / BTC > 0.05 at 5",
    "SOL > 100 /ETH at 5",
    "USD/SOL > 5 at 5",
    "ETH-BTC > 0.05 at 5",
  ]) assert.equal(parseName(name), null, name);
});

test("compound names are refused: a second asset or any below operator anywhere", () => {
  for (const name of [
    "BTC < 40 | BTC > 50",
    "BTC > 50 | BTC < 40",
    "SOL > 100 and ETH > 3000",
    "SOL > 100 | SOL > 120",
    "BTC > 50 at 5 or BTC ≤ 40",
    "BTC > 50 or BTC <= 40",
    "BTC > 50 and below 40",
    "BTC > 50 | under 40",
    "BTC > 50 at 5 | BTC below 40",
  ]) assert.equal(parseName(name), null, name);
});

test("a European thousands strike (57.000) is refused, real decimals still parse", () => {
  assert.equal(parseName("BTC > 57.000 at 5"), null);
  assert.equal(parseName("BTC > $57.000 at 5"), null);
  assert.deepEqual(parseName("BTC > 57.00 at 5"), { asset: "BTC", strike: 57 });
  assert.deepEqual(parseName("BTC > 57.0001 at 5"), { asset: "BTC", strike: 57.0001 });
  assert.deepEqual(parseName("BTC > 57,000.500 at 5"), { asset: "BTC", strike: 57000.5 });
  assert.deepEqual(parseName("BTC > 57,000 at 5"), { asset: "BTC", strike: 57000 });
});

// The 30 most frequent recorded names that parsed before the strict rules (docs/probes/pmamm-scan-devnet-3.json).
// Their parse must not change. A name the strict rules refuse on purpose would be listed in REFUSED_ON_PURPOSE: none of the 30 is.
const TOP30 = [
  ["BTC above $46500 in 7m?", "BTC", 46500],
  ["BTC above $46000 in 7m?", "BTC", 46000],
  ["BTC above $48000 in 7m?", "BTC", 48000],
  ["Will SOL be above $62 in 1 hour?", "SOL", 62],
  ["Will SOL be above $73 in 1 hour?", "SOL", 73],
  ["BTC above $48500 in 7m?", "BTC", 48500],
  ["BTC above $47500 in 7m?", "BTC", 47500],
  ["BTC above $47000 in 7m?", "BTC", 47000],
  ["BTC above $1,000", "BTC", 1000],
  ["BTC above $100k at 2026-11-20 12:00 UTC? (CoinGecko)", "BTC", 100000],
  ["BTC above $95k by Dec 9?", "BTC", 95000],
  ["BTC ≥ $47375.06 · Dec 07 19:00 UTC · 1h", "BTC", 47375.06],
  ["BTC ≥ $47437.64 · Dec 07 21:41 UTC · 15m", "BTC", 47437.64],
  ["BTC ≥ $47507.84 · Dec 07 19:45 UTC · 15m", "BTC", 47507.84],
  ["BTC ≥ $47507.84 · Dec 07 20:00 UTC · 30m", "BTC", 47507.84],
  ["BTC ≥ $47507.84 · Dec 07 20:15 UTC · 45m", "BTC", 47507.84],
  ["BTC ≥ $47519.81 · Dec 07 19:40 UTC · 5m", "BTC", 47519.81],
  ["BTC ≥ $47544.75 · Dec 07 19:45 UTC · 5m", "BTC", 47544.75],
  ["BTC ≥ $47554.03 · Dec 07 20:25 UTC · 5m", "BTC", 47554.03],
  ["BTC ≥ $47554.95 · Dec 07 20:00 UTC · 1h", "BTC", 47554.95],
  ["BTC ≥ $47563.09 · Dec 07 20:52 UTC · 15m", "BTC", 47563.09],
  ["BTC ≥ $47593.80 · Dec 07 20:20 UTC · 5m", "BTC", 47593.8],
  ["BTC ≥ $47593.80 · Dec 07 20:30 UTC · 15m", "BTC", 47593.8],
  ["BTC ≥ $47593.80 · Dec 07 21:00 UTC · 45m", "BTC", 47593.8],
  ["BTC ≥ $47631.84 · Dec 07 20:30 UTC · 5m", "BTC", 47631.84],
  ["BTC ≥ $47639.66 · Dec 07 22:00 UTC · 1h", "BTC", 47639.66],
  ["BTC ≥ $47644.73 · Dec 07 20:35 UTC · 5m", "BTC", 47644.73],
  ["BTC ≥ $47674.42 · Dec 07 21:18 UTC · 15m", "BTC", 47674.42],
  ["BTC ≥ $47728.29 · Dec 07 20:15 UTC · 5m", "BTC", 47728.29],
  ["BTC ≥ $47728.29 · Dec 07 20:30 UTC · 30m", "BTC", 47728.29],
];
const REFUSED_ON_PURPOSE = new Set([]);

test("the 30 most common recorded names parse to the same asset and strike as before", () => {
  assert.equal(TOP30.length, 30);
  for (const [name, asset, strike] of TOP30) {
    if (REFUSED_ON_PURPOSE.has(name)) assert.equal(parseName(name), null, name);
    else assert.deepEqual(parseName(name), { asset, strike }, name);
  }
});

test("a below or negating word anywhere, even after the time, is refused", () => {
  for (const n of [
    "BTC above 50000 at 5 or lower", "BTC >= 50000 by Dec 5 or less", "BTC > 50000 at 5 and falls",
    "BTC > 50000 on Dec 5 (down)", "NOT BTC > 50000 at 19:00", "BTC > 50000 at 5 not above",
    "BTC > 50000 at 5 ≦ x", "BTC > 50000 at 5 ⩽ x", "BTC > 50000 at 5 ≯ x", "BTC won't be above 50000 at 5",
  ]) assert.equal(parseName(n), null, n);
  assert.deepEqual(parseName("AEGIS: BTC above $57,000 at Dec 8 21:00 UTC?"), { asset: "BTC", strike: 57000 });
});
