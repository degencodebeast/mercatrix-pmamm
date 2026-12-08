"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const curve = require("../src/curve.cjs");
const intents = require("../src/intents.cjs");
const { loadOrCreateBurner, TRADER_KEY } = require("../src/browser/burner.cjs");
const { createIntentStore } = require("../src/browser/journal.cjs");

const mod = () => import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "launchtrade.mjs")).href);
const PDA = "LaunchedPool111111111111111111111111111111111";
const SIG = "5".repeat(88);
const END = 2_000_000_000;
const NOW = (END - 400) * 1000;
const POOL = { reserveYes: 30_000_000, reserveNo: 20_000_000, lZero: 90_000, endTs: END, lastAccrualTs: END - 1000, winningSide: 0 };
const run = (o = {}) => ({ mode: "live", kind: "launched", pda: PDA, endTs: END, secondsLeft: 400, keep: false, fair: { F: 0.44 }, poolPrice: 0.42, ...o });

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function harness() {
  const storage = memoryStorage();
  const calls = { burnerKeys: [], swaps: [], pools: [] };
  const gate = {};
  gate.wait = new Promise((r) => { gate.release = r; });
  const swapStarted = new Promise((r) => { gate.started = r; });
  const M = {
    curve, intents, createIntentStore, withSendLock: (o, fn) => fn(),
    loadOrCreateBurner: (st, key) => { calls.burnerKeys.push(key); return loadOrCreateBurner(st, key); },
    keypairSigner: (kp) => kp, createConnection: (origin) => ({ origin }),
    createChain: () => ({
      balances: async () => ({ lamports: 50_000_000, usdc: 5_000_000 }),
      readPools: async (p) => { calls.pools.push(p[0]); return [POOL]; },
      swap: async (a) => { calls.swaps.push(a); gate.started(); await gate.wait; return { signature: SIG, status: "confirmed", sent: true }; },
    }),
  };
  const deps = { loadBundle: async () => M, storage, fetchFn: async () => ({ status: 200, json: async () => ({}) }), origin: "http://x.test", sleep: async () => {} };
  return { storage, calls, gate, deps, swapStarted };
}

test("the trader key differs from the creator burner key, and each gives its own stable keypair", async () => {
  const { TRADER_KEY: dashKey } = await mod();
  assert.equal(dashKey, TRADER_KEY);
  const st = memoryStorage();
  const creator = loadOrCreateBurner(st).publicKey.toBase58();
  const trader = loadOrCreateBurner(st, TRADER_KEY).publicKey.toBase58();
  assert.notEqual(creator, trader);
  assert.equal(loadOrCreateBurner(st, TRADER_KEY).publicKey.toBase58(), trader);
  assert.equal(loadOrCreateBurner(st).publicKey.toBase58(), creator);
});

test("one click makes one startTrade run from the second burner against the launched pool; a click while it runs is ignored", async () => {
  const { createLaunchTrader } = await mod();
  const h = harness();
  const seen = [];
  let markDone;
  const done = new Promise((r) => { markDone = r; });
  const t = createLaunchTrader({ deps: h.deps, now: () => NOW, onChange: () => { const st = t.view().trade?.status; seen.push(st); if (st === "done") markDone(); } });
  assert.equal(t.click(run()), true);
  assert.equal(t.click(run()), false);
  await h.swapStarted;
  assert.equal(t.click(run()), false);
  assert.equal(h.calls.swaps.length, 1);
  assert.deepEqual(h.calls.burnerKeys, [TRADER_KEY]);
  assert.ok(h.calls.pools.every((p) => p === PDA));
  assert.equal(h.calls.swaps[0].pda, PDA);
  assert.equal(h.calls.swaps[0].direction, "usdcToYes");
  assert.equal(h.calls.swaps[0].amountIn, 5_000_000);
  assert.match(h.calls.swaps[0].intentId, /^[0-9a-f]{64}$/);
  assert.equal(t.view().trade.status, "running");
  h.gate.release();
  await done;
  assert.equal(t.view().trade.status, "done");
  assert.equal(t.view().trade.done.signature, SIG);
  assert.equal(h.calls.swaps.length, 1);
});

test("Buy NO sends usdcToNo", async () => {
  const { createLaunchTrader } = await mod();
  const h = harness();
  h.gate.release();
  const t = createLaunchTrader({ deps: h.deps, now: () => NOW });
  t.setSide("NO");
  t.click(run());
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.calls.swaps[0].direction, "usdcToNo");
});

test("trading is closed after the end, paused in the last 2 minutes, and none in a dry run or before the market exists", async () => {
  const { createLaunchTrader, tradeWindow } = await mod();
  assert.equal(tradeWindow(run()), "open");
  assert.equal(tradeWindow(run({ secondsLeft: 90 })), "paused");
  assert.equal(tradeWindow(run({ secondsLeft: 0, kind: "settling" })), "closed");
  assert.equal(tradeWindow(run({ kind: "settled", secondsLeft: 0 })), "closed");
  assert.equal(tradeWindow(run({ kind: "settled-held", secondsLeft: 0 })), "closed");
  assert.equal(tradeWindow(run({ mode: "dry-run", pda: null })), "none");
  assert.equal(tradeWindow(run({ pda: null, kind: "creating" })), "none");
  const h = harness();
  const t = createLaunchTrader({ deps: h.deps, now: () => NOW });
  assert.equal(t.click(run({ secondsLeft: 0, kind: "settled" })), false);
  assert.equal(t.click(run({ secondsLeft: 90 })), false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.calls.swaps.length, 0);
  assert.equal(t.view().trade, null);
});

test("a finished card trade is handed to the launch run once, with its time, so the run can show it", async () => {
  const { createLaunchTrader } = await mod();
  const h = harness();
  h.gate.release();
  const seen = [];
  const t = createLaunchTrader({ deps: h.deps, now: () => NOW, onTrade: (d) => seen.push(d) });
  t.click(run());
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].signature, SIG);
  assert.equal(seen[0].side, "YES");
  assert.equal(seen[0].atMs, NOW);
});
