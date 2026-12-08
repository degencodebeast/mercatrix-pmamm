"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRun } = require("../src/run.cjs");
const { USDC, recordedFeed, fakeClock, fakeChain, memoryRunStore } = require("./helpers/replay-fakes.cjs");

const RUNS = 200;
const MAX_CRASHES = 4;
const MAIN = "KeeperWallet1111111111111111111111111111111";
const TRADER = "TraderWallet11111111111111111111111111111111";
const CRASH = "killed by the restart test";

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function scenario(seed) {
  const r = rng(seed);
  const hash = (step) => rng(seed * 7919 + step * 104729)();
  return {
    feedOpts: { minutes: 6, jumpAtS: 30 + Math.floor(r() * 200), jump: (r() - 0.5) * 0.02 },
    config: {
      runId: `prop-${seed}`, minutes: 6, keep: true, depositUsdc: 100, settleDelayMs: 0,
      limits: { maxTrade: 20 * USDC, maxLoss: 50 * USDC, minEdge: 0.003 },
      pools: [
        { id: "mercatrix", title: "Mercatrix", role: "kept", rules: "keeper" },
        { id: "naive", title: "Naive script", role: "naive", rules: "naive" },
      ],
    },
    trader: async ({ step }) => {
      const h = hash(step);
      if (h > 0.25) return [];
      const legs = 1 + Math.floor(hash(step + 1e6) * 2);
      return Array.from({ length: legs }, (_, i) => ({
        pool: i % 2 ? "naive" : "mercatrix", direction: hash(step + 2e6 + i) < 0.5 ? "usdcToYes" : "usdcToNo",
        amountIn: Math.round((1 + hash(step + 3e6 + i) * 4) * USDC), signer: "trader", actor: "Scripted trader", label: "Scripted trader",
      }));
    },
  };
}

function newWorld() {
  const markets = new Map();
  const main = { markets, lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 };
  const trader = { markets, lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 1_000_000, creator: main.wallet };
  return { main, trader, files: new Map() };
}

// A killed process leaves no further writes: once `ops` runs out, every store write and chain send throws, and so does the clock.
function crashing(world, clock, target, rand) {
  const k = { ops: 0, dead: false };
  const die = () => { k.dead = true; throw new Error(CRASH); };
  const tick = () => { if (k.dead) throw new Error(CRASH); if (++k.ops === target) return true; return false; };
  const wrapChain = (chain) => {
    for (const m of ["createMarket", "swap", "resolve", "claimAll"]) {
      const inner = chain[m].bind(chain);
      chain[m] = async (...a) => {
        const hit = tick();
        if (hit && rand() < 0.5) die();
        const out = await inner(...a);
        if (hit) die();
        return out;
      };
    }
    for (const m of ["readPools", "balances", "recentSignatures"]) {
      const inner = chain[m].bind(chain);
      chain[m] = async (...a) => { if (k.dead) throw new Error(CRASH); return inner(...a); };
    }
    return chain;
  };
  const store = memoryRunStore(world.files);
  for (const m of ["saveRun", "saveSamples", "writeCommit", "writeState"]) {
    const inner = store[m].bind(store);
    store[m] = (...a) => { if (tick()) die(); return inner(...a); };
  }
  const guarded = { nowMs: () => { if (k.dead) throw new Error(CRASH); return clock.nowMs(); }, sleep: async (ms) => { if (k.dead) throw new Error(CRASH); return clock.sleep(ms); } };
  return { k, store, clock: guarded, chain: wrapChain(fakeChain(clock, world.main, { key: MAIN })), chains: { trader: wrapChain(fakeChain(clock, world.trader, { key: TRADER })) } };
}

function snapshot(run, world) {
  const journal = [...world.main.lines, ...world.trader.lines].map((l) => { const { at, ...rest } = JSON.parse(l); return JSON.stringify(Object.entries(rest).sort()); }).sort();
  const pools = Object.fromEntries(Object.entries(run.pools).map(([id, p]) => [id, { pda: p.pda, createSignature: p.createSignature, feeShareRaw: p.feeShareRaw, keeperUsdcNetRaw: p.keeperUsdcNetRaw, pending: p.pending, value: p.value }]));
  const markets = [...world.main.markets].map(([pda, m]) => [pda, m.pool, m.vault, m.yes, m.no, m.yesSupply, m.noSupply]);
  return { status: run.status, trades: run.trades, settlement: { ...run.settlement, atMs: undefined }, pools, journal, markets, wallets: [world.main.wallet, world.trader.wallet] };
}

async function uninterrupted(seed) {
  const sc = scenario(seed);
  const world = newWorld();
  const clock = fakeClock();
  const c = crashing(world, clock, -1, () => 0);
  const run = await createRun(sc.config, { clock: c.clock, feed: recordedFeed(clock, sc.feedOpts), chain: c.chain, chains: c.chains, store: c.store, hooks: { trader: sc.trader } }).start();
  return { snap: snapshot(run, world), world, ops: c.k.ops, run };
}

async function interrupted(seed, totalOps) {
  const sc = scenario(seed);
  const r = rng(seed ^ 0x9e3779b9);
  const world = newWorld();
  const clock = fakeClock();
  const crashes = 1 + Math.floor(r() * MAX_CRASHES);
  let run = null;
  for (let i = 0; run === null; i++) {
    const target = i < crashes ? 1 + Math.floor(r() * totalOps) : -1;
    const c = crashing(world, clock, target, r);
    try {
      run = await createRun(sc.config, { clock: c.clock, feed: recordedFeed(clock, sc.feedOpts), chain: c.chain, chains: c.chains, store: c.store, hooks: { trader: sc.trader } }).start();
    } catch (e) {
      if (e.message !== CRASH) throw e;
      assert.ok(i < crashes + 1, "an incarnation without a planned crash must finish");
    }
  }
  return { snap: snapshot(run, world), world, run };
}

function check(seed, a, b) {
  const ids = b.world.effects ?? [];
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  const wrong = (what) => new Error(`${what} (replay with SEED=${seed})`);
  const sent = [...(b.world.main.effects ?? []), ...(b.world.trader.effects ?? [])];
  const dup = sent.filter((id, i) => sent.indexOf(id) !== i);
  if (twice.length || dup.length) throw wrong(`an intent was sent twice: ${[...twice, ...dup].map((x) => x.slice(0, 12)).join(",")}`);
  try { assert.deepEqual(b.snap, a.snap); } catch (e) { throw wrong(`final state differs from the uninterrupted run\n${e.message}`); }
}

// Seeds that failed before the fixes in run.cjs: a re-run step sent a second keeper trade, and a kill mid-step lost a settlement sample.
const FAILED_BEFORE = [472543848, 542261038, 668044206, 5031778];
const random = Array.from({ length: RUNS }, (_, i) => (Math.floor(Math.random() * 2 ** 31) + i) >>> 0);
const seeds = process.env.SEED ? [Number(process.env.SEED)] : [...FAILED_BEFORE, ...random];

test(`restart property: ${seeds.length} random kill points (mid-send, between the journal write and the send) end where one uninterrupted run ends`, async () => {
  let resolved = 0;
  let trades = 0;
  for (const seed of seeds) {
    const a = await uninterrupted(seed);
    const b = await interrupted(seed, a.ops);
    check(seed, a, b);
    if (a.run.settlement.status === "resolved") resolved += 1;
    trades += a.run.trades.length;
  }
  assert.ok(trades > seeds.length, "the runs trade");
  assert.ok(resolved > seeds.length / 2, "most runs settle");
});
