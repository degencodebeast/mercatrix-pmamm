"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const curve = require("../src/curve.cjs");
const fair = require("../src/fair.cjs");
const policy = require("../src/policy.cjs");
const controls = require("../src/controls.cjs");
const intents = require("../src/intents.cjs");
const { createIntentStore } = require("../src/browser/journal.cjs");

const run = () => import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "launchrun.mjs")).href);
const SIG = "5".repeat(88);
const PDA = "MarketPda11111111111111111111111111111111111";
const T0 = Date.parse("2026-12-08T14:00:20Z");

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function fakeLocks() {
  const tails = new Map();
  const held = new Set();
  return {
    request(name, opts, cb) {
      if (opts.ifAvailable && held.has(name)) return Promise.resolve(cb(null));
      const run = async () => { held.add(name); try { return await cb({ name }); } finally { held.delete(name); } };
      const p = (tails.get(name) ?? Promise.resolve()).then(run);
      tails.set(name, p.catch(() => {}));
      return p;
    },
  };
}

function setup({ storage = memoryStorage(), closes, failFirstCreate = false, shared, fetchFn, usdc } = {}) {
  const clock = shared?.clock ?? { t: T0 };
  const calls = shared?.calls ?? { createMarket: [], swap: [], resolve: [], claimAll: [], chainBuilt: 0, closes: 0 };
  const chainState = shared?.chainState ?? { endTs: null, usdc: usdc ?? 5_000_000, pool: null, failCreate: failFirstCreate };
  const mid = 97_400;
  const feed = {
    spots: async (nowMs) => { const m = mid + (clock.drift ?? 0); return [{ source: "coinbase", price: m, atMs: nowMs }, { source: "kraken", price: m + 5, atMs: nowMs }]; },
    history: async () => [],
    closes: async (startMs, nowMs) => { calls.closes += 1; (calls.closeArgs ??= []).push([startMs, nowMs]); return closes; },
  };
  const chain = {
    balances: async () => ({ lamports: 50_000_000, usdc: chainState.usdc, yes: 0, no: 0, ...chainState.lp }),
    createMarket: async (a) => {
      calls.createMarket.push(a);
      if (chainState.failCreate) { chainState.failCreate = false; throw new Error("network"); }
      const endTs = Math.floor(clock.t / 1000) + a.durationSecs;
      chainState.endTs = endTs;
      chainState.pool = curve.seedPool({ price: a.seedBps / 10_000, depositRaw: a.depositUsdc * 1e6, nowS: Math.floor(clock.t / 1000), endTs });
      chainState.usdc -= a.depositUsdc * 1e6;
      return { pda: PDA, id: "1", signature: SIG, sent: true };
    },
    readPools: async () => [{ ...chainState.pool, endTs: chainState.endTs }],
    swap: async (a) => { calls.swap.push(a); await calls.swapGate; return { signature: SIG, status: "confirmed", sent: true }; },
    resolve: async (pda, side) => { calls.resolve.push([pda, side]); return SIG; },
    claimAll: async () => { calls.claimAll.push(1); chainState.usdc += 3_800_000; return [SIG]; },
  };
  const M = {
    curve, fair, policy, controls, intents, createIntentStore, accounting: require("../src/accounting.cjs"),
    withSendLock: (o, fn) => fn(),
    loadOrCreateBurner: () => ({ publicKey: { toBase58: () => "BurnerKey" }, secretKey: new Uint8Array(64) }),
    keypairSigner: (kp) => kp,
    createConnection: (origin) => ({ origin }),
    createChain: () => { calls.chainBuilt += 1; return chain; },
  };
  const locks = shared?.locks ?? fakeLocks();
  const ctl = run().then(({ createLaunch }) => createLaunch({ M, storage, locks, fetchFn: fetchFn ?? (async () => { throw new Error("no network"); }), origin: "http://x", now: () => clock.t, feed, sleep: async () => {} }));
  return { ctl, clock, calls, storage, chainState, shared: { clock, calls, chainState, locks } };
}

async function launched({ keep = false, minutes = 7, closes, failFirstCreate } = {}) {
  const s = setup({ closes, failFirstCreate });
  const c = await s.ctl;
  s.storage.setItem("mercatrix.burner.v1", "[]");
  c.load();
  c.setForm({ strike: 97_400, minutes, deposit: 4, keep });
  await c.start();
  return { ...s, c };
}

const lowPool = (s) => { s.chainState.pool = curve.seedPool({ price: 0.2, depositRaw: 4e6, nowS: Math.floor(s.clock.t / 1000), endTs: s.chainState.endTs }); };

test("Launch creates one market at the fair price with the deposit, then runs", async () => {
  const s = await launched();
  assert.equal(s.calls.createMarket.length, 1);
  const a = s.calls.createMarket[0];
  assert.equal(a.depositUsdc, 4);
  assert.ok(a.durationSecs >= 360);
  assert.ok(a.seedBps > 3000 && a.seedBps < 7000);
  assert.match(a.intentId, /^[0-9a-f]{64}$/);
  const snap = s.c.snapshot();
  assert.equal(snap.run.kind, "launched");
  assert.equal(snap.run.pda, PDA);
  assert.equal(snap.run.keep, false);
});

test("Dry run sends nothing: no chain, no market", async () => {
  const s = setup();
  const c = await s.ctl;
  c.load();
  c.setForm({ strike: 97_400, minutes: 30 });
  await c.start({ dry: true });
  s.clock.t += 20_000;
  await c.tick();
  assert.equal(s.calls.chainBuilt, 0);
  assert.equal(s.calls.createMarket.length + s.calls.swap.length + s.calls.resolve.length, 0);
  const snap = c.snapshot();
  assert.equal(snap.run.kind, "dryrun");
  assert.equal(snap.run.pda, null);
  assert.match(snap.run.lastAction.kind, /^Dry run/);
});

test("Stop is final: the status never returns to Running and nothing is traded after it", async () => {
  const s = await launched({ keep: true, minutes: 60 });
  lowPool(s);
  await s.c.stop();
  assert.equal(s.c.snapshot().run.kind, "stopped");
  for (let i = 0; i < 3; i++) { s.clock.t += 16_000; await s.c.tick(); }
  assert.equal(s.calls.swap.length, 0);
  assert.equal(s.c.snapshot().run.controls.status, "Stopped by creator");
});

test("A 7-minute market with keeping on never trades and says why", async () => {
  const s = await launched();
  const r = JSON.parse(s.storage.getItem("mercatrix.launch.v1"));
  r.keep = true;
  s.storage.setItem("mercatrix.launch.v1", JSON.stringify(r));
  lowPool(s);
  s.clock.t += 16_000;
  await s.c.tick();
  assert.equal(s.calls.swap.length, 0);
  assert.match(s.c.snapshot().run.lastAction.reason, /no re-price in the last 10 minutes/);
});

test("Keeping on a long market re-prices through a journaled swap", async () => {
  const s = await launched({ keep: true, minutes: 40 });
  lowPool(s);
  s.clock.t += 16_000;
  await s.c.tick();
  assert.ok(s.calls.swap.length >= 1);
  assert.match(s.calls.swap[0].intentId, /^[0-9a-f]{64}$/);
  assert.equal(s.c.snapshot().run.lastAction.kind, "Trade");
});

test("Resume after reload: the record continues the same run, no second market", async () => {
  const s = await launched();
  const again = setup({ storage: s.storage, shared: s.shared });
  const c2 = await again.ctl;
  c2.load();
  assert.equal(c2.snapshot().run.pda, PDA);
  assert.equal(c2.snapshot().run.kind, "launched");
  s.clock.t += 16_000;
  await c2.tick();
  assert.equal(s.calls.createMarket.length, 1);
});

test("A launch that failed before the market existed is retried with the same intent id", async () => {
  const s = await launched({ failFirstCreate: true });
  assert.equal(s.c.snapshot().run.kind, "creating");
  s.clock.t += 16_000;
  await s.c.tick();
  assert.equal(s.calls.createMarket.length, 2);
  assert.equal(s.calls.createMarket[1].intentId, s.calls.createMarket[0].intentId);
  assert.equal(s.c.snapshot().run.kind, "launched");
});

test("Resume after reload in the middle of settlement finishes it", async () => {
  const closes = { coinbase: { close: 97_431.8, low: 1, high: 2, url: "u1" }, kraken: { close: 97_434.6, low: 1, high: 2, url: "u2" } };
  const s = await launched({ closes });
  s.clock.t = s.chainState.endTs * 1000 - 1_000;
  const again = setup({ storage: s.storage, closes, shared: s.shared });
  const c2 = await again.ctl;
  c2.load();
  s.clock.t = s.chainState.endTs * 1000 + 6_000;
  await c2.tick();
  assert.equal(c2.snapshot().run.kind, "settled");
  assert.equal(s.calls.resolve.length, 1);
});

test("Settles from the two 1-minute closes, resolves as the creator and claims", async () => {
  const closes = { coinbase: { close: 97_431.8, low: 1, high: 2, url: "u1" }, kraken: { close: 97_434.6, low: 1, high: 2, url: "u2" } };
  const s = await launched({ closes });
  s.clock.t = s.chainState.endTs * 1000 + 6_000;
  await s.c.tick();
  const snap = s.c.snapshot();
  assert.equal(snap.run.kind, "settled");
  assert.equal(snap.run.settlement.outcome, "YES");
  assert.deepEqual(s.calls.resolve, [[PDA, "yes"]]);
  assert.equal(s.calls.claimAll.length, 1);
  assert.equal(snap.run.creatorResult, -0.2);
});

test("Sources disagree by more than 0.2%: retry once after a minute, then hold, never resolve", async () => {
  const closes = { coinbase: { close: 97_431.8, low: 1, high: 2, url: "u1" }, kraken: { close: 97_640.1, low: 1, high: 2, url: "u2" } };
  const s = await launched({ closes });
  s.clock.t = s.chainState.endTs * 1000 + 6_000;
  await s.c.tick();
  assert.equal(s.c.snapshot().run.kind, "settling");
  s.clock.t += 30_000;
  await s.c.tick();
  assert.equal(s.calls.closes, 1, "no second fetch before the minute is up");
  s.clock.t += 31_000;
  await s.c.tick();
  const snap = s.c.snapshot();
  assert.equal(snap.run.kind, "settled-held");
  assert.match(snap.run.settlement.heldReason, /^Held\. Sources disagree/);
  assert.equal(s.calls.resolve.length, 0);
  assert.equal(s.calls.closes, 2);
});

test("settleCandles: edge cases", async () => {
  const { settleCandles } = await run();
  const c = (a, b) => ({ coinbase: { close: a }, kraken: { close: b } });
  assert.equal(settleCandles({ strike: 100, closes: c(100, 100) }).outcome, "YES");
  assert.equal(settleCandles({ strike: 100, closes: c(99.9, 99.95) }).outcome, "NO");
  assert.equal(settleCandles({ strike: 100, closes: c(100, 100.2) }).status, "resolved");
  assert.equal(settleCandles({ strike: 100, closes: c(100, 100.21) }).status, "held");
  assert.match(settleCandles({ strike: 100, closes: { coinbase: { close: 1 }, kraken: null } }).heldReason, /No closed 1-minute candle from Kraken/);
});

test("clampForm keeps the deposit at 4 mUSDC or less and the market at 7 minutes or more", async () => {
  const { clampForm } = await run();
  const f = clampForm({ strike: 97000, minutes: 5, deposit: 50 });
  assert.equal(f.minutes, 7);
  assert.equal(f.deposit, 4);
});

const setEndTs = (storage, endTs) => {
  const r = JSON.parse(storage.getItem("mercatrix.launch.v1"));
  r.endTs = endTs;
  storage.setItem("mercatrix.launch.v1", JSON.stringify(r));
};

test("candleStartMs is the first 1-minute candle that closes at or after the end time", async () => {
  const { candleStartMs } = await run();
  const base = Date.parse("2026-12-08T12:06:00Z") / 1000;
  assert.equal(candleStartMs(base + 58), Date.parse("2026-12-08T12:06:00Z"));
  assert.equal(candleStartMs(base + 30), Date.parse("2026-12-08T12:06:00Z"));
  assert.equal(candleStartMs(base), Date.parse("2026-12-08T12:05:00Z"));
});

test("An off-minute end time waits for the candle that closes after it and spends no retry", async () => {
  const closes = { coinbase: { close: 97_431.8, low: 1, high: 2, url: "u1" }, kraken: { close: 97_434.6, low: 1, high: 2, url: "u2" } };
  const s = await launched({ closes });
  const endTs = Date.parse("2026-12-08T14:06:58Z") / 1000;
  setEndTs(s.storage, endTs);
  s.clock.t = endTs * 1000 + 6_000;
  await s.c.tick();
  assert.equal(s.calls.closes, 0, "the 14:06 candle is not closed yet");
  s.clock.t = Date.parse("2026-12-08T14:07:06Z");
  await s.c.tick();
  assert.equal(s.calls.closes, 1);
  assert.equal(s.calls.closeArgs[0][0], Date.parse("2026-12-08T14:06:00Z"));
  assert.equal(s.c.snapshot().run.kind, "settled");
});

test("Two tabs that start at once make one market", async () => {
  const a = setup();
  const b = setup({ storage: a.storage, shared: a.shared });
  const [ca, cb] = [await a.ctl, await b.ctl];
  a.storage.setItem("mercatrix.burner.v1", "[]");
  ca.load(); cb.load();
  ca.setForm({ strike: 97_400, minutes: 7, deposit: 4 });
  cb.setForm({ strike: 97_400, minutes: 7, deposit: 4 });
  await Promise.all([ca.start(), cb.start()]);
  assert.equal(a.calls.createMarket.length, 1);
  assert.equal(JSON.parse(a.storage.getItem("mercatrix.launch.v1")).phase, "running");
  assert.equal(cb.snapshot().run.pda, PDA);
});

test("Two tabs ticking with keeping on make no more trades than one tab", async () => {
  const swaps = async (tabs) => {
    const a = await launched({ keep: true, minutes: 40 });
    const others = [];
    for (let i = 1; i < tabs; i++) {
      const o = setup({ storage: a.storage, shared: a.shared });
      const c = await o.ctl;
      c.load();
      others.push(c);
    }
    lowPool(a);
    a.clock.t += 16_000;
    await Promise.all([a.c, ...others].map((c) => c.tick()));
    return a.calls.swap.length;
  };
  const one = await swaps(1);
  assert.ok(one >= 1);
  assert.equal(await swaps(2), one);
});

test("A stop from another tab during a slow step is not lost", async () => {
  const a = await launched({ keep: true, minutes: 40 });
  const cb = await setup({ storage: a.storage, shared: a.shared }).ctl;
  cb.load();
  lowPool(a);
  a.clock.t += 16_000;
  let release;
  a.calls.swapGate = new Promise((r) => { release = r; });
  const tickA = a.c.tick();
  while (a.calls.swap.length === 0) await new Promise((r) => setImmediate(r));
  const stopB = cb.stop();
  await new Promise((r) => setImmediate(r));
  release();
  await Promise.all([tickA, stopB]);
  const trades = a.calls.swap.length;
  for (let i = 0; i < 3; i++) { a.clock.t += 16_000; await a.c.tick(); }
  assert.equal(JSON.parse(a.storage.getItem("mercatrix.launch.v1")).stopRequested, true);
  assert.equal(a.c.snapshot().run.controls.status, "Stopped by creator");
  assert.equal(a.calls.swap.length, trades);
});

test("A run that failed for a short burner reads the balance, and the retry view refreshes the fair preview", async () => {
  const s = setup();
  const c = await s.ctl;
  s.storage.setItem("mercatrix.burner.v1", "[]");
  c.load();
  c.setForm({ strike: 97_400, minutes: 7, deposit: 4 });
  s.chainState.usdc = 1_000_000;
  await c.start();
  assert.equal(c.snapshot().run.kind, "failed");
  assert.equal(c.snapshot().run.error, "usdc");
  await new Promise((r) => setImmediate(r));
  assert.equal(c.snapshot().wallet.usdc, 1_000_000);
  c.setForm({ deposit: 1 });
  assert.equal(c.snapshot().form.deposit, 1);
  await c.refreshFair();
  assert.equal(c.snapshot().preview.ok, true);
  assert.ok(c.snapshot().preview.F > 0);
});

test("While the market runs, the creator result is creatorValue at the fair price from the chain balances", async () => {
  const { creatorValue } = require("../src/accounting.cjs");
  const s = await launched();
  s.chainState.lp = { lpYes: 2_100_000, lpNo: 5_300_000 };
  s.clock.t += 20_000;
  await s.c.tick({ force: true });
  const run = s.c.snapshot().run;
  const want = creatorValue({ deposit: 4, lp: { yes: 2.1, no: 5.3 }, wallet: { yes: 0, no: 0 }, keeperUsdcNet: 0, feeShare: 0, yesPrice: run.fair.F }).total;
  assert.equal(run.liveResult, want);
  assert.ok(Math.abs(want - (2.1 * run.fair.F + 5.3 * (1 - run.fair.F) - 4)) < 1e-12);
});

test("No LP balances from the chain means no live result, not a made-up zero", async () => {
  const s = await launched();
  s.clock.t += 20_000;
  await s.c.tick({ force: true });
  assert.equal(s.c.snapshot().run.liveResult, null);
});

// A card trade from the second burner: the pool and the creator's LP claim change on chain, then the page tells the run.
function cardTrade(s, usdc = 5) {
  const nowS = Math.floor(s.clock.t / 1000);
  const before = curve.price(s.chainState.pool);
  const q = curve.quoteSwap({ ...s.chainState.pool, endTs: s.chainState.endTs }, "usdcToYes", usdc * 1e6, nowS);
  s.chainState.pool = { ...q.after, endTs: s.chainState.endTs };
  s.chainState.lp = { lpYes: Math.round(q.after.reserveYes), lpNo: Math.round(q.after.reserveNo) };
  return { side: "YES", usdc, before, after: q.priceAfter, signature: "7".repeat(88), atMs: s.clock.t };
}

test("A card trade shows at once: pool price, chart sample, trade log line and creator result, with no wait for the next poll", async () => {
  const s = await launched();
  s.chainState.lp = { lpYes: Math.round(s.chainState.pool.reserveYes), lpNo: Math.round(s.chainState.pool.reserveNo) };
  s.clock.t += 20_000;
  await s.c.tick({ force: true });
  const r0 = s.c.snapshot().run;
  s.clock.t += 2_000;
  const done = cardTrade(s);
  await s.c.noteTrade(done);
  const r = s.c.snapshot().run;
  assert.ok(Math.abs(r.poolPrice - done.after) < 1e-9, `pool ${r.poolPrice} want ${done.after}`);
  assert.equal(r.samples.at(-1).t, s.clock.t);
  assert.ok(Math.abs(r.samples.at(-1).p - done.after) < 1e-9);
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].by, "card");
  assert.equal(r.trades[0].signature, done.signature);
  assert.equal(r.trades[0].side, "YES");
  assert.equal(r.trades[0].usdcIn, 5);
  assert.notEqual(r.liveResult, r0.liveResult);
  assert.equal(s.calls.swap.length, 0);
  await s.c.noteTrade(done);
  assert.equal(s.c.snapshot().run.trades.length, 1);
});

test("A card trade for another market changes nothing", async () => {
  const s = await launched();
  const done = cardTrade(s);
  await s.c.noteTrade({ ...done, pda: "Other111111111111111111111111111111111111111" });
  assert.equal(s.c.snapshot().run.trades.length, 0);
});

test("A card trade that completes after the phase moved to settling is still recorded once", async () => {
  const s = await launched();
  const r = JSON.parse(s.storage.getItem("mercatrix.launch.v1"));
  r.phase = "settling";
  s.storage.setItem("mercatrix.launch.v1", JSON.stringify(r));
  const done = cardTrade(s);
  await s.c.noteTrade(done);
  await s.c.noteTrade(done);
  assert.equal(s.c.snapshot().run.trades.length, 1);
});

test("The run passes the keeper limits set from the budget, and a re-price never exceeds them", async () => {
  const s = setup();
  const c = await s.ctl;
  s.storage.setItem("mercatrix.burner.v1", "[]");
  c.load();
  s.chainState.usdc = 4_000_000;
  await c.readWallet();
  c.setForm({ strike: 97_400, minutes: 60, deposit: 3, keep: true, limits: { maxTrade: 2, maxLoss: 2, minEdge: 0.01 } });
  await c.start();
  const lim = c.snapshot().run.controls.limits;
  assert.equal(lim.maxLoss, 1_000_000);
  assert.equal(lim.maxTrade, 1_000_000);
  s.chainState.pool = curve.seedPool({ price: 0.2, depositRaw: 3e6, nowS: Math.floor(s.clock.t / 1000), endTs: s.chainState.endTs });
  s.clock.t += 16_000;
  await c.tick();
  assert.ok(s.calls.swap.length >= 1);
  for (const w of s.calls.swap) assert.ok(w.amountIn > 0 && w.amountIn <= 1_000_000, JSON.stringify(w));
});

test("A 30-minute keep-on launch uses the full 2 mUSDC budget of a fresh burner", async () => {
  const s = await launched({ keep: true, minutes: 30 });
  assert.equal(s.calls.createMarket[0].depositUsdc, 3);
  const r = s.c.snapshot().run;
  assert.equal(r.keep, true);
  assert.deepEqual([r.controls.limits.maxTrade, r.controls.limits.maxLoss], [1_000_000, 2_000_000]);
});

async function lowWallet({ usdc, deposit, keep, minutes }) {
  const s = setup();
  const c = await s.ctl;
  s.storage.setItem("mercatrix.burner.v1", "[]");
  c.load();
  s.chainState.usdc = usdc;
  await c.readWallet();
  c.setForm({ strike: 97_400, minutes, deposit, keep });
  await c.start();
  return { s, c };
}

test("Keep off with the wallet at the deposit starts with the default limits", async () => {
  const { s, c } = await lowWallet({ usdc: 4_000_000, deposit: 4, keep: false, minutes: 7 });
  assert.equal(s.calls.createMarket.length, 1);
  const lim = c.snapshot().run.controls.limits;
  assert.deepEqual([lim.maxTrade, lim.maxLoss], [1_000_000, 2_000_000]);
});

test("Keep on with under 1 mUSDC left after the deposit blocks Launch with a notice", async () => {
  const { s, c } = await lowWallet({ usdc: 3_000_000, deposit: 3, keep: true, minutes: 30 });
  assert.equal(s.calls.createMarket.length, 0);
  assert.equal(c.snapshot().run, null);
  assert.match(c.snapshot().notice, /Keeping needs at least 1 mUSDC left after the deposit/);
});

test("The keeper stops re-pricing once its cumulative spend reaches the budget", async () => {
  const s = setup();
  const c = await s.ctl;
  s.storage.setItem("mercatrix.burner.v1", "[]");
  c.load();
  s.chainState.usdc = 4_000_000;
  await c.readWallet();
  c.setForm({ strike: 97_400, minutes: 60, deposit: 3, keep: true, limits: { maxTrade: 0.4, maxLoss: 5, minEdge: 0.01 } });
  await c.start();
  for (let i = 0; i < 10; i++) {
    s.chainState.pool = curve.seedPool({ price: i % 2 ? 0.2 : 0.8, depositRaw: 3e6, nowS: Math.floor(s.clock.t / 1000), endTs: s.chainState.endTs });
    s.clock.t += 61_000;
    s.clock.drift = (i + 1) * 300;
    await c.tick();
  }
  const spent = s.calls.swap.filter((w) => w.direction.startsWith("usdc")).reduce((a, w) => a + w.amountIn, 0);
  assert.ok(spent >= 1_000_000, "budget reached");
  assert.ok(spent <= 1_000_000 + 400_000, `spent ${spent}`);
  assert.equal(c.snapshot().run.lastAction.reason, "Keeper budget used");
});

test("wallet step: faucet 402 then the sponsor top-up fills the wallet and says so", async () => {
  const calls = [];
  let st;
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push([url.includes("faucet") ? "faucet" : "sponsor", body]);
    if (url.includes("faucet")) return { status: 402, json: async () => ({}) };
    st.chainState.usdc = 5_000_000;
    return { status: 200, json: async () => ({ signature: SIG, musdc: 5 }) };
  };
  st = setup({ fetchFn, usdc: 0 });
  const c = await st.ctl;
  await c.getWallet();
  assert.deepEqual(calls.map((x) => x[0]), ["faucet", "sponsor"]);
  assert.deepEqual(calls[1][1], { pubkey: "BurnerKey", musdcOnly: true });
  const w = c.snapshot().wallet;
  assert.equal(w.status, "ready");
  assert.equal(w.notice, "pm-AMM's test faucet is down, so Mercatrix airdropped 5 test mUSDC.");
});

test("wallet step: faucet ok never calls the sponsor top-up", async () => {
  const urls = [];
  let st;
  const fetchFn = async (url) => { urls.push(url); st.chainState.usdc = 5_000_000; return { status: 200, json: async () => ({ signature: SIG }) }; };
  st = setup({ fetchFn, usdc: 0 });
  const c = await st.ctl;
  await c.getWallet();
  assert.equal(urls.length, 1);
  assert.equal(c.snapshot().wallet.notice ?? null, null);
});

test("wallet step: both failing is an error with the faucet kind, and a refusal is the topup kind", async () => {
  for (const [status, kind] of [[503, "faucet"], [409, "topup"], [429, "busy"]]) {
    const fetchFn = async (url) => ({ status: url.includes("faucet") ? 402 : status, json: async () => ({}) });
    const c = await setup({ fetchFn, usdc: 0 }).ctl;
    await c.getWallet();
    const w = c.snapshot().wallet;
    assert.equal(w.status, "error");
    assert.equal(w.error, kind);
  }
});

test("candle links open the one candle used: Coinbase start = end, Kraken since = the candle's own start, with its time to find", async () => {
  const { candleLinks } = await run();
  const startMs = Date.UTC(2026, 11, 9, 7, 30);
  const l = candleLinks(startMs);
  assert.equal(l.coinbase, "https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=2026-12-09T07:30:00Z&end=2026-12-09T07:30:00Z");
  assert.equal(l.kraken, `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=${startMs / 1000}`);
  assert.equal(l.time, startMs / 1000);
});

test("the Evidence run's saved fetch links map to the 10:33 candle the keeper checked", async () => {
  const C = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "candles.mjs")).href);
  const t = Date.UTC(2026, 11, 8, 10, 33);
  assert.equal(C.candleStartFromUrl("https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=2026-12-08T10:32:00Z&end=2026-12-08T10:35:00Z"), t);
  assert.equal(C.candleStartFromUrl("https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=1796725920"), t);
  assert.equal(C.candleLinks(t).coinbase, "https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=2026-12-08T10:33:00Z&end=2026-12-08T10:33:00Z");
  assert.equal(C.candleStartFromUrl("https://example.com/x"), null);
});

test("candle geometry: the strike joins the scale when near and is marked off the chart when far; no open draws a close tick", async () => {
  const C = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "candles.mjs")).href);
  const cb = { label: "Coinbase", low: 100, high: 110, open: 102, close: 108 };
  const near = C.candleGeometry({ candles: [cb], strike: 112 });
  assert.equal(near.strike.off, null);
  assert.ok(near.strike.y < near.candles[0].wick[0], "strike drawn above the high");
  assert.equal(near.candles[0].body.up, true);
  assert.ok(near.candles[0].body.top < near.candles[0].body.bottom);
  const far = C.candleGeometry({ candles: [cb], strike: 500 });
  assert.equal(far.strike.off, "above");
  assert.ok(far.hi < 500, "a far strike does not squash the candle");
  const old = C.candleGeometry({ candles: [{ label: "Kraken", low: 100, high: 110, close: 104 }] });
  assert.equal(old.candles[0].body, null);
  assert.ok(Number.isFinite(old.candles[0].tick));
  const ev = C.candleGeometry({ candles: [{ label: "Coinbase", low: 100, high: 110, mark: 105 }] });
  assert.ok(ev.candles[0].mark > ev.candles[0].wick[0] && ev.candles[0].mark < ev.candles[0].wick[1], "the average dot sits inside the line");
});

test("a missing open is fetched once from the candle's public data; Kraken older than 12 hours is not fetched", async () => {
  const C = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "candles.mjs")).href);
  const t = Date.UTC(2026, 11, 9, 9, 0), sec = t / 1000;
  const urls = []; let filled = 0;
  C.setOpenListener(() => { filled++; });
  const fetchFn = async (u) => { urls.push(u); return { json: async () => (u.includes("coinbase") ? [[sec, 1, 3, 2.5, 2.8, 9]] : { result: { XXBTZUSD: [[sec, "2.6", "3", "1", "2.7"]], last: sec } }) }; };
  assert.equal(C.openFor("coinbase", t, { nowMs: t + 120_000, fetchFn }), null, "nothing until the fetch lands");
  assert.equal(C.openFor("kraken", t, { nowMs: t + 120_000, fetchFn }), null);
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  assert.equal(C.openFor("coinbase", t, { nowMs: t + 120_000, fetchFn }), 2.5);
  assert.equal(C.openFor("kraken", t, { nowMs: t + 120_000, fetchFn }), 2.6);
  assert.equal(urls.length, 2, "one fetch per candle");
  assert.equal(filled, 2, "the page is asked to redraw");
  const old = t - 86_400_000;
  assert.equal(C.openFor("kraken", old, { nowMs: t, fetchFn }), null);
  assert.equal(urls.length, 2, "Kraken past 12 hours is not fetched");
});

test("the settlement chart ignores a fetched open outside the saved candle", async () => {
  const C = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "candles.mjs")).href);
  const x = { low: 97420, high: 97440 };
  assert.equal(C.fitOpen(97424.1, x), 97424.1);
  assert.equal(C.fitOpen(48034.72, x), undefined, "a different minute or market is not drawn");
  assert.equal(C.fitOpen(null, x), undefined);
});
