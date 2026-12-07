"use strict";
// Keeper decisions. Pure: no I/O, no clock (callers pass `nowMs`). Works in Node and in the browser.
//
// Price checks run before any trade decision, in this order:
//   1. Stale price (hold): a spot reading older than maxAgeMs at decision time. A frozen feed passes an agreement
//      check, so freshness is checked first. Lesson from the Hedera run: its Chainlink HBAR reference went stale
//      3 times in one hour.
//   2. Sources disagree (hold): the two spot prices differ by more than agreeLimit.
// A hold clears by itself when fresh, agreeing data arrives. The breaker trips only on repeats (staleTracker).

const DEFAULTS = Object.freeze({
  maxAgeMs: 10_000,       // a reading older than 10 s is stale
  agreeLimit: 0.002,      // 0.2% between the two sources
  escalateHolds: 3,       // 3 stale holds ...
  escalateWindowMs: 600_000, // ... within 10 minutes trip the breaker
  escalateStaleMs: 60_000, // or one source stale for more than 60 s
});

// A spot reading: { source, price, atMs }. `atMs` is the exchange's time when it gives one, else the fetch time.
function checkPrices(spots, nowMs, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  if (!Array.isArray(spots) || spots.length !== 2) throw new TypeError("checkPrices: need exactly two spot readings");
  for (const s of spots) {
    if (!s || typeof s.source !== "string" || !Number.isFinite(s.price) || s.price <= 0 || !Number.isFinite(s.atMs)) {
      throw new TypeError("checkPrices: each reading needs source, price > 0 and atMs");
    }
  }
  const stale = spots
    .map((s) => ({ source: s.source, ageS: Math.max(0, Math.round((nowMs - s.atMs) / 1000)), ageMs: nowMs - s.atMs }))
    .filter((s) => s.ageMs > o.maxAgeMs)
    .map(({ source, ageS }) => ({ source, ageS }));
  if (stale.length > 0) {
    const text = stale.map((s) => `${s.source} is ${s.ageS} s old`).join("; ");
    return { ok: false, kind: "Hold", cause: "stale", stale, reason: `Stale price: ${text}.` };
  }
  const [a, b] = spots;
  const diff = Math.abs(a.price / b.price - 1);
  if (diff > o.agreeLimit) {
    return {
      ok: false, kind: "Hold", cause: "disagree", stale: [],
      reason: `Sources disagree: ${a.source} ${a.price} vs ${b.source} ${b.price} (${(diff * 100).toFixed(2)}% > ${(o.agreeLimit * 100).toFixed(2)}%).`,
    };
  }
  return { ok: true, kind: null, cause: null, stale: [], mid: (a.price + b.price) / 2 };
}

// Escalation of stale holds to the breaker. State is plain data so it can live in state.json.
function newStaleTracker() {
  return { holdTimesMs: [], staleSinceMs: {}, tripped: false, tripReason: null };
}

// One step per decision. `check` is the result of checkPrices for this step.
function stepStaleTracker(tracker, check, nowMs, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const t = { holdTimesMs: [...tracker.holdTimesMs], staleSinceMs: { ...tracker.staleSinceMs }, tripped: tracker.tripped, tripReason: tracker.tripReason };
  const staleNow = new Set(check.cause === "stale" ? check.stale.map((s) => s.source) : []);
  for (const src of Object.keys(t.staleSinceMs)) if (!staleNow.has(src)) delete t.staleSinceMs[src];
  for (const src of staleNow) if (!(src in t.staleSinceMs)) t.staleSinceMs[src] = nowMs - (check.stale.find((s) => s.source === src).ageS * 1000);
  if (check.cause === "stale") t.holdTimesMs.push(nowMs);
  t.holdTimesMs = t.holdTimesMs.filter((ms) => nowMs - ms <= o.escalateWindowMs);
  if (!t.tripped) {
    const long = Object.entries(t.staleSinceMs).find(([, since]) => nowMs - since > o.escalateStaleMs);
    if (long) {
      t.tripped = true;
      t.tripReason = `Breaker: ${long[0]} stale for ${Math.round((nowMs - long[1]) / 1000)} s (> ${o.escalateStaleMs / 1000} s).`;
    } else if (t.holdTimesMs.length >= o.escalateHolds) {
      t.tripped = true;
      t.tripReason = `Breaker: ${t.holdTimesMs.length} stale-price holds within ${o.escalateWindowMs / 60000} minutes.`;
    }
  }
  return t;
}

// Counts for state.json (`controls.stale`).
function staleSummary(tracker) {
  return { holdsInWindow: tracker.holdTimesMs.length, staleSources: Object.keys(tracker.staleSinceMs), breaker: tracker.tripped, reason: tracker.tripReason };
}

module.exports = { DEFAULTS, checkPrices, newStaleTracker, stepStaleTracker, staleSummary };
