"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkPrices, newStaleTracker, stepStaleTracker, staleSummary } = require("../src/policy.cjs");

const NOW = 1_796_700_000_000;
const spot = (source, price, ageMs) => ({ source, price, atMs: NOW - ageMs });

test("fresh and agreeing: ok, mid is the mean", () => {
  const c = checkPrices([spot("coinbase", 47600, 1000), spot("kraken", 47610, 2000)], NOW);
  assert.equal(c.ok, true);
  assert.equal(c.mid, 47605);
});

test("one stale source: hold with the source and its age", () => {
  const c = checkPrices([spot("coinbase", 47600, 1000), spot("kraken", 47600, 14_000)], NOW);
  assert.equal(c.ok, false);
  assert.equal(c.kind, "Hold");
  assert.equal(c.cause, "stale");
  assert.equal(c.reason, "Stale price: kraken is 14 s old.");
});

test("both stale: hold names both", () => {
  const c = checkPrices([spot("coinbase", 47600, 11_000), spot("kraken", 47600, 30_000)], NOW);
  assert.equal(c.cause, "stale");
  assert.equal(c.reason, "Stale price: coinbase is 11 s old; kraken is 30 s old.");
});

test("exactly 10 s old is still fresh", () => {
  assert.equal(checkPrices([spot("coinbase", 47600, 10_000), spot("kraken", 47600, 0)], NOW).ok, true);
});

test("a frozen feed is caught by age even when the prices agree", () => {
  const c = checkPrices([spot("coinbase", 47600, 0), spot("kraken", 47600, 45_000)], NOW);
  assert.equal(c.cause, "stale");
});

test("fresh but disagreeing: hold with the disagreement reason", () => {
  const c = checkPrices([spot("coinbase", 47850, 0), spot("kraken", 47600, 0)], NOW);
  assert.equal(c.cause, "disagree");
  assert.match(c.reason, /^Sources disagree: coinbase 47850 vs kraken 47600 \(0\.53% > 0\.20%\)\.$/);
});

test("stale is a hold, not a breaker: one stale step does not trip", () => {
  let t = newStaleTracker();
  t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, 0), spot("kraken", 47600, 12_000)], NOW), NOW);
  assert.equal(t.tripped, false);
  assert.deepEqual(staleSummary(t).staleSources, ["kraken"]);
  t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, 0), spot("kraken", 47600, 0)], NOW + 5000), NOW + 5000);
  assert.equal(t.tripped, false);
  assert.deepEqual(staleSummary(t).staleSources, []); // cleared by fresh data
});

test("repeat escalation: 3 stale holds within 10 minutes trip the breaker", () => {
  let t = newStaleTracker();
  for (const [i, at] of [0, 120_000, 240_000].entries()) {
    t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, -at), spot("kraken", 47600, 12_000 - at)], NOW + at), NOW + at);
    // fresh step in between, so this is three separate stale episodes
    t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, -at - 5000), spot("kraken", 47600, -at - 5000)], NOW + at + 5000), NOW + at + 5000);
    assert.equal(t.tripped, i === 2);
  }
  assert.match(t.tripReason, /^Breaker: 3 stale-price holds within 10 minutes\.$/);
});

test("holds older than the window do not count", () => {
  let t = newStaleTracker();
  for (const at of [0, 400_000, 800_000]) {
    t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, -at), spot("kraken", 47600, 12_000 - at)], NOW + at), NOW + at);
    t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, -at - 5000), spot("kraken", 47600, -at - 5000)], NOW + at + 5000), NOW + at + 5000);
  }
  assert.equal(t.tripped, false);
  assert.equal(staleSummary(t).holdsInWindow, 2);
});

test("repeat escalation: one source stale for more than 60 s trips the breaker", () => {
  let t = newStaleTracker();
  // kraken frozen at NOW - 12 s; checked at NOW, then 20 s and 50 s later (its age reaches 62 s)
  const frozenAt = NOW - 12_000;
  t = stepStaleTracker(t, checkPrices([spot("coinbase", 47600, 0), { source: "kraken", price: 47600, atMs: frozenAt }], NOW), NOW);
  t = stepStaleTracker(t, checkPrices([{ source: "coinbase", price: 47600, atMs: NOW + 20_000 }, { source: "kraken", price: 47600, atMs: frozenAt }], NOW + 20_000), NOW + 20_000, { escalateHolds: 99 });
  assert.equal(t.tripped, false);
  t = stepStaleTracker(t, checkPrices([{ source: "coinbase", price: 47600, atMs: NOW + 50_000 }, { source: "kraken", price: 47600, atMs: frozenAt }], NOW + 50_000), NOW + 50_000, { escalateHolds: 99 });
  assert.equal(t.tripped, true);
  assert.match(t.tripReason, /^Breaker: kraken stale for 62 s \(> 60 s\)\.$/);
});

test("bad input is rejected", () => {
  assert.throws(() => checkPrices([spot("coinbase", 47600, 0)], NOW), TypeError);
  assert.throws(() => checkPrices([spot("coinbase", 0, 0), spot("kraken", 47600, 0)], NOW), TypeError);
});

test("future change: tracker state up to step t ignores readings after t", () => {
  const seq = (alt) => Array.from({ length: 30 }, (_, i) => {
    const now = NOW + i * 5000, staleK = (i % 7 === 3) || (alt && i > 15);
    return { now, spots: [spot("coinbase", 47600 + i, -i * 5000), { source: "kraken", price: alt && i > 15 ? 48500 : 47601 + i, atMs: staleK ? now - 15_000 : now }] };
  });
  const runSeq = (alt) => { let t = newStaleTracker(); const out = []; for (const s of seq(alt)) { const c = checkPrices(s.spots, s.now); t = stepStaleTracker(t, c, s.now); out.push({ c, t }); } return out; };
  const a = runSeq(false), b = runSeq(true);
  assert.deepEqual(b.slice(0, 16), a.slice(0, 16));
  assert.notDeepEqual(b.slice(16), a.slice(16)); // positive control
});
