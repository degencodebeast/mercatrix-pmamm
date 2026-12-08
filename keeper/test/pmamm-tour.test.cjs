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
  const el = () => ({ getBoundingClientRect: () => ({ top: 100, left: 40, width: 300, height: 120 }), scrollIntoView() {} });
  const keys = {};
  const doc = { activeElement: null, addEventListener: (k, f) => { keys[k] = f; }, removeEventListener: (k) => { delete keys[k]; } };
  const win = { innerWidth: 390, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  let closed = 0, mounted = 0;
  const deps = { query: (s) => (missing.includes(s) ? null : el()), selectTab: (id) => tabs.push(id), doc, win, storage, mount: () => { mounted++; }, unmount: () => { mounted--; }, onClose: () => { closed++; }, waitMs: 0, wait: async () => {} };
  return { T, helpers, deps, mem, tabs, keys, get closed() { return closed; }, get mounted() { return mounted; } };
}
const press = (r, key) => r.keys.keydown({ key, preventDefault() {}, stopPropagation() {} });

test("first visit shows the tour and remembers it at once; a second visit does not", async () => {
  const r = await rig();
  const t = r.T.maybeAutoTour(r.deps);
  await t.first;
  assert.equal(r.T.isTourOpen(), true);
  assert.equal(r.mem.get("mercatrix.pmamm.tour.v1"), "1");
  assert.equal(t.index, 0);
  t.close();
  assert.equal(r.T.isTourOpen(), false);
  assert.equal(r.T.maybeAutoTour(r.deps), null);
});

test("a stored dismissal keeps the tour away, but the link can still start it", async () => {
  const r = await rig({ stored: "1" });
  assert.equal(r.T.maybeAutoTour(r.deps), null);
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.equal(r.T.isTourOpen(), true);
  t.close();
});

test("five steps in order, tabs switch, Done ends the tour", async () => {
  const r = await rig();
  const t = r.T.openTour(r.deps);
  await t.first;
  assert.deepEqual(r.T.STEPS.map((s) => s.id), ["headline", "wallet", "fair", "launch", "evidence"]);
  for (let k = 1; k < 5; k++) { await t.go(t.index + 1, 1); assert.equal(t.index, k); }
  assert.equal(r.tabs.at(-1), "evidence");
  await t.go(t.index - 1, -1);
  assert.equal(t.index, 3);
  press(r, "ArrowRight"); await new Promise((x) => setImmediate(x));
  assert.equal(t.index, 4);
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
  const r = await rig({ missing: ["#step-wallet", "#fair-card", "#step-launch"] });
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

test("step text follows the copy rules", async () => {
  const { T } = await rig();
  const all = T.STEPS.map((s) => `${s.title} ${s.text}`).join(" ");
  assert.ok(!/—|–|:/.test(all), "no dashes or colons");
  assert.ok(!/\b(oracle|first|profit|guarantee)\b/i.test(all));
  for (const s of T.STEPS) assert.ok(s.text.length < 260);
});
