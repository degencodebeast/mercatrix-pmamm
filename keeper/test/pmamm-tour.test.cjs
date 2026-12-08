"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const dash = (...p) => pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", ...p)).href;

async function rig({ missing = [], stored = null } = {}) {
  const helpers = await import(dash("tests", "helpers.mjs"));
  helpers.installFakeDom();
  const T = await import(dash("js", "pmamm", "tour.mjs"));
  const mem = new Map(stored ? [[T.TOUR_KEY, stored]] : []);
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const tabs = [];
  const el = () => ({ getBoundingClientRect: () => ({ top: 100, left: 40, width: 300, height: 120 }), scrollIntoView() {}, querySelector: () => null });
  const keys = {};
  const doc = { activeElement: null, addEventListener: (k, f) => { keys[k] = f; }, removeEventListener: (k) => { delete keys[k]; } };
  const win = { innerWidth: 390, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  let closed = 0, mounted = 0;
  const deps = { query: (s) => (missing.includes(s) ? null : el()), selectTab: (id) => tabs.push(id), doc, win, storage, mount: () => { mounted++; }, unmount: () => { mounted--; }, onClose: () => { closed++; }, waitMs: 0, wait: async () => {} };
  return { T, helpers, deps, mem, tabs, keys, get closed() { return closed; }, get mounted() { return mounted; } };
}
const press = (r, key) => r.keys.keydown({ key, preventDefault() {}, stopPropagation() {} });

test("first visit offers the tour without opening it; opening remembers it", async () => {
  const r = await rig();
  assert.equal(r.T.offerTour(r.deps.storage), true);
  assert.equal(r.T.isTourOpen(), false);
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.equal(r.mem.get("mercatrix.pmamm.tour.v1"), "1");
  assert.equal(t.index, 0);
  t.close();
  assert.equal(r.T.offerTour(r.deps.storage), false);
});

test("a stored dismissal keeps the offer away, but the link can still start the tour", async () => {
  const r = await rig({ stored: "1" });
  assert.equal(r.T.offerTour(r.deps.storage), false);
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.equal(r.T.isTourOpen(), true);
  t.close();
});

test("six steps in order, tabs switch, Done ends the tour", async () => {
  const r = await rig();
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.deepEqual(r.T.STEPS.map((s) => s.id), ["headline", "wallet", "fair", "launch", "scan", "evidence"]);
  for (let k = 1; k < 6; k++) { await t.go(t.index + 1, 1); assert.equal(t.index, k); }
  assert.equal(r.tabs.at(-1), "evidence");
  assert.ok(r.tabs.includes("scan"));
  await t.go(t.index - 1, -1);
  assert.equal(t.index, 4);
  press(r, "ArrowRight"); await new Promise((x) => setImmediate(x));
  assert.equal(t.index, 5);
  press(r, "ArrowRight");
  assert.equal(r.T.isTourOpen(), false);
});

test("Escape closes the tour and removes the card", async () => {
  const r = await rig();
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.equal(r.mounted, 1);
  press(r, "Escape");
  assert.equal(r.T.isTourOpen(), false);
  assert.equal(r.mounted, 0);
  assert.equal(r.closed, 1);
  assert.equal(r.keys.keydown, undefined);
});

test("a step whose part is missing is skipped, forward and back", async () => {
  const r = await rig({ missing: ["#step-wallet", "#step-market", "#step-launch"] });
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.equal(t.index, 0);
  await t.go(1, 1);
  assert.equal(t.index, 4);
  await t.go(3, -1);
  assert.equal(t.index, 0);
  t.close();
});

test("the card never leaves a 390 px screen", async () => {
  const { T } = await rig();
  for (const rect of [{ top: 20, left: 0, width: 390, height: 100 }, { top: 700, left: 300, width: 80, height: 90 }, { top: 0, left: 0, width: 390, height: 900 }]) {
    const p = T.cardPlace(rect, 390, 800, 240);
    assert.ok(p.left >= 12 && p.left + p.width <= 378 && p.top >= 8 && p.top + 240 <= 800, JSON.stringify(p));
  }
});

test("the card moves below a band it must not cover", async () => {
  const { T } = await rig();
  const p = T.cardPlace({ top: 64, left: 34, width: 1212, height: 105 }, 1440, 900, 210, { top: 181, bottom: 244 });
  assert.ok(p.top >= 256, JSON.stringify(p));
});

test("copy: card 1 says what to do, the bad-data wait is said once, the Mispriced card targets its list", async () => {
  const { T } = await rig();
  assert.equal(T.STEPS[0].text, "Launch a BTC prediction market at a fair price and settle YES or NO from prices anyone can check. Start at step 1, pick a target price, then click Launch or Dry run. Solana devnet test money only.");
  assert.equal(T.STEPS.filter((s) => /waits while/i.test(s.text)).length, 1);
  const m = T.STEPS.find((s) => s.id === "scan");
  assert.deepEqual([m.tab, m.target], ["scan", ".px-rows"]);
  assert.equal(m.text, "Open Solana devnet markets priced far from our fair price, past the uncertainty band and the 2% fee. Trade YES or Trade NO buys the cheap side with test money. Not tested on SOL or ETH.");
});

test("step text follows the copy rules", async () => {
  const { T } = await rig();
  const all = T.STEPS.map((s) => `${s.title} ${s.text}`).join(" ");
  assert.ok(!/—|–|:/.test(all), "no dashes or colons");
  assert.ok(!/\b(first|profit|guarantee)\b/i.test(all));
  assert.ok(!/\boracle\b/i.test(all.replace(/it is not an oracle/i, "")), "oracle only in the negation");
  assert.ok(!/pauses on/i.test(all));
  for (const s of T.STEPS) assert.ok(s.text.length < 300);
});

test("a step with a ready check waits for live data and is skipped when it never comes", async () => {
  const r = await rig();
  const waiting = { getBoundingClientRect: () => ({ top: 100, left: 40, width: 300, height: 120 }), scrollIntoView() {}, querySelector: () => ({}) };
  const steps = r.T.STEPS.map((x) => (x.id === "fair" ? { ...x, target: "#fair-card", ready: (e) => !e.querySelector(".px-empty") } : x));
  const t = r.T.openTour({ ...r.deps, steps, query: (s) => (s === "#fair-card" ? waiting : r.deps.query(s)) });
  await t.first;
  await t.go(1, 1);
  assert.equal(t.index, 1);
  await t.go(t.index + 1, 1);
  assert.equal(t.index, 3, "the placeholder card is skipped");
  t.close();
});

test("after a launch the setup steps are gone: Next skips them at once, with no wait on the tab already shown", async () => {
  const r = await rig({ missing: ["#step-wallet", "#step-market", "#step-launch"] });
  let waits = 0;
  const t = r.T.openTour({ ...r.deps, waitMs: 1500, wait: async () => { waits++; } });
  await t.first;
  await t.go(1, 1);
  assert.equal(t.index, 4, "lands on Mispriced markets");
  assert.equal(waits, 0, "no 1.5 s wait per missing launch-tab step");
  t.close();
});

test("a second Next while the tour is still looking does not restart the search", async () => {
  const r = await rig();
  let release; const gate = new Promise((res) => { release = res; });
  let seen = 0;
  const query = (s) => (s === ".px-rows" ? (seen++ < 1 ? null : r.deps.query(s)) : r.deps.query(s));
  const t = r.T.openTour({ ...r.deps, query, waitMs: 1500, wait: () => gate });
  await t.first;
  await t.go(3, 1);
  assert.equal(t.index, 3);
  r.keys.keydown({ key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  const again = r.keys.keydown({ key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  release(); await again; await new Promise((res) => setTimeout(res, 0));
  assert.equal(t.index, 4, "the second press is ignored, not a restart that skips ahead or stalls");
  t.close();
});
