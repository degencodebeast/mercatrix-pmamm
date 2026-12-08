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

test("tested rows first, fair under 0.1% last, tradable before not tradable inside each group, then by gap", async () => {
  const { prepareScan } = await mod();
  const { rows } = prepareScan(body(), { nowMs: NOW() });
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    const ka = [!a.tested, a.fair.value < 0.001, !a.tradable], kb = [!b.tested, b.fair.value < 0.001, !b.tradable];
    const same = (n) => ka.slice(0, n).every((v, j) => v === kb[j]);
    assert.ok(ka[0] < kb[0] || (same(1) && (ka[1] < kb[1] || (same(2) && (ka[2] < kb[2] || (same(3) && Math.abs(a.gap.value) >= Math.abs(b.gap.value)))))), `row ${i} out of order`);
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
  assert.ok(m.rows.some((r) => r.blockedReason === "Paused, test-token airdrop empty"));
  assert.ok(m.rows.some((r) => r.blockedReason === "Pays in another token, not devnet mUSDC"));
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

const fixtureMod = () => import(pathToFileURL(path.join(DASH, "js", "pmamm", "fixture.mjs")).href);
const LOC = { hostname: "localhost", origin: "http://localhost:8101" };

test("?scan and ?state: only same-origin /tests/ or /__v/ paths, only on a local host", async () => {
  const { fixturePath } = await fixtureMod();
  assert.strictEqual(fixturePath("/tests/fixtures/pmamm/scan.json", LOC), "/tests/fixtures/pmamm/scan.json");
  assert.strictEqual(fixturePath("/__v/scan-list.json", LOC), "/__v/scan-list.json");
  assert.strictEqual(fixturePath("http://localhost:8101/tests/x.json", LOC), "/tests/x.json");
  for (const bad of ["https://evil.test/tests/x.json", "//evil.test/tests/x.json", "/api/rpc", "/tests/../api/rpc", "/tests/%2e%2e/api/rpc", "http://localhost:9/tests/x.json", "javascript:alert(1)", "", null]) {
    assert.strictEqual(fixturePath(bad, LOC), null, String(bad));
  }
  assert.strictEqual(fixturePath("/tests/x.json", { hostname: "mercatrix.vercel.app", origin: "https://mercatrix.vercel.app" }), null);
  assert.strictEqual(fixturePath("/tests/x.json", { hostname: "127.0.0.1", origin: "http://127.0.0.1:1" }), "/tests/x.json");
  assert.strictEqual(fixturePath("/tests/x.json", { hostname: "a.localhost", origin: "http://a.localhost" }), "/tests/x.json");
  assert.strictEqual(fixturePath("/tests/x.json", { hostname: "evillocalhost", origin: "http://evillocalhost" }), null);
});

test("unparsed note says what the other markets are", async () => {
  const { unparsedNote } = await fmt();
  assert.strictEqual(unparsedNote(1), "other open market is not a BTC, SOL or ETH above-strike market");
  assert.strictEqual(unparsedNote(15), "other open markets are not BTC, SOL or ETH above-strike markets");
});

test("last trade age: minutes to 120, hours to 48 h, then days", async () => {
  const { idleAgo } = await fmt();
  assert.strictEqual(idleAgo(0), "0 min");
  assert.strictEqual(idleAgo(120), "120 min");
  assert.strictEqual(idleAgo(121), "2 h");
  assert.strictEqual(idleAgo(2880), "48 h");
  assert.strictEqual(idleAgo(2881), "2 d");
  assert.strictEqual(idleAgo(7596), "5 d");
});

test("a market whose fair is under 0.1% sorts after every other row, even a tested one", async () => {
  const { orderRows } = await mod();
  const row = (id, tested, fair, gap) => ({ id, tested, tradable: true, fair: { value: fair }, gap: { value: gap } });
  const out = orderRows([row("tested-far", true, 0.0005, 0.9), row("plain", false, 0.4, 0.05), row("tested", true, 0.5, 0.1)]);
  assert.deepEqual(out.map((r) => r.id), ["tested", "plain", "tested-far"]);
});

test("fairBand shows plus or minus inside 0 to 100%, the clamped range when the band crosses an edge", async () => {
  const { fairBand } = await fmt();
  assert.deepStrictEqual(fairBand(0.5, 0.013), { fair: "50.0%", band: "± 1.3", clamped: false });
  assert.strictEqual(fairBand(0.5, 0.013, " pts").band, "± 1.3 pts");
  const lo = fairBand(0.008, 0.013);
  assert.strictEqual(lo.fair, "0.8%");
  assert.strictEqual(lo.band, "(0.0 to 2.1%)");
  assert.strictEqual(lo.clamped, true);
  assert.strictEqual(fairBand(0.99, 0.03).band, "(96.0 to 100.0%)");
});
