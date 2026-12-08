"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const curve = require("../src/curve.cjs");
const { EwmaVol, stepFair } = require("../src/fair.cjs");
const controlsLib = require("../src/controls.cjs");
const { decide, KEEPER, NAIVE, DECISION_KINDS, checkPrices, newStaleTracker, stepStaleTracker } = require("../src/policy.cjs");

const NOW = 1_796_700_000_000;
const NOW_S = NOW / 1000;
const POOL = curve.seedPool({ price: 0.4, depositRaw: 200_000_000, nowS: NOW_S - 600, endTs: NOW_S + 3000 });
const P0 = curve.price(POOL);
const MID = 47605;
const running = (limits = {}) => controlsLib.initial({ mode: "live", limits: { maxTrade: 10_000_000, ...limits }, nowMs: NOW });

// A step where every keep rule passes: gap 8 points, u 1 point, spot moved 0.22% in 120 s, 50 minutes left.
const base = (over = {}) => ({
  nowMs: NOW,
  pool: POOL,
  spots: [{ source: "coinbase", price: 47600, atMs: NOW - 1000 }, { source: "kraken", price: 47610, atMs: NOW - 2000 }],
  fair: { F: P0 + 0.08, u: 0.01 },
  sigma: 0.5,
  sigmaAtOpen: 0.5,
  lastReprice: { atMs: NOW - 120_000, spot: 47500 },
  holdings: { yes: 0, no: 3_000_000, usdc: 100_000_000 },
  controls: running(),
  keep: true,
  ...over,
});
const at = (pool, sec) => ({ ...pool, endTs: NOW_S + sec });

test("keep rule: every rule passes -> Trade with legs and a reason with the numbers", () => {
  const d = decide(base());
  assert.equal(d.kind, "Trade");
  assert.match(d.reason, /^Re-price: pool 40\.00 vs fair 48\.00 \(gap 8\.00 pts, u 1\.00, fee 1\.00\); noToYes 3\.00 then usdcToYes 7\.00 to \d+\.\d\d \(cap 10\.00\)\.$/);
  assert.equal(d.spot, MID);
});

// One row per rule: the input that breaks it alone, the reason, and the boundary that still trades.
const RULES = [
  { rule: "edge", skip: { fair: { F: P0 + 0.0249, u: 0.01 } }, reason: /^Edge 0\.49 pts is not above 0\.50 \(\|gap\| 2\.49 - u 1\.00 - fee 1\.00\)\.$/,
    trade: { fair: { F: P0 + 0.0251, u: 0.01 } } },
  { rule: "edge uses the creator's minEdge", skip: { controls: running({ minEdge: 0.07 }) }, reason: /^Edge 6\.00 pts is not above 7\.00/,
    trade: { controls: running({ minEdge: 0.059 }) } },
  { rule: "staleness proof", skip: { lastReprice: { atMs: NOW - 120_000, spot: MID * 1.001 } }, reason: /^Spot moved 0\.100% since the last re-price \(needs more than 0\.100%\)\.$/,
    trade: { lastReprice: { atMs: NOW - 120_000, spot: MID * 1.0011 } } },
  { rule: "one re-price per 60 s", skip: { lastReprice: { atMs: NOW - 59_000, spot: 47500 } }, reason: /^59 s since the last re-price \(needs 60 s\)\.$/,
    trade: { lastReprice: { atMs: NOW - 60_000, spot: 47500 } } },
  { rule: "none in the last 10 minutes", skip: { pool: at(POOL, 600) }, reason: /^10\.0 minutes left \(no re-price in the last 10 minutes\)\.$/,
    trade: { pool: at(POOL, 601) } },
  { rule: "none in the top sigma regime", skip: { sigma: 0.7501 }, reason: /^Sigma 0\.750 is above 1\.5x its open value 0\.500\.$/,
    trade: { sigma: 0.75 } },
];

for (const r of RULES) {
  test(`keep rule: ${r.rule}`, () => {
    const s = decide(base(r.skip));
    assert.equal(s.kind, "Skip");
    assert.match(s.reason, r.reason);
    assert.deepEqual(s.legs, []);
    assert.equal(decide(base(r.trade)).kind, "Trade", "boundary trades");
  });
}

test("keep rule: the first re-price needs no staleness proof and no spacing", () => {
  assert.equal(decide(base({ lastReprice: null })).kind, "Trade");
});

// Order: controls, price checks, keep off, keep rule. Each row breaks every later stage too, to prove which wins.
const stale = [{ source: "coinbase", price: 47600, atMs: NOW - 1000 }, { source: "kraken", price: 47600, atMs: NOW - 14_000 }];
const disagree = [{ source: "coinbase", price: 47850, atMs: NOW }, { source: "kraken", price: 47600, atMs: NOW }];
const ctl = (...events) => events.reduce((c, e) => controlsLib.step(c, { nowMs: NOW, ...e }), running());
const ORDER = [
  { name: "breaker beats everything", over: { controls: ctl({ breaker: "Breaker: kraken stale for 61 s (> 60 s)." }), spots: stale, keep: false },
    kind: "Breaker", reason: /^Breaker: kraken stale for 61 s/ },
  { name: "creator stop", over: { controls: ctl({ stop: true }), spots: stale }, kind: "Skip", reason: /^Stopped by creator/ },
  { name: "loss limit", over: { controls: ctl({ realizedLoss: 30_000_000 }), spots: stale }, kind: "Skip", reason: /^Loss limit reached: lost 30\.00/ },
  { name: "controls holding", over: { controls: ctl({ hold: "Stale price: kraken is 14 s old." }) }, kind: "Hold", reason: /^Holding: Stale price/ },
  { name: "stale price", over: { spots: stale, keep: false }, kind: "Hold", reason: /^Stale price: kraken is 14 s old\.$/ },
  { name: "sources disagree", over: { spots: disagree, keep: false }, kind: "Hold", reason: /^Sources disagree: coinbase 47850 vs kraken 47600/ },
  { name: "keep off", over: { keep: false, sigma: 9 }, kind: "Skip", reason: /^Keeping is off\.$/ },
  { name: "resolved market", over: { pool: { ...POOL, resolved: true, winningSide: 1 } }, kind: "Skip", reason: /^Market is resolved: no swaps\.$/ },
  { name: "no funds", over: { holdings: { yes: 0, no: 0, usdc: 0 } }, kind: "Skip", reason: /^No funds to move the pool: pool 40\.00 vs fair 48\.00/ },
];
for (const o of ORDER) {
  test(`order: ${o.name} -> ${o.kind}`, () => {
    const d = decide(base(o.over));
    assert.equal(d.kind, o.kind);
    assert.match(d.reason, o.reason);
    assert.deepEqual(d.legs, []);
  });
}

test("keep off never trades, over many random steps", () => {
  let s = 7;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 300; i++) {
    const d = decide(base({
      keep: false,
      fair: { F: r(), u: r() * 0.02 },
      sigma: 0.1 + r(),
      lastReprice: r() < 0.5 ? null : { atMs: NOW - r() * 600_000, spot: 47000 + r() * 1000 },
      holdings: { yes: r() * 1e8, no: r() * 1e8, usdc: r() * 1e8 },
      rules: r() < 0.5 ? KEEPER : NAIVE,
    }));
    assert.notEqual(d.kind, "Trade");
    assert.deepEqual(d.legs, []);
  }
});

test("naive preset trades where the keeper skips", () => {
  const cases = [
    ["inside u + fee", { fair: { F: P0 + 0.025, u: 0.012 } }],
    ["sources disagree (scripted fault)", { spots: disagree }],
    ["no staleness proof", { lastReprice: { atMs: NOW - 120_000, spot: MID } }],
    ["spot exactly unchanged", { lastReprice: { atMs: NOW - 120_000, spot: 47600 } }],
    ["10 s after a re-price", { lastReprice: { atMs: NOW - 10_000, spot: 47500 } }],
    ["top sigma regime", { sigma: 2 }],
  ];
  for (const [name, over] of cases) {
    assert.notEqual(decide(base(over)).kind, "Trade", `keeper: ${name}`);
    assert.equal(decide(base({ ...over, rules: NAIVE })).kind, "Trade", `naive: ${name}`);
  }
  const g = decide(base({ fair: { F: P0 + 0.0199, u: 0.012 }, rules: NAIVE }));
  assert.equal(g.kind, "Skip");
  assert.match(g.reason, /^Edge 1\.99 pts is not above 2\.00 \(\|gap\| 1\.99 - u 0\.00 - fee 0\.00\)\.$/);
});

test("naive preset is the keeper with flags, not a copy", () => {
  const diff = Object.keys(KEEPER).filter((k) => KEEPER[k] !== NAIVE[k]).sort();
  assert.deepEqual(diff, ["minEdge", "minGapS", "name", "netFee", "noTradeLastS", "priceChecks", "staleProof", "topRegime", "useU"]);
});

const sum = (legs) => legs.reduce((a, l) => a + l.amountIn, 0);
const replay = (pool, legs) => legs.reduce((p, l) => curve.quoteSwap(p, l.direction, l.amountIn, NOW_S).after, pool);

test("legs: held tokens first (fee-free), then USDC for the rest, within maxTrade", () => {
  const up = decide(base());
  assert.deepEqual(up.legs.map((l) => l.direction), ["noToYes", "usdcToYes"]);
  assert.equal(up.legs[0].amountIn, 3_000_000);
  assert.equal(sum(up.legs), 10_000_000);
  const down = decide(base({ fair: { F: P0 - 0.08, u: 0.01 }, holdings: { yes: 2_000_000, no: 9e9, usdc: 100_000_000 } }));
  assert.deepEqual(down.legs.map((l) => l.direction), ["yesToNo", "usdcToNo"]);
  assert.equal(down.legs[0].amountIn, 2_000_000);
});

test("legs: tokens that reach fair alone give one leg and no USDC", () => {
  const d = decide(base({ fair: { F: P0 + 0.025, u: 0.001 }, holdings: { yes: 0, no: 50_000_000, usdc: 100_000_000 }, controls: running({ maxTrade: 50_000_000 }) }));
  assert.equal(d.kind, "Trade");
  assert.deepEqual(d.legs.map((l) => l.direction), ["noToYes"]);
  assert.ok(d.legs[0].amountIn < 50_000_000);
  assert.ok(curve.price(replay(POOL, d.legs)) >= P0 + 0.025);
});

test("legs: at most 10% of the pool when maxTrade is larger; the legs replay to the stated price", () => {
  const d = decide(base({ fair: { F: 0.9, u: 0.01 }, controls: running({ maxTrade: 1e12 }), holdings: { yes: 0, no: 0, usdc: 1e12 } }));
  const tenth = 0.1 * Math.max(curve.marketState(POOL, NOW_S).x, curve.marketState(POOL, NOW_S).y);
  assert.ok(sum(d.legs) <= tenth && sum(d.legs) > tenth - 2, `${sum(d.legs)} vs ${tenth}`);
  assert.ok(Math.abs(curve.price(replay(POOL, d.legs)) - d.legs.at(-1).priceAfter) < 1e-12);
});

test("every decision has a known kind and a one-sentence reason", () => {
  const all = [base(), ...RULES.flatMap((r) => [base(r.skip), base(r.trade)]), ...ORDER.map((o) => base(o.over))];
  for (const input of all) {
    const d = decide(input);
    assert.ok(DECISION_KINDS.includes(d.kind), d.kind);
    assert.match(d.reason, /^[A-Z0-9][^\n]*\.$/);
    assert.match(d.reason, /\d|^Keeping is off\.$|^Market is resolved|^Stopped by creator/);
  }
});

// ---- Future change: a short keeping run on a synthetic feed ----------------------------------------------------
const STEP_MS = 5000;
const STRIKE = 47600;
const END_S = NOW_S + 1800;

function makeFeed(seed, n, from = null) {
  let s = seed >>> 0;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  const feed = from ? from.map((x) => x) : [];
  let p = feed.length ? feed[feed.length - 1][0].price : STRIKE;
  while (feed.length < n) {
    const atMs = NOW + feed.length * STEP_MS;
    p *= Math.exp(0.002 * (r() - 0.5));
    feed.push([{ source: "coinbase", price: p, atMs }, { source: "kraken", price: p * (1 + 0.0004 * (r() - 0.5)), atMs }]);
  }
  return feed;
}

// leak: price F with the next step's spots (a planted look-ahead).
function simulate(feed, { leak = false } = {}) {
  let pool = curve.seedPool({ price: 0.42, depositRaw: 200_000_000, nowS: NOW_S, endTs: END_S });
  const ewma = new EwmaVol(0.6, 600, 0.05);
  let holdings = { yes: 0, no: 0, usdc: 100_000_000 };
  let controls = controlsLib.initial({ mode: "live", limits: { maxTrade: 5_000_000 }, nowMs: NOW });
  let tracker = newStaleTracker();
  let lastReprice = null;
  let sigmaAtOpen = null;
  const decisions = [];
  for (let i = 0; i < feed.length; i++) {
    const nowMs = NOW + i * STEP_MS;
    const spots = feed[i];
    const check = checkPrices(spots, nowMs);
    tracker = stepStaleTracker(tracker, check, nowMs);
    controls = controlsLib.step(controls, { nowMs, breaker: tracker.tripReason, hold: check.ok ? null : check.reason });
    const priced = leak && feed[i + 1] ? feed[i + 1].map((x) => ({ ...x, atMs: nowMs })) : spots;
    const fair = stepFair({ spots: priced, strike: STRIKE, endMs: END_S * 1000, nowMs, ewma });
    sigmaAtOpen ??= fair.sigma;
    const d = decide({ nowMs, pool, spots, fair, sigma: fair.sigma, sigmaAtOpen, lastReprice, holdings, controls, keep: true });
    decisions.push(d);
    if (d.kind !== "Trade") continue;
    for (const leg of d.legs) {
      const q = curve.quoteSwap(pool, leg.direction, leg.amountIn, Math.floor(nowMs / 1000));
      pool = q.after;
      const [from, to] = { usdcToYes: ["usdc", "yes"], usdcToNo: ["usdc", "no"], yesToNo: ["yes", "no"], noToYes: ["no", "yes"] }[leg.direction];
      holdings = { ...holdings, [from]: holdings[from] - leg.amountIn, [to]: holdings[to] + q.out };
    }
    lastReprice = { atMs: nowMs, spot: d.spot };
  }
  return decisions;
}

const N = 240; // 20 minutes of 5 s steps
const T = 150;
const feedA = makeFeed(11, N);
const feedB = makeFeed(99, N, feedA.slice(0, T + 1));

test("future change: decisions up to t do not depend on data after t", () => {
  assert.deepEqual(feedA.slice(0, T + 1), feedB.slice(0, T + 1));
  assert.notDeepEqual(feedA[T + 1], feedB[T + 1]);
  const a = simulate(feedA);
  const b = simulate(feedB);
  assert.ok(a.slice(0, T + 1).filter((d) => d.kind === "Trade").length >= 2, "the run trades before t");
  assert.ok(a.slice(0, T + 1).some((d) => d.kind === "Skip"), "the run skips before t");
  assert.deepEqual(a.slice(0, T + 1), b.slice(0, T + 1));
  assert.notDeepEqual(a.slice(T + 1), b.slice(T + 1), "data after t does change later decisions");
});

test("future change positive control: a planted look-ahead changes a decision at or before t", () => {
  const a = simulate(feedA, { leak: true });
  const b = simulate(feedB, { leak: true });
  assert.notDeepEqual(a.slice(0, T + 1), b.slice(0, T + 1));
});

test("NAIVE ignores the sigma regime even when sigma at open is 0", () => {
  const d = decide(base({ rules: NAIVE, sigmaAtOpen: 0 }));
  assert.ok(!/is above/.test(d.reason), d.reason);
});
