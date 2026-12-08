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
