"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const curve = require("../src/curve.cjs");
const intents = require("../src/intents.cjs");
const { createIntentStore, withSendLock } = require("../src/browser/journal.cjs");

const flow = () => import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "tradeflow.mjs")).href);

const POOL = { reserveYes: 30_000_000, reserveNo: 20_000_000, lZero: 90_000, endTs: 2_000_000_000, lastAccrualTs: 1_999_999_000, winningSide: 0 };
const MOVED = { ...POOL, reserveNo: 8_000_000 };
const ROW = { pda: "PoolPda1111111111111111111111111111111111111", side: "NO", endTs: 2_000_000_000, suggestedUsdc: { value: 10 }, fair: { value: 0.3 } };
const NOW = (ROW.endTs - 3600) * 1000;
const GOOD_SIG = "5".repeat(88);

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function setup({ balances = [{ lamports: 0, usdc: 0 }], pools = [POOL, POOL, POOL], swap, sponsor = 200, faucet = { signature: GOOD_SIG }, fetchThrows = false, storage = memoryStorage() } = {}) {
  const calls = { fetch: [], swap: [], steps: [], journal: null };
  let b = 0;
  let p = 0;
  const M = {
    curve, intents, createIntentStore, withSendLock: (o, fn) => fn(),
    loadOrCreateBurner: () => ({ publicKey: { toBase58: () => "BurnerKey" } }),
    keypairSigner: (kp) => kp,
    createConnection: (origin) => ({ origin }),
    createChain: ({ journal }) => {
      calls.journal = journal;
      return {
        balances: async () => balances[Math.min(b++, balances.length - 1)],
        readPools: async () => [pools[Math.min(p++, pools.length - 1)]],
        swap: async (args) => { calls.swap.push(args); return swap ? swap(args) : { signature: GOOD_SIG, status: "confirmed", sent: true }; },
      };
    },
  };
  const fetchFn = async (url, init) => {
    calls.fetch.push(url.split("/").slice(-2).join("/"));
    if (fetchThrows) throw new Error("secret network text");
    const faucetCall = url.includes("faucet");
    return { status: faucetCall ? 200 : sponsor, json: async () => (faucetCall ? faucet : sponsor === 200 ? { signature: GOOD_SIG } : { error: "sponsor empty" }) };
  };
  const reports = [];
  const deps = { loadBundle: async () => M, storage, fetchFn, origin: "http://x.test", sleep: async () => {} };
  const run = async () => (await flow()).runTrade({ row: ROW, nowMs: NOW, report: (t) => { reports.push(t); calls.steps.push(`${t.status}${t.step}`); }, deps });
  return { calls, reports, run, storage, last: () => reports[reports.length - 1] };
}

test("a fresh burner is funded, then buys NO with minOut at 0.99 of the click-time quote", async () => {
  const s = setup({ balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 0 }, { lamports: 50_000_000, usdc: 20_000_000 }] });
  await s.run();
  assert.deepEqual(s.calls.fetch, ["api/sponsor", "api/faucet"]);
  const [sw] = s.calls.swap;
  const quote = curve.quoteSwap(POOL, "usdcToNo", 10_000_000, NOW / 1000).out;
  assert.equal(sw.direction, "usdcToNo");
  assert.equal(sw.amountIn, 10_000_000);
  assert.equal(sw.minOut, Math.floor(quote * 0.99));
  assert.match(sw.intentId, /^[0-9a-f]{64}$/);
  const t = s.last();
  assert.equal(t.status, "done");
  assert.equal(t.done.signature, GOOD_SIG);
  assert.equal(t.done.before, curve.price(POOL));
  assert.deepEqual(s.calls.steps.slice(0, 3), ["running1", "running2", "running3"]);
});

test("a funded burner skips the sponsor and the faucet", async () => {
  const s = setup({ balances: [{ lamports: 50_000_000, usdc: 20_000_000 }] });
  await s.run();
  assert.deepEqual(s.calls.fetch, []);
  assert.equal(s.last().status, "done");
});

test("sponsor 409 already funded is fine; sponsor 503 stops at step 2 with the address", async () => {
  const ok = setup({ sponsor: 409, balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 20_000_000 }] });
  await ok.run();
  assert.equal(ok.last().status, "done");
  const bad = setup({ sponsor: 503 });
  await bad.run();
  assert.deepEqual(bad.last(), { status: "failed", step: 2, error: { kind: "sponsor", address: "BurnerKey" } });
  assert.equal(bad.calls.swap.length, 0);
});

test("a faucet that sends no signature stops at step 2", async () => {
  const s = setup({ balances: [{ lamports: 50_000_000, usdc: 0 }], faucet: {} });
  await s.run();
  assert.deepEqual(s.last(), { status: "failed", step: 2, error: { kind: "faucet" } });
  assert.equal(s.calls.swap.length, 0);
});

test("a pool that moved before the send fails as slippage and sends nothing", async () => {
  const s = setup({ balances: [{ lamports: 50_000_000, usdc: 20_000_000 }], pools: [POOL, MOVED] });
  await s.run();
  const t = s.last();
  assert.equal(t.error.kind, "slippage");
  assert.equal(t.step, 3);
  assert.equal(t.error.quote, curve.price(POOL));
  assert.equal(t.error.poolNow, curve.price(MOVED));
  assert.equal(s.calls.swap.length, 0);
});

test("a swap that fails after the pool moved reports slippage; one that fails otherwise reports failed", async () => {
  const { ChainError } = require("../src/chain.cjs");
  const fail = () => { throw new ChainError("chain: transaction failed", { signature: GOOD_SIG, status: "failed" }); };
  const moved = setup({ balances: [{ lamports: 50_000_000, usdc: 20_000_000 }], pools: [POOL, POOL, MOVED], swap: fail });
  await moved.run();
  assert.equal(moved.last().error.kind, "slippage");
  const plain = setup({ balances: [{ lamports: 50_000_000, usdc: 20_000_000 }], swap: fail });
  await plain.run();
  assert.deepEqual(plain.last(), { status: "failed", step: 3, error: { kind: "failed" } });
});

test("a network failure shows the fixed rpc state and never the raw text", async () => {
  const s = setup({ fetchThrows: true });
  await s.run();
  assert.deepEqual(s.last(), { status: "failed", step: 2, error: { kind: "rpc" } });
  assert.ok(!JSON.stringify(s.reports).includes("secret network text"));
  const swapErr = setup({ balances: [{ lamports: 50_000_000, usdc: 20_000_000 }], swap: () => { throw new Error("raw rpc text"); } });
  await swapErr.run();
  assert.deepEqual(swapErr.last().error, { kind: "rpc" });
  assert.ok(!JSON.stringify(swapErr.reports).includes("raw rpc text"));
});

test("a click inside the last two minutes sends nothing", async () => {
  const s = setup();
  await (await flow()).runTrade({ row: { ...ROW, endTs: NOW / 1000 + 100 }, nowMs: NOW, report: (t) => s.reports.push(t), deps: { loadBundle: async () => { throw new Error("must not load"); }, storage: s.storage } });
  assert.equal(s.last().status, "failed");
  assert.equal(s.calls.fetch.length, 0);
});

test("the same click in the same minute reuses its intent; a failed intent gets a fresh one", async () => {
  const funded = [{ lamports: 50_000_000, usdc: 20_000_000 }];
  const first = setup({ balances: funded });
  await first.run();
  const again = setup({ balances: funded, storage: first.storage });
  await again.run();
  assert.equal(again.calls.swap[0].intentId, first.calls.swap[0].intentId);
  const id = first.calls.swap[0].intentId;
  const store = createIntentStore(first.storage);
  intents.createJournal(store).add(id, { status: "failed" });
  const retry = setup({ balances: funded, storage: first.storage });
  await retry.run();
  assert.notEqual(retry.calls.swap[0].intentId, id);
});
