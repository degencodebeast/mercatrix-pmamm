"use strict";
// Keeper decisions. Pure: no I/O, no clock (callers pass `nowMs`). Works in Node and in the browser.
//
// Price checks run before any trade decision, in this order:
//   1. Stale price (hold): a spot reading older than maxAgeMs at decision time. A frozen feed passes an agreement
//      check, so freshness is checked first. Lesson from the Hedera run: its Chainlink HBAR reference went stale
//      3 times in one hour.
//   2. Sources disagree (hold): the two spot prices differ by more than agreeLimit.
// A hold clears by itself when fresh, agreeing data arrives. The breaker trips only on repeats (staleTracker).

const curve = require("./curve.cjs");
const { canTrade } = require("./controls.cjs");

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

// ---- Keeping decision ----------------------------------------------------------------------------------------
// Rules are plain data. The naive baseline is the same decide() with the NAIVE preset, not a copy.
const KEEPER = Object.freeze({
  name: "Mercatrix",
  priceChecks: true,   // two sources: stale or disagree means Hold
  useU: true,          // the edge subtracts u
  netFee: 0.01,        // 2% fee, half comes back to the keeper wallet (the market authority)
  minEdge: null,       // null: the creator's limit (controls.limits.minEdge)
  staleProof: true,    // staleness proof: spot must move more than moveProof since the last re-price
  moveProof: 0.001,    // 0.1%
  minGapS: 60,         // at least 60 s between re-prices
  noTradeLastS: 600,   // no re-price with 10 minutes or less left
  topRegime: 1.5,      // no re-price while sigma is above 1.5x its value at open
  maxPoolFrac: 0.1,    // at most 10% of the pool per re-price
});
// Naive reference keeper (SIM_DANGEROUS_CLAIM.md): one source, no hold, no u, a 2% gate, re-prices every step.
const NAIVE = Object.freeze({
  ...KEEPER, name: "Naive", priceChecks: false, useU: false, netFee: 0, minEdge: 0.02, staleProof: false, minGapS: 0,
  noTradeLastS: 0, topRegime: Infinity,
});

const pts = (p) => (p * 100).toFixed(2);
const usdc = (raw) => (raw / 1e6).toFixed(2);
const DECISION_KINDS = Object.freeze(["Trade", "Skip", "Hold", "Breaker"]);
const STOP_KIND = { Breaker: "Breaker", Holding: "Hold" }; // Stopped by creator and Loss limit reached: Skip

// The keep rule, in order. Each returns a skip reason, or null when the rule passes.
const KEEP_RULES = [
  (c) => (c.edge > c.minEdge ? null
    : `Edge ${pts(c.edge)} pts is not above ${pts(c.minEdge)} (|gap| ${pts(Math.abs(c.gap))} - u ${pts(c.u)} - fee ${pts(c.netFee)}).`),
  (c) => (!c.rules.staleProof || c.moved === null || c.moved > c.rules.moveProof ? null
    : `Spot moved ${(c.moved * 100).toFixed(3)}% since the last re-price (needs more than ${(c.rules.moveProof * 100).toFixed(3)}%).`),
  (c) => (c.sinceS === null || c.sinceS >= c.rules.minGapS ? null
    : `${c.sinceS.toFixed(0)} s since the last re-price (needs ${c.rules.minGapS} s).`),
  (c) => (c.leftS > c.rules.noTradeLastS ? null
    : `${(c.leftS / 60).toFixed(1)} minutes left (no re-price in the last ${c.rules.noTradeLastS / 60} minutes).`),
  (c) => (c.rules.topRegime === Infinity || c.sigma <= c.rules.topRegime * c.sigmaAtOpen ? null
    : `Sigma ${c.sigma.toFixed(3)} is above ${c.rules.topRegime}x its open value ${c.sigmaAtOpen.toFixed(3)}.`),
];

// Legs toward `target`: held YES/NO first (fee-free), then USDC for the rest. All amounts in raw 6-dp units; the
// cap counts token and USDC inputs together.
function planLegs(pool, target, cap, holdings, nowS) {
  const up = target > curve.price(pool);
  const legs = [];
  let p = pool;
  let left = cap;
  const tokenCap = Math.floor(Math.min(up ? holdings.no : holdings.yes, left));
  if (tokenCap >= 1) {
    const leg = curve.sizeTo(p, target, tokenCap, nowS, "token");
    if (leg.amountIn >= 1) {
      legs.push(leg);
      p = curve.quoteSwap(p, leg.direction, leg.amountIn, nowS).after;
      left -= leg.amountIn;
    }
  }
  const reached = up ? curve.price(p) >= target : curve.price(p) <= target;
  const usdcCap = Math.floor(Math.min(holdings.usdc, left));
  if (!reached && usdcCap >= 1) {
    const leg = curve.sizeTo(p, target, usdcCap, nowS, "usdc");
    if (leg.amountIn >= 1) legs.push(leg);
  }
  return legs;
}

// One keeping decision at step t. Pure: every input is data known at t.
//   nowMs: decision time. pool: curve pool shape at t. spots: the two readings [{source, price, atMs}]; NAIVE reads
//   only spots[0]. fair: {F, u} from fair.fairPrice at t (NAIVE: priced from one source). sigma: the EWMA sigma used
//   for F; sigmaAtOpen: its value at open. lastReprice: {atMs, spot} of the last sent re-price, or null.
//   holdings: keeper wallet {yes, no, usdc}, raw units. controls: from controls.cjs (status and limits). keep: the
//   --keep flag. rules: KEEPER (default) or NAIVE.
// Returns {kind, reason, legs, spot, gap}: kind is one of DECISION_KINDS; legs are [{direction, amountIn,
// priceAfter}] (non-empty only for Trade); spot is the spot this decision used (store it as lastReprice.spot).
function decide({ nowMs, pool, spots, fair, sigma, sigmaAtOpen, lastReprice = null, holdings, controls, keep, rules = KEEPER }) {
  const out = (kind, reason, extra = {}) => ({ kind, reason, legs: [], spot: null, gap: null, ...extra });
  if (!canTrade(controls)) return out(STOP_KIND[controls.status] ?? "Skip", controls.statusReason);

  let spot = spots[0].price;
  if (rules.priceChecks) {
    const check = checkPrices(spots, nowMs);
    if (!check.ok) return out("Hold", check.reason);
    spot = check.mid;
  }
  if (!keep) return out("Skip", "Keeping is off.", { spot });

  const nowS = Math.floor(nowMs / 1000);
  const m = curve.marketState(pool, nowS);
  if (m.resolved || m.expired) return out("Skip", `Market is ${m.resolved ? "resolved" : "expired"}: no swaps.`, { spot });

  const gap = fair.F - m.price;
  const u = rules.useU ? fair.u : 0;
  const ctx = {
    rules, gap, u, netFee: rules.netFee, sigma, sigmaAtOpen,
    minEdge: rules.minEdge ?? controls.limits.minEdge,
    edge: Math.abs(gap) - u - rules.netFee,
    moved: lastReprice ? Math.abs(spot / lastReprice.spot - 1) : null,
    sinceS: lastReprice ? (nowMs - lastReprice.atMs) / 1000 : null,
    leftS: m.secondsLeft,
  };
  for (const rule of KEEP_RULES) {
    const why = rule(ctx);
    if (why) return out("Skip", why, { spot, gap });
  }

  const cap = Math.min(controls.limits.maxTrade, rules.maxPoolFrac * Math.max(m.x, m.y));
  const legs = planLegs(pool, fair.F, cap, holdings, nowS);
  const head = `pool ${pts(m.price)} vs fair ${pts(fair.F)} (gap ${pts(gap)} pts, u ${pts(u)}, fee ${pts(rules.netFee)})`;
  if (legs.length === 0) return out("Skip", `No funds to move the pool: ${head}.`, { spot, gap });
  const text = legs.map((l) => `${l.direction} ${usdc(l.amountIn)}`).join(" then ");
  const after = legs[legs.length - 1].priceAfter;
  return out("Trade", `Re-price: ${head}; ${text} to ${pts(after)} (cap ${usdc(cap)}).`, { legs, spot, gap });
}

module.exports = { DEFAULTS, checkPrices, newStaleTracker, stepStaleTracker, staleSummary, KEEPER, NAIVE, DECISION_KINDS, decide };
