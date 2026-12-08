"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRun } = require("../src/run.cjs");
const { validate } = require("../src/state.cjs");
const { makeFault } = require("../src/scripted/fault.cjs");
const { makeTrader } = require("../src/scripted/trader.cjs");
const { checkFunding, evidenceConfig, FAULT_AT_MIN, FAULT_MIN, FAULT_SIZE } = require("../src/scripted/evidence.cjs");
const { USDC, T0, recordedFeed, fakeClock, fakeChain, memoryRunStore } = require("./helpers/replay-fakes.cjs");

const MAIN = "KeeperWallet1111111111111111111111111111111";
const TRADER = "TraderWallet11111111111111111111111111111111";
const ok = { main: { lamports: 1e9, usdc: 470 * USDC }, trader: { lamports: 0.05e9, usdc: 60 * USDC } };

test("funding limits: the run starts at exactly the limits and refuses below any one of them", () => {
  assert.equal(checkFunding(ok).ok, true);
  const low = (path, v) => { const x = structuredClone(ok); x[path[0]][path[1]] = v; return checkFunding(x); };
  for (const [path, v, text] of [
    [["main", "lamports"], 0.49e9, /main wallet needs 0.5 SOL/],
    [["main", "usdc"], 469.99 * USDC, /main wallet needs 470 mUSDC/],
    [["trader", "lamports"], 0.049e9, /trader wallet needs 0.05 SOL/],
    [["trader", "usdc"], 59.99 * USDC, /trader wallet needs 60 mUSDC/],
  ]) {
    const r = low(path, v);
    assert.equal(r.ok, false);
    assert.match(r.need.join(), text);
  }
});

test("the fault marks only coinbase readings inside its window, and says so", () => {
  const f = makeFault({ source: "coinbase", size: 0.005, fromMs: 1000, toMs: 2000 });
  const raw = [{ source: "coinbase", price: 100, atMs: 1500 }, { source: "kraken", price: 100, atMs: 1500 }];
  const during = f.transformSpots(raw, 1500);
  assert.equal(during.label, "Scripted fault");
  assert.ok(Math.abs(during.spots[0].price - 100.5) < 1e-9);
  assert.equal(during.spots[0].faulted, true);
  assert.equal(during.spots[1].price, 100);
  assert.equal(raw[0].price, 100, "the raw reading is not changed");
  assert.deepEqual(f.rawSpots(), raw);
  assert.equal(f.transformSpots(raw, 999).label, null);
  assert.equal(f.transformSpots(raw, 2000).label, null);
  assert.equal(f.config.label, "Scripted fault");
});

function pool(price, endTs) {
  return { ...require("../src/curve.cjs").seedPool({ price, depositRaw: 120 * USDC, nowS: 0, endTs }), pda: "p" };
}

test("the trader buys the cheap side above a 2.5% gap, once per pool per minute, and stops under 10 mUSDC", async () => {
  const raw = [{ source: "coinbase", price: 100_000, atMs: 0 }, { source: "kraken", price: 100_000, atMs: 0 }];
  let bal = 18 * USDC;
  const t = makeTrader({ strike: 100_000, rawSpots: () => raw, balanceRaw: async () => bal });
  const views = { cheap: pool(0.3, 3600), rich: pool(0.7, 3600), near: pool(0.5, 3600) };
  const orders = await t({ nowMs: 0, pools: views, fair: { sigma: 0.5 } });
  assert.deepEqual(orders.map((o) => [o.pool, o.direction, o.amountIn]), [["cheap", "usdcToYes", 3 * USDC], ["rich", "usdcToNo", 3 * USDC]]);
  for (const o of orders) { assert.equal(o.signer, "trader"); assert.equal(o.label, "Scripted trader"); assert.equal(o.actor, "Scripted trader"); }
  assert.deepEqual(await t({ nowMs: 30_000, pools: views, fair: { sigma: 0.5 } }), [], "same minute");
  bal = 9.99 * USDC;
  assert.deepEqual(await t({ nowMs: 60_000, pools: views, fair: { sigma: 0.5 } }), [], "below 10 mUSDC");
  bal = 10 * USDC;
  assert.equal((await t({ nowMs: 60_000, pools: views, fair: { sigma: 0.5 } })).length, 1, "10 mUSDC allows one order, then 6 is left");
});

test("three pools: trader orders go out on the trader wallet, rows are labeled, the naive pool follows the fault and Mercatrix holds", async () => {
  const clock = fakeClock();
  const store = memoryRunStore();
  const world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 };
  const chain = fakeChain(clock, world, { key: MAIN });
  const traderChain = fakeChain(clock, { markets: world.markets, lines: [], wallet: { usdc: 120 * USDC, lamports: 1e8 }, n: 1_000_000, creator: world.wallet }, { key: TRADER });
  const feed = recordedFeed(clock, { minutes: 62, jumpAtS: 900, jump: 0.01 });
  const strike = Math.round(feed.at(T0).coinbase / 10) * 10;
  const fromMs = T0 + FAULT_AT_MIN * 60_000;
  const fault = makeFault({ source: "coinbase", size: FAULT_SIZE, fromMs, toMs: fromMs + FAULT_MIN * 60_000 });
  const seen = [];
  const inner = makeTrader({ strike, rawSpots: fault.rawSpots, balanceRaw: async () => traderChain.world.wallet.usdc });
  const trader = async (ctx) => { const o = await inner(ctx); seen.push(...o); return o; };
  const config = { ...evidenceConfig({ runId: "ev-1", strike, fault: fault.config }), settleDelayMs: 0 };
  const logs = [];
  const run = await createRun(config, {
    clock, feed, chain, chains: { trader: traderChain }, store, hooks: { transformSpots: fault.transformSpots, trader },
    log: (e) => logs.push(e),
  }).start();

  assert.equal(run.status, "finished");
  assert.equal(run.settlement.status, "resolved", run.settlement.heldReason);
  assert.equal(run.invalidWrites, 0);
  for (const s of store.states) assert.deepEqual(validate(s), []);
  assert.deepEqual(Object.keys(run.pools), ["mercatrix", "naive", "seeded"]);
  assert.equal(run.settlement.walletCheck.ok, true, JSON.stringify(run.settlement.walletCheck));

  assert.ok(seen.length > 0, "the trader acted");
  assert.ok(seen.every((o) => o.signer === "trader"));
  const byTrader = run.trades.filter((t) => t.actor === "Scripted trader");
  assert.equal(byTrader.length, traderChain.sends.swap);
  assert.equal(run.trades.length - byTrader.length, chain.sends.swap);
  assert.ok(byTrader.every((t) => t.label === "Scripted trader"));
  assert.ok(run.trades.every((t) => t.signature));
  const perMinute = new Set(byTrader.map((t) => `${t.pool} ${Math.floor(Date.parse(t.at) / 60_000)}`));
  assert.equal(perMinute.size, byTrader.length, "one order per pool per minute");

  const inFault = (t) => Date.parse(t.at) >= fromMs && Date.parse(t.at) < fromMs + FAULT_MIN * 60_000;
  const naive = run.trades.filter((t) => t.actor === "Naive script");
  assert.ok(naive.some(inFault), "the naive pool traded in the fault window");
  for (const t of naive) assert.equal(t.label, inFault(t) ? "Scripted fault" : "Devnet");
  assert.ok(run.actions.concat(logs.filter((e) => e.step === "action")).some((a) => a.pool === "mercatrix" && a.kind === "Hold" && /disagree/i.test(a.reason)), "Mercatrix held on the disagreement");
  assert.ok(!run.trades.some((t) => t.pool === "seeded" && t.actor !== "Scripted trader"));
});

test("the evidence config is run 2: 3 pools of 120 mUSDC, 45 minutes, a 50 mUSDC keeper budget, and the notes say so", () => {
  const c = evidenceConfig({ runId: "x", strike: 1, fault: {} });
  assert.equal(c.depositUsdc, 120);
  assert.equal(c.minutes, 45);
  assert.equal(FAULT_AT_MIN, 15);
  assert.equal(c.limits.maxLoss, 50 * USDC);
  assert.match(c.notes, /120 mUSDC each \(the simulation used 200\)/);
});
