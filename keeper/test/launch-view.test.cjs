"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const dash = (...p) => pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", ...p)).href;
const NOW = Date.parse("2026-12-08T14:01:00Z");

async function view() {
  const helpers = await import(dash("tests", "helpers.mjs"));
  helpers.installFakeDom();
  const [launch, chart, fx] = await Promise.all([import(dash("js", "pmamm", "launch.mjs")), import(dash("js", "pmamm", "launchchart.mjs")), import(dash("js", "pmamm", "launchfixtures.mjs"))]);
  const find = (node, id) => { let hit = null; helpers.walk(node, (n) => { if (!hit && n.attrs && n.attrs.id === id) hit = n; }); return hit; };
  const texts = (node) => { const out = []; helpers.walk(node, (n) => { if (n.tag === "text") out.push(helpers.textOf(n)); }); return out; };
  return { ...launch, ...chart, ...fx, textOf: helpers.textOf, find, texts };
}
const actions = new Proxy({}, { get: () => () => {} });
const CARD = { at: new Date(NOW - 20_000).toISOString(), by: "card", side: "YES", direction: "usdcToYes", usdcIn: 5, priceBefore: 0.452, priceAfter: 0.786, signature: "7".repeat(88) };

test("the trade log lists a card trade as the second burner's line, next to the launch", async () => {
  const v = await view();
  const s = v.fixtureSnapshot("launched", NOW);
  s.run = { ...s.run, trades: [CARD] };
  const log = v.find(v.renderLaunch({ ...s, trade: { side: "YES", trade: null } }, actions), "trade-log");
  const text = v.textOf(log);
  assert.match(text, /Your second burner \(Trade card\)/);
  assert.match(text, /5\.00 mUSDC · 45\.2% → 78\.6%/);
  assert.match(text, /Showing 2 of 2 lines/);
});

test("the pool line follows every chain read, not only the keeper's own trades", async () => {
  const v = await view();
  const s = v.fixtureSnapshot("launched", NOW);
  const r = { ...s.run, trades: [], poolPrice: 0.786, samples: [{ t: NOW - 40_000, f: 0.44, p: 0.42 }, { t: NOW - 20_000, f: 0.44, p: 0.786 }] };
  const pts = v.poolSeries(r, NOW);
  assert.ok(pts.some(([t, p]) => t === NOW - 20_000 && p === 0.786), JSON.stringify(pts));
  assert.deepEqual(pts.map((x) => x[0]), [...pts.map((x) => x[0])].sort((a, b) => a - b));
});

test("the chart hides the now label while it would sit on the open label", async () => {
  const v = await view();
  const s = v.fixtureSnapshot("launched", NOW);
  const r = { ...s.run, startMs: NOW - 10_000, samples: [] };
  assert.ok(!v.texts(v.chartCard(r, NOW)).some((t) => / now$/.test(t)));
  assert.ok(v.texts(v.chartCard({ ...r, startMs: NOW - 180_000 }, NOW)).some((t) => / now$/.test(t)));
});

test("the final creator result says Up for a gain and keeps the loss wording for a loss", async () => {
  const v = await view();
  const s = v.fixtureSnapshot("settled", NOW);
  const card = (res) => v.textOf(v.find(v.renderLaunch({ ...s, run: { ...s.run, creatorResult: res }, trade: { side: "YES", trade: null } }, actions), "pool-card"));
  assert.match(card(4.949999), /Up 4\.95 mUSDC on your 4 mUSDC deposit\./);
  assert.doesNotMatch(card(4.949999), /4\.95 of your/);
  assert.match(card(-0.31), /0\.31 of your 4 mUSDC deposit\./);
});
