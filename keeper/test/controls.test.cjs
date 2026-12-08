"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { initial, step, canTrade, DEFAULT_LIMITS } = require("../src/controls.cjs");

const NOW = 1_796_700_000_000;
const LIMITS = { maxTrade: 5_000_000, maxLoss: 10_000_000, minEdge: 0.005 };
const HOLD = "Sources disagree: coinbase 47850 vs kraken 47600 (0.53% > 0.20%).";
const TRIP = "Breaker: 3 stale-price holds within 10 minutes.";

// The input that raises each event on its own.
const INPUT = {
  stop: { stop: true },
  loss: { realizedLoss: 10_000_000 },
  breaker: { breaker: TRIP },
  hold: { hold: HOLD },
  clear: {},
};

// How to reach each status from a fresh Running controls.
const REACH = {
  Running: [],
  Holding: ["hold"],
  Breaker: ["breaker"],
  "Stopped by creator": ["stop"],
  "Loss limit reached": ["loss"],
};

const run = (events, c = initial({ mode: "live", limits: LIMITS, nowMs: NOW })) =>
  events.reduce((acc, e, i) => step(acc, { nowMs: NOW + (i + 1) * 5000, ...INPUT[e] }), c);

// Written out by hand: every status x every event.
const EXPECTED = [
  ["Running", "stop", "Stopped by creator"], ["Running", "loss", "Loss limit reached"], ["Running", "breaker", "Breaker"],
  ["Running", "hold", "Holding"], ["Running", "clear", "Running"],
  ["Holding", "stop", "Stopped by creator"], ["Holding", "loss", "Loss limit reached"], ["Holding", "breaker", "Breaker"],
  ["Holding", "hold", "Holding"], ["Holding", "clear", "Running"],
  ["Breaker", "stop", "Stopped by creator"], ["Breaker", "loss", "Loss limit reached"], ["Breaker", "breaker", "Breaker"],
  ["Breaker", "hold", "Breaker"], ["Breaker", "clear", "Breaker"],
  ["Stopped by creator", "stop", "Stopped by creator"], ["Stopped by creator", "loss", "Stopped by creator"],
  ["Stopped by creator", "breaker", "Stopped by creator"], ["Stopped by creator", "hold", "Stopped by creator"],
  ["Stopped by creator", "clear", "Stopped by creator"],
  ["Loss limit reached", "stop", "Loss limit reached"], ["Loss limit reached", "loss", "Loss limit reached"],
  ["Loss limit reached", "breaker", "Loss limit reached"], ["Loss limit reached", "hold", "Loss limit reached"],
  ["Loss limit reached", "clear", "Loss limit reached"],
];

for (const [from, event, to] of EXPECTED) {
  test(`controls: ${from} + ${event} -> ${to}`, () => {
    const before = run(REACH[from]);
    assert.equal(before.status, from);
    const after = run([...REACH[from], event]);
    assert.equal(after.status, to);
    assert.equal(canTrade(after), to === "Running");
    assert.match(after.statusReason, /\S/);
  });
}

test("controls: initial is Running with safe defaults, dry-run by default", () => {
  const c = initial({ nowMs: NOW });
  assert.deepEqual(c, { mode: "dry-run", limits: { ...DEFAULT_LIMITS }, status: "Running", statusReason: "Running.", since: NOW });
  assert.equal(canTrade(c), true);
});

test("controls: a bad mode or a non-positive limit is refused", () => {
  assert.throws(() => initial({ mode: "mainnet", nowMs: NOW }), RangeError);
  for (const k of ["maxTrade", "maxLoss", "minEdge"]) {
    for (const v of [0, -1, NaN, Infinity]) assert.throws(() => initial({ limits: { [k]: v }, nowMs: NOW }), RangeError, `${k} ${v}`);
  }
});

test("controls: priority is stop, loss, breaker, hold in one step", () => {
  const c0 = initial({ mode: "live", limits: LIMITS, nowMs: NOW });
  const all = { nowMs: NOW + 5000, stop: true, realizedLoss: 20_000_000, breaker: TRIP, hold: HOLD };
  assert.equal(step(c0, all).status, "Stopped by creator");
  assert.equal(step(c0, { ...all, stop: false }).status, "Loss limit reached");
  assert.equal(step(c0, { ...all, stop: false, realizedLoss: 0 }).status, "Breaker");
  assert.equal(step(c0, { nowMs: NOW + 5000, hold: HOLD }).status, "Holding");
});

test("controls: the loss limit trips at maxLoss, not below", () => {
  const c0 = initial({ mode: "live", limits: LIMITS, nowMs: NOW });
  assert.equal(step(c0, { nowMs: NOW, realizedLoss: 9_999_999 }).status, "Running");
  const c = step(c0, { nowMs: NOW + 5000, realizedLoss: 10_000_000 });
  assert.equal(c.statusReason, "Loss limit reached: lost 10.00 mUSDC (limit 10.00).");
});

test("controls: reasons carry the cause; since marks the change, not later steps", () => {
  const held = run(["hold", "hold"]);
  assert.equal(held.statusReason, `Holding: ${HOLD}`);
  assert.equal(held.since, NOW + 5000);
  const tripped = run(["breaker", "clear"]);
  assert.equal(tripped.statusReason, TRIP);
  assert.equal(tripped.since, NOW + 5000);
  assert.equal(run(["stop"]).statusReason, "Stopped by creator: keeping ended; settlement still runs.");
});

test("controls: once stopped or at the loss limit, a long run of clear steps never returns to Running", () => {
  for (const first of ["stop", "loss"]) {
    const c = run([first, ...Array(50).fill("clear"), "hold", "breaker", "clear"]);
    assert.notEqual(c.status, "Running");
    assert.equal(canTrade(c), false);
  }
});

test("controls: step does not mutate its input", () => {
  const c0 = initial({ mode: "live", limits: LIMITS, nowMs: NOW });
  const copy = structuredClone(c0);
  step(c0, { nowMs: NOW + 5000, stop: true });
  assert.deepEqual(c0, copy);
});
