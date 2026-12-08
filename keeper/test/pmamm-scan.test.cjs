"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");
const { validateScan } = require("../src/scanner.cjs");
const { scanText } = require("../src/secretscan.cjs");

const DASH = path.resolve(__dirname, "..", "..", "dashboard");
const FIXTURE = path.join(DASH, "tests", "fixtures", "pmamm", "scan.json");
const body = () => JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
const NOW = () => Date.parse(body().scannedAt) + 4000;
const mod = () => import(pathToFileURL(path.join(DASH, "js", "pmamm", "scan.mjs")).href);
const fmt = () => import(pathToFileURL(path.join(DASH, "js", "pmamm", "format.mjs")).href);

test("the recorded scan fixture is a valid mercatrix.scan/1 body and holds no secret shape", () => {
  const text = fs.readFileSync(FIXTURE, "utf8");
  assert.deepStrictEqual(validateScan(JSON.parse(text)), []);
  assert.deepStrictEqual(scanText(text, "", ""), []);
});

test("header counts come from counts.flagged and counts.open", async () => {
  const { prepareScan } = await mod();
  const b = body();
  const m = prepareScan(b, { nowMs: NOW() });
  assert.strictEqual(m.header.flagged, b.counts.flagged);
  assert.strictEqual(m.header.open, b.counts.open);
  assert.strictEqual(m.header.ageS, 4);
});

test("tested rows first, tradable before not tradable inside each group, then by gap", async () => {
  const { prepareScan } = await mod();
  const { rows } = prepareScan(body(), { nowMs: NOW() });
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    const ka = [!a.tested, !a.tradable], kb = [!b.tested, !b.tradable];
    assert.ok(ka[0] < kb[0] || (ka[0] === kb[0] && (ka[1] < kb[1] || (ka[1] === kb[1] && Math.abs(a.gap.value) >= Math.abs(b.gap.value)))), `row ${i} out of order`);
  }
  assert.ok(rows.some((r) => r.tested) && rows.some((r) => !r.tradable));
});

test("seconds left and tradable are recomputed from endTs at render", async () => {
  const { prepareScan } = await mod();
  const b = body();
  const row = b.rows.find((r) => r.tradable);
  const later = prepareScan(b, { nowMs: row.endTs * 1000 - 100_000 }).rows.find((r) => r.pda === row.pda);
  assert.strictEqual(later.secondsLeft, 100);
  assert.strictEqual(later.tradable, false);
  assert.strictEqual(later.blockedReason, "Under 2 minutes left");
  const gone = prepareScan(b, { nowMs: row.endTs * 1000 + 1000 }).rows.find((r) => r.pda === row.pda);
  assert.strictEqual(gone, undefined);
});

test("stale feed blocks every row and names the stale source", async () => {
  const { prepareScan } = await mod();
  const b = body();
  b.feed.stale = true;
  b.feed.spot.find((s) => s.source === "kraken").ageS = 19;
  const m = prepareScan(b, { nowMs: NOW() });
  assert.ok(m.rows.every((r) => r.blockedReason === "Stale feed"));
  assert.match(m.header.staleNote, /Kraken last updated 19 s ago \(limit 10 s\)/);
});

test("sponsor empty pauses tradable rows; other collateral stays its own reason", async () => {
  const { prepareScan } = await mod();
  const m = prepareScan(body(), { nowMs: NOW(), sponsorEmpty: true });
  assert.ok(m.rows.some((r) => r.blockedReason === "Paused: sponsor empty"));
  assert.ok(m.rows.some((r) => r.blockedReason === "Other collateral"));
  assert.strictEqual(m.header.sponsorEmpty, true);
});

test("why-flagged and formatters follow the design copy", async () => {
  const { whyFlagged } = await mod();
  const f = await fmt();
  const row = { poolPrice: { value: 0.38 }, gap: { value: -0.082 }, u: { value: 0.021 } };
  assert.strictEqual(whyFlagged(row), "Pool 38.0% is 8.2 pts below our fair price. Band 2.1 + fee 2.0 = 4.1 pts.");
  assert.strictEqual(f.timeLeft(100), "1 min 40 s");
  assert.strictEqual(f.timeLeft(1860), "31 min");
});
