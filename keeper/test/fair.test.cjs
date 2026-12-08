"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { digitalProb, EwmaVol, fairPrice, stepFair, IV_MAX_AGE_MS } = require("../src/fair.cjs");
const ref = require("./fixtures/model-py-reference.json");

const MODEL_PY_T0_MS = Date.UTC(2026, 11, 8); // T0 of the model.py fixture generator; reading atS counts from it
const NOW = 1_796_700_000_000;

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
}

test("digitalProb matches model.py within 1e-9", () => {
  for (const c of ref.digitalProb) {
    const got = digitalProb(c.spot, c.strike, c.sigma, c.tYears);
    assert.ok(Math.abs(got - c.expected) <= 1e-9, `${JSON.stringify(c)} got ${got}`);
  }
});

test("EwmaVol matches model.py within 1e-9 after every reading", () => {
  for (const c of ref.ewma) {
    const e = new EwmaVol(c.prior, c.halfLifeS, c.floor);
    c.readings.forEach((r, i) => {
      e.update(r.price, MODEL_PY_T0_MS + r.atS * 1000);
      assert.ok(Math.abs(e.sigma - c.sigmaAfterEach[i]) <= 1e-9, `case ${JSON.stringify(c.readings)} step ${i}: ${e.sigma} vs ${c.sigmaAfterEach[i]}`);
    });
  }
});

test("EwmaVol ignores a repeated source timestamp (a frozen feed adds no zero return)", () => {
  const frozen = new EwmaVol(0.7, 3600, 0.05);
  const fresh = new EwmaVol(0.7, 3600, 0.05);
  for (const e of [frozen, fresh]) { e.update(47600, NOW); e.update(47700, NOW + 10_000); }
  for (let i = 0; i < 20; i++) assert.equal(frozen.update(47700, NOW + 10_000), false);
  assert.equal(frozen.sigma, fresh.sigma);
  frozen.update(47650, NOW + 30_000);
  fresh.update(47650, NOW + 30_000);
  assert.equal(frozen.sigma, fresh.sigma);
});

test("EwmaVol refuses a bad tick (non-finite or non-positive price, non-finite atMs) and changes nothing", () => {
  const bad = [[NaN, NOW + 20_000], [Infinity, NOW + 20_000], [-Infinity, NOW + 20_000], [0, NOW + 20_000], [-47600, NOW + 20_000],
    [47650, NaN], [47650, Infinity], [47650, -Infinity]];
  for (const first of [true, false]) {
    const clean = new EwmaVol(0.7, 3600, 0.05);
    const hit = new EwmaVol(0.7, 3600, 0.05);
    if (!first) for (const e of [clean, hit]) { e.update(47600, NOW); e.update(47700, NOW + 10_000); }
    for (const [price, atMs] of bad) assert.equal(hit.update(price, atMs), false, `price ${price} atMs ${atMs}`);
    assert.deepEqual({ v: hit.variancePerS, last: hit.last }, { v: clean.variancePerS, last: clean.last });
    for (const e of [clean, hit]) { e.update(47650, NOW + 30_000); e.update(47500, NOW + 40_000); }
    assert.equal(hit.sigma, clean.sigma);
    assert.ok(Number.isFinite(hit.sigma));
  }
});

const baseInput = (over = {}) => ({
  spots: [{ source: "coinbase", price: 47600, atMs: NOW - 1000 }, { source: "kraken", price: 47610, atMs: NOW - 2000 }],
  strike: 47600, endMs: NOW + 3_600_000, nowMs: NOW, sigma: 0.5, ...over,
});

test("fairPrice: F from the mean spot and the given sigma; u has a band and an age term", () => {
  const r = fairPrice(baseInput());
  assert.equal(r.sigma, 0.5);
  assert.equal(r.F, digitalProb(47605, 47600, 0.5, 3600 / (365 * 86400)));
  assert.ok(r.uParts.band > 0 && r.uParts.age > 0);
  assert.equal(r.uParts.iv, 0);
  assert.equal(r.ivUsed, false);
  assert.ok(Math.abs(r.u - (r.uParts.band + r.uParts.age)) < 1e-15);
  const old = fairPrice(baseInput({ spots: [{ source: "coinbase", price: 47600, atMs: NOW - 9000 }, { source: "kraken", price: 47610, atMs: NOW - 2000 }] }));
  assert.equal(old.F, r.F);
  assert.ok(old.uParts.age > r.uParts.age);
});

test("one-way rule: mark IV only widens u and never changes F or sigma", () => {
  const r = rng(7);
  for (let i = 0; i < 500; i++) {
    const spot = 20_000 + r() * 100_000;
    const sigma = new EwmaVol(0.05 + r() * 1.5, 3600, 0.05).sigma;
    const shared = {
      spots: [{ source: "coinbase", price: spot, atMs: NOW - r() * 10_000 }, { source: "kraken", price: spot * (1 + (r() - 0.5) * 0.004), atMs: NOW - r() * 10_000 }],
      strike: spot * (0.97 + r() * 0.06), endMs: NOW + 60_000 + r() * 7_200_000, nowMs: NOW,
    };
    const without = fairPrice({ ...shared, sigma });
    const markIv = 0.05 + r() * 2;
    const withIv = fairPrice({ ...shared, sigma, markIv, markIvAtMs: NOW - r() * IV_MAX_AGE_MS });
    assert.equal(withIv.ivUsed, true);
    assert.equal(withIv.F, without.F);
    assert.equal(withIv.sigma, without.sigma);
    assert.ok(withIv.u >= without.u, `case ${i}: ${withIv.u} < ${without.u}`);
    const stale = fairPrice({ ...shared, sigma, markIv, markIvAtMs: NOW - IV_MAX_AGE_MS - 1 });
    assert.equal(stale.ivUsed, false);
    assert.equal(stale.u, without.u);
    for (const bad of [Infinity, -Infinity, 1e308, 1e-9, NaN, "0.9", 0, -0.5, 5.01, null]) {
      const b = fairPrice({ ...shared, sigma, markIv: bad, markIvAtMs: NOW - 1000 });
      assert.equal(b.ivUsed, false, `case ${i}: markIv ${String(bad)}`);
      assert.equal(b.F, without.F);
      assert.equal(b.u, without.u);
      assert.equal(b.uParts.iv, 0);
    }
  }
});

test("mark IV timestamp in the future or not finite is not fresh: ivUsed false, u unchanged", () => {
  const without = fairPrice(baseInput());
  for (const at of [NOW + 1, NOW + IV_MAX_AGE_MS, Infinity, -Infinity, NaN, undefined, "0"]) {
    const r = fairPrice(baseInput({ markIv: 0.9, markIvAtMs: at }));
    assert.equal(r.ivUsed, false, `markIvAtMs ${String(at)}`);
    assert.equal(r.u, without.u);
    assert.equal(r.F, without.F);
  }
  assert.equal(fairPrice(baseInput({ markIv: 0.9, markIvAtMs: NOW })).ivUsed, true);
});

test("fairPrice throws RangeError on a NaN, non-finite or non-positive mean spot (the keeper holds on it)", () => {
  for (const price of [NaN, Infinity, -Infinity, -47610, -100000, undefined]) {
    const spots = [{ source: "coinbase", price, atMs: NOW - 1000 }, { source: "kraken", price: 47610, atMs: NOW - 2000 }];
    assert.throws(() => fairPrice(baseInput({ spots })), { name: "RangeError", message: "fairPrice: spot must be finite and positive" }, `price ${String(price)}`);
  }
});

test("fairPrice throws RangeError on a non-finite endMs, nowMs or spot atMs", () => {
  for (const bad of [NaN, Infinity, -Infinity, undefined, "1796700000000"]) {
    assert.throws(() => fairPrice(baseInput({ endMs: bad })), RangeError, `endMs ${String(bad)}`);
    assert.throws(() => fairPrice(baseInput({ nowMs: bad })), RangeError, `nowMs ${String(bad)}`);
    const spots = [{ source: "coinbase", price: 47600, atMs: NOW - 1000 }, { source: "kraken", price: 47610, atMs: bad }];
    assert.throws(() => fairPrice(baseInput({ spots })), RangeError, `atMs ${String(bad)}`);
  }
});

function readings(seed, n) {
  const r = rng(seed);
  let s = 47600;
  const out = [];
  for (let i = 0; i < n; i++) {
    s *= Math.exp(0.002 * (r() - 0.5));
    const atMs = NOW + i * 5000;
    out.push([{ source: "coinbase", price: s, atMs }, { source: "kraken", price: s * (1 + (r() - 0.5) * 0.001), atMs: i % 4 === 3 ? atMs - 5000 : atMs }]);
  }
  return out;
}

function runHonest(feed) {
  const ewma = new EwmaVol(0.5, 600, 0.05);
  return feed.map((spots, i) => stepFair({ spots, strike: 47600, endMs: NOW + 3_600_000, nowMs: NOW + i * 5000 + 500, ewma }));
}

function runLeaky(feed) {
  const ewma = new EwmaVol(0.5, 600, 0.05);
  ewma.update(feed[0][0].price, feed[0][0].atMs);
  return feed.map((spots, i) => {
    if (feed[i + 1]) ewma.update(feed[i + 1][0].price, feed[i + 1][0].atMs);
    return fairPrice({ spots, strike: 47600, endMs: NOW + 3_600_000, nowMs: NOW + i * 5000 + 500, sigma: ewma.sigma });
  });
}

const changedAfter = (feed, t) => feed.map((spots, i) => (i <= t ? spots : spots.map((s) => ({ ...s, price: s.price * 1.03 }))));
const firstDiff = (a, b) => a.findIndex((x, i) => x.F !== b[i].F || x.u !== b[i].u || x.sigma !== b[i].sigma);

test("future change: F, u and sigma up to t do not depend on readings after t", () => {
  const feed = readings(11, 60);
  for (const t of [0, 10, 30, 58]) {
    const d = firstDiff(runHonest(feed), runHonest(changedAfter(feed, t)));
    assert.ok(d === -1 || d > t, `t=${t}: first difference at ${d}`);
  }
});

test("point in time: sigma at t uses readings up to t-1 only", () => {
  const feed = readings(12, 30);
  const t = 15;
  const moved = feed.map((spots, i) => (i === t ? spots.map((s) => ({ ...s, price: s.price * 1.05 })) : spots));
  const a = runHonest(feed);
  const b = runHonest(moved);
  assert.equal(b[t].sigma, a[t].sigma);
  assert.notEqual(b[t + 1].sigma, a[t + 1].sigma);
});

test("positive control: the future-change check catches an EWMA that peeks at the next reading", () => {
  const feed = readings(11, 60);
  const t = 30;
  const d = firstDiff(runLeaky(feed), runLeaky(changedAfter(feed, t)));
  assert.ok(d !== -1 && d <= t, `leak not caught (first difference ${d})`);
});
