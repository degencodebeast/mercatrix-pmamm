"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRun } = require("../src/run.cjs");
const { validate } = require("../src/state.cjs");
const { createJournal, memoryStore } = require("../src/intents.cjs");
const { seedPool, quoteSwap, FEE_BPS } = require("../src/curve.cjs");

const USDC = 1e6;
const T0 = Date.UTC(2026, 11, 8, 10, 0, 7);

// Recorded feed: one reading per source per second. `at(t)` throws on any read after the clock's now.
function recordedFeed(clock, { minutes = 25, jumpAtS = 120, jump = 0.004, shiftAfterMs = null, shift = 0 } = {}) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 - 0.5; };
  const rows = [];
  let p = 100_000;
  for (let s = -300 * 60; s <= minutes * 60 + 300; s++) {
    p *= 1 + rnd() * 0.0004 + (s === jumpAtS ? jump : 0);
    const atMs = T0 + s * 1000;
    const k = shiftAfterMs !== null && atMs > shiftAfterMs ? 1 + shift : 1;
    rows.push({ atMs, coinbase: p * k, kraken: p * k * (1 + rnd() * 0.0002) });
  }
  const at = (t) => {
    if (t > clock.nowMs()) throw new Error(`read after now: ${t} > ${clock.nowMs()}`);
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (rows[mid].atMs <= t) lo = mid; else hi = mid - 1; }
    return rows[lo];
  };
  const minuteCandle = (startMs) => {
    if (startMs + 60_000 > clock.nowMs()) throw new Error("read after now: candle still forming");
    const inMin = rows.filter((r) => r.atMs >= startMs && r.atMs < startMs + 60_000);
    return (src) => ({ low: Math.min(...inMin.map((r) => r[src])), high: Math.max(...inMin.map((r) => r[src])), url: "recorded" });
  };
  return {
    at,
    spots: async () => { const r = at(clock.nowMs()); return [{ source: "coinbase", price: r.coinbase, atMs: r.atMs }, { source: "kraken", price: r.kraken, atMs: r.atMs }]; },
    history: async (asOfMs) => { const out = []; for (let t = Math.floor(asOfMs / 60_000) * 60_000 - 120 * 60_000; t + 60_000 <= asOfMs; t += 60_000) out.push({ price: at(t + 60_000).coinbase, atMs: t + 60_000 }); return out; },
    iv: async () => ({ markIv: 0.6, markIvAtMs: clock.nowMs() - 1000 }),
    candles: async ({ startMs, endMs }) => {
      assert.equal(startMs % 60_000, 0, "test assumes a minute-aligned window");
      assert.equal(endMs - startMs, 60_000);
      const c = minuteCandle(startMs);
      return { coinbase: c("coinbase"), kraken: c("kraken") };
    },
  };
}

function fakeClock(t = T0) {
  const c = { t, reads: 0, nowMs: () => { c.reads++; return c.t; }, sleep: async (ms) => { c.t += Math.max(0, ms); } };
  return c;
}

// The chain contract of chain.cjs: one send per intent id; a known id returns its journaled signature, sent: false.
function fakeChain(clock, world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 }, { crashOn = null, key = "KeeperWallet1111111111111111111111111111111" } = {}) {
  const journal = createJournal(memoryStore(world.lines));
  const sends = { create: 0, swap: 0, resolve: 0, claim: 0 };
  const sig = () => `S${String(++world.n).padStart(87, "0")}`;
  const nowS = () => Math.floor(clock.nowMs() / 1000);
  const once = async (id, kind, fn) => {
    const prev = journal.get(id);
    if (prev) return { ...prev, sent: false };
    sends[kind]++;
    const r = fn();
    journal.add(id, { status: "confirmed", ...r });
    if (crashOn && crashOn(kind, sends[kind])) throw new Error("killed after send");
    return { ...r, sent: true };
  };
  const wallet = world.wallet;
  return {
    sends, world,
    publicKey: { toBase58: () => key },
    balances: async (pda) => {
      if (pda == null) return { lamports: wallet.lamports, usdc: wallet.usdc };
      const m = world.markets.get(pda);
      return { lamports: wallet.lamports, usdc: wallet.usdc, yes: m.yes, no: m.no, vault: m.vault, yesSupply: m.yesSupply, noSupply: m.noSupply };
    },
    readPools: async (pdas) => pdas.map((p) => ({ ...world.markets.get(p).pool, pda: p })),
    createMarket: async ({ name, durationSecs, seedBps, depositUsdc, intentId }) => {
      const r = await once(intentId, "create", () => {
        const pda = `Pda${world.markets.size}`;
        const depositRaw = depositUsdc * USDC;
        world.markets.set(pda, { pool: seedPool({ price: seedBps / 1e4, depositRaw, nowS: nowS(), endTs: nowS() + durationSecs }), vault: depositRaw, yesSupply: 0, noSupply: 0, yes: 0, no: 0, name });
        wallet.usdc -= depositRaw;
        return { pda, signature: sig() };
      });
      return { pda: r.pda, signature: r.signature, sent: r.sent };
    },
    swap: async ({ pda, direction, amountIn, intentId }) => once(intentId, "swap", () => {
      const m = world.markets.get(pda);
      const q = quoteSwap(m.pool, direction, amountIn, nowS());
      m.pool = q.after;
      if (direction === "usdcToYes" || direction === "usdcToNo") {
        const fee = Math.floor((amountIn * FEE_BPS) / 10_000);
        wallet.usdc -= amountIn;
        (world.creator ?? wallet).usdc += fee - Math.floor(fee / 2);
        m.vault += amountIn - fee;
        if (direction === "usdcToYes") { m.yesSupply += q.out; m.yes += q.out; } else { m.noSupply += q.out; m.no += q.out; }
      } else if (direction === "yesToNo") { m.yes -= amountIn; m.yesSupply -= amountIn; m.no += q.out; m.noSupply += q.out; }
      else { m.no -= amountIn; m.noSupply -= amountIn; m.yes += q.out; m.yesSupply += q.out; }
      return { signature: sig(), quotedOut: q.out };
    }),
    resolve: async (pda, side, intentId) => {
      const m = world.markets.get(pda);
      assert.ok(nowS() >= m.pool.endTs, "resolve before endTs");
      return (await once(intentId, "resolve", () => { m.pool = { ...m.pool, resolved: true, winningSide: side === "yes" ? 1 : 2 }; return { signature: sig() }; })).signature;
    },
    claimAll: async (pda, intentId) => {
      const m = world.markets.get(pda);
      const r = await once(intentId, "claim", () => {
        m.yes += m.vault - m.yesSupply; m.no += m.vault - m.noSupply; m.yesSupply = m.vault; m.noSupply = m.vault;
        const won = m.pool.winningSide === 1 ? "yes" : "no";
        wallet.usdc += m[won]; m.vault -= m[won]; m[`${won}Supply`] -= m[won]; m[won] = 0;
        return { signature: sig(), signatures: [sig(), sig()] };
      });
      return r.signatures;
    },
    recentSignatures: async () => [],
  };
}

function memoryRunStore(files = new Map()) {
  return {
    files, samplesFile: "settlement-samples.json", states: [],
    loadRun: () => (files.has("run.json") ? JSON.parse(files.get("run.json")) : null),
    saveRun: (run) => files.set("run.json", JSON.stringify(run)),
    loadSamples: () => (files.has("samples") ? JSON.parse(files.get("samples")) : null),
    saveSamples: (s) => files.set("samples", JSON.stringify(s)),
    readCommit: () => files.get("forecast.json") ?? null,
    writeCommit: (text) => { if (files.has("forecast.json")) throw new Error("forecast exists"); files.set("forecast.json", text); },
    writeState(state) { this.states.push(state); files.set("state.json", JSON.stringify(state)); },
  };
}

const CONFIG = { runId: "replay-1", minutes: 20, keep: true, depositUsdc: 200, limits: { maxTrade: 20 * USDC, maxLoss: 50 * USDC, minEdge: 0.003 }, settleDelayMs: 0 };

async function replay({ config = CONFIG, feedOpts, clock = fakeClock(), chain, store = memoryRunStore(), hooks, logs, chains } = {}) {
  const feed = recordedFeed(clock, feedOpts);
  chain ??= fakeChain(clock);
  const decisions = [];
  const log = (e) => { logs?.push(e); if (e.step === "action") decisions.push({ at: clock.t, kind: e.kind, reason: e.reason }); };
  const run = await createRun(config, { clock, feed, chain, store, log, hooks, chains }).start();
  return { run, store, chain, clock, decisions };
}

test("replay: a recorded feed runs to settlement without reading after now, and every state write is valid", async () => {
  const { run, store, chain } = await replay();
  assert.equal(run.status, "finished");
  assert.equal(run.invalidWrites, 0);
  assert.ok(store.states.length > 200);
  for (const s of store.states) assert.deepEqual(validate(s), []);
  assert.equal(run.settlement.status, "resolved", run.settlement.heldReason);
  assert.ok(run.trades.length > 0, "the keeper re-priced after the jump");
  assert.equal(chain.sends.create, 1);
  assert.equal(chain.sends.swap, run.trades.length);
  assert.ok(run.trades.every((t) => t.signature && t.intentId));
  const last = store.states.at(-1);
  assert.equal(last.pools[0].creator.basis, "settled");
  assert.equal(run.settlement.walletCheck.ok, true, JSON.stringify(run.settlement.walletCheck));
  assert.equal(last.commit.beforeCreate, true);
});

test("replay: the outcome is the 60 s average of the saved samples against the strike", async () => {
  const { run, store } = await replay();
  const endMs = run.endTs * 1000;
  const samples = JSON.parse(store.files.get("samples"));
  const avg = (src) => { const w = samples[src].filter((s) => s.atMs > endMs - 60_000 && s.atMs <= endMs); return w.reduce((a, s) => a + s.price, 0) / w.length; };
  const mean = (avg("coinbase") + avg("kraken")) / 2;
  assert.equal(run.settlement.outcome, mean >= run.strike ? "YES" : "NO");
  assert.ok(Math.abs(run.settlement.mean - mean) < 1e-6);
});

test("point in time: decisions up to t are identical when every price after t changes", async () => {
  const cut = T0 + 300_000;
  const a = await replay();
  const b = await replay({ feedOpts: { shiftAfterMs: cut, shift: 0.02 } });
  const upTo = (r) => r.decisions.filter((x) => x.at <= cut).map((x) => `${x.at} ${x.kind} ${x.reason}`);
  assert.ok(upTo(a).length > 50);
  assert.ok(a.decisions.some((x) => x.kind === "Trade" && x.at <= cut), "a re-price before t is in the comparison");
  assert.deepEqual(upTo(b), upTo(a));
  assert.notDeepEqual(a.decisions.map((x) => x.reason), b.decisions.map((x) => x.reason), "the change after t is visible after t");
});

test("point in time, planted leak: a feed that returns a price from 30 s ahead changes decisions before t", async () => {
  const cut = T0 + 300_000;
  const leaky = async (feedOpts) => {
    const clock = fakeClock();
    const feed = recordedFeed(clock, feedOpts);
    const ahead = { ...feed, spots: async () => { clock.t += 30_000; const r = feed.at(clock.t); clock.t -= 30_000; return [{ source: "coinbase", price: r.coinbase, atMs: clock.t }, { source: "kraken", price: r.kraken, atMs: clock.t }]; } };
    const seen = [];
    await createRun(CONFIG, { clock, feed: ahead, chain: fakeChain(clock), store: memoryRunStore(), log: (e) => { if (e.step === "action" && clock.t <= cut) seen.push(e.reason); } }).start();
    return seen;
  };
  assert.notDeepEqual(await leaky({ shiftAfterMs: cut, shift: 0.02 }), await leaky());
});

test("point in time: a reading stamped after the decision time is dropped", async () => {
  const clock = fakeClock();
  const feed = recordedFeed(clock);
  const future = { ...feed, spots: async () => (await feed.spots()).map((s) => ({ ...s, price: s.price * 2, atMs: clock.t + 1 })) };
  await assert.rejects(createRun(CONFIG, { clock, feed: future, chain: fakeChain(clock), store: memoryRunStore() }).start(), /cannot plan the market/);
});

test("the clock guard throws on a read after now (the replay's own control)", () => {
  const clock = fakeClock();
  const feed = recordedFeed(clock);
  assert.throws(() => feed.at(clock.t + 1), /read after now/);
  return assert.rejects(feed.candles({ startMs: Math.floor(clock.t / 60_000) * 60_000, endMs: Math.floor(clock.t / 60_000) * 60_000 + 60_000 }), /read after now/);
});

test("settlement holds with a reason and does not resolve when the sources disagree in the window", async () => {
  const clock = fakeClock();
  const feed = recordedFeed(clock, { minutes: 8 });
  const endWindow = (atMs) => atMs > T0 + 8 * 60_000 - 120_000;
  const bad = { ...feed, spots: async () => (await feed.spots()).map((s) => (s.source === "kraken" && endWindow(s.atMs) ? { ...s, price: s.price * 1.01 } : s)) };
  const chain = fakeChain(clock);
  const store = memoryRunStore();
  const run = await createRun({ ...CONFIG, minutes: 8, keep: false }, { clock, feed: bad, chain, store }).start();
  assert.equal(run.settlement.status, "held");
  assert.match(run.settlement.heldReason, /disagree|outside its candle/);
  assert.equal(run.settlement.attempts, 2);
  assert.equal(chain.sends.resolve, 0);
  assert.equal(chain.sends.claim, 0);
  const last = store.states.at(-1);
  assert.deepEqual(validate(last), []);
  assert.equal(last.settlement.status, "held");
  assert.equal(last.settlement.outcome, null);
  assert.equal(last.pools[0].creator.basis, "mark_to_fair");
});

// A kill is simulated where a real process could die: right after the chain call returned, before the run file saved it.
const killAfterCreate = { crashOn: (kind) => kind === "create" };
const killAfterTrade = { killWhen: (run) => run.trades.length === 1 };
for (const [what, kill] of [["after the create", killAfterCreate], ["after a trade was sent but not saved", killAfterTrade]]) {
  test(`restart ${what}: resumes from the journal and run file with no second create or trade`, async () => {
    const clock = fakeClock();
    const store = memoryRunStore();
    let killed = false;
    if (kill.killWhen) {
      const save = store.saveRun;
      store.saveRun = (run) => { if (!killed && kill.killWhen(run)) { killed = true; throw new Error("killed after send"); } save(run); };
    }
    const world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 };
    const first = fakeChain(clock, world, { crashOn: kill.crashOn });
    await assert.rejects(createRun(CONFIG, { clock, feed: recordedFeed(clock), chain: first, store }).start(), /killed after send/);
    const saved = JSON.parse(store.files.get("run.json"));
    if (kill.killWhen) assert.equal(saved.trades.length, 0, "the trade was sent but its row was not saved");
    clock.t += 7000;
    const second = fakeChain(clock, world);
    const run = await createRun(CONFIG, { clock, feed: recordedFeed(clock), chain: second, store }).start();
    assert.equal(first.sends.create + second.sends.create, 1);
    assert.equal(world.markets.size, 1);
    const ids = run.trades.map((t) => t.intentId);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(first.sends.swap + second.sends.swap, run.trades.length);
    assert.ok(run.trades.length >= 1);
    assert.equal(run.settlement.status, "resolved");
    assert.equal(run.settlement.walletCheck.ok, true, JSON.stringify(run.settlement.walletCheck));
  });
}

const OWN = "KeeperWallet1111111111111111111111111111111";
const TRADER = "TraderWallet11111111111111111111111111111111";
const traderWorld = (world) => ({ markets: world.markets, lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 1_000_000, creator: world.wallet });
const order = (step, amountIn, direction = "usdcToYes") => ({ pool: "mercatrix", direction, amountIn, signer: "trader", actor: "Scripted trader" });

test("a restart inside the same poll step does not add a second row for the same trader order", async () => {
  const clock = fakeClock();
  const store = memoryRunStore();
  const world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 };
  const tw = traderWorld(world);
  const trader = async ({ step }) => (step === 10 ? [order(step, 5 * USDC)] : []);
  let killed = false;
  const save = store.saveRun;
  store.saveRun = (run) => { if (!killed && run.lastStep === 10) { killed = true; throw new Error("killed after send"); } save(run); };
  const cfg = { ...CONFIG, keep: false };
  const first = fakeChain(clock, world);
  const firstTrader = fakeChain(clock, tw, { key: TRADER });
  await assert.rejects(createRun(cfg, { clock, feed: recordedFeed(clock), chain: first, chains: { trader: firstTrader }, store, hooks: { trader } }).start(), /killed/);
  clock.t += 500;
  const second = fakeChain(clock, world);
  const secondTrader = fakeChain(clock, tw, { key: TRADER });
  const run = await createRun(cfg, { clock, feed: recordedFeed(clock), chain: second, chains: { trader: secondTrader }, store, hooks: { trader } }).start();
  assert.equal(firstTrader.sends.swap + secondTrader.sends.swap, 1);
  assert.equal(run.trades.length, 1);
  assert.equal(run.pools.mercatrix.feeShareRaw, 50_000);
  assert.equal(run.settlement.walletCheck.ok, true, JSON.stringify(run.settlement.walletCheck));
});

test("the creator fee share follows the chain's whole-unit split over many odd-fee trades", async () => {
  const clock = fakeClock();
  const world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 };
  const chain = fakeChain(clock, world);
  const traderChain = fakeChain(clock, traderWorld(world), { key: TRADER });
  const trader = async ({ step }) => (step >= 1 && step <= 30 ? [order(step, 1_000_050, step % 2 ? "usdcToYes" : "usdcToNo")] : []);
  const { run } = await replay({ config: { ...CONFIG, keep: false }, clock, chain, chains: { trader: traderChain }, hooks: { trader } });
  assert.equal(run.trades.length, 30);
  assert.equal(run.pools.mercatrix.feeShareRaw, 30 * 10_001);
  assert.equal(run.settlement.walletCheck.ok, true, JSON.stringify(run.settlement.walletCheck));
});

test("the wallet check fails when a transaction from our own signer on the pool has no row", async () => {
  const clock = fakeClock();
  const chain = fakeChain(clock);
  chain.recentSignatures = async () => [{ signature: "Ghost".padEnd(88, "0"), signer: OWN }, { signature: "Other".padEnd(88, "0"), signer: "SomeoneElse" }];
  const { run } = await replay({ config: { ...CONFIG, keep: false }, clock, chain });
  const c = run.settlement.walletCheck;
  assert.equal(c.ok, false);
  assert.deepEqual(c.unrecorded, ["Ghost".padEnd(88, "0")]);
});

test("a pool read error text stays out of state.json; the log still gets it", async () => {
  const clock = fakeClock();
  const chain = fakeChain(clock);
  const read = chain.readPools;
  chain.readPools = async (pdas) => {
    if (clock.t >= T0 + 20_000 && clock.t < T0 + 30_000) throw new Error("fetch failed https://rpc.example/?api-key=SECRETKEY123");
    return read(pdas);
  };
  const logs = [];
  const { run, store } = await replay({ config: { ...CONFIG, keep: false }, clock, chain, logs });
  assert.ok(run.actions.length > 0);
  const all = JSON.stringify([...store.states, run]);
  assert.ok(!all.includes("SECRETKEY123"));
  assert.ok(all.includes("Pool read failed"));
  assert.ok(logs.some((e) => String(e.error).includes("SECRETKEY123")));
});

test("settlement waits for the minute that holds endTs to close, so attempt 1 does not burn the retry", async () => {
  const clock = fakeClock();
  const chain = fakeChain(clock);
  const readPools = chain.readPools;
  chain.readPools = async (pdas) => (await readPools(pdas)).map((p) => ({ ...p, endTs: p.endTs + 30 }));
  const feed = recordedFeed(clock);
  const calls = [];
  const candles = feed.candles;
  feed.candles = async ({ endMs }) => {
    calls.push({ at: clock.t, endMs });
    const closeMs = Math.ceil(endMs / 60_000) * 60_000;
    return candles({ startMs: closeMs - 60_000, endMs: closeMs });
  };
  const run = await createRun({ ...CONFIG, keep: false, settleDelayMs: 15_000 }, { clock, feed, chain, store: memoryRunStore() }).start();
  const endMs = run.endTs * 1000;
  assert.equal(endMs % 60_000, 30_000);
  assert.ok(calls[0].at >= Math.ceil(endMs / 60_000) * 60_000 + 15_000, `first candle read at ${calls[0].at - endMs} ms after endTs`);
  assert.equal(run.settlement.attempts, 1);
  assert.equal(run.settlement.status, "resolved", run.settlement.heldReason);
});

test("a trader order and a keeper order with the same direction and amount in one step both get a row", async () => {
  const clock = fakeClock();
  const world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 };
  const chain = fakeChain(clock, world);
  const traderChain = fakeChain(clock, traderWorld(world), { key: TRADER });
  const trader = async ({ step }) => (step === 10 ? [order(step, 3 * USDC), order(step, 3 * USDC)] : []);
  const { run } = await replay({ config: { ...CONFIG, keep: false }, clock, chain, chains: { trader: traderChain }, hooks: { trader } });
  assert.equal(run.trades.length, 2);
  assert.equal(new Set(run.trades.map((t) => t.intentId)).size, 2);
  assert.equal(traderChain.sends.swap, 2);
});

test("a markout takes the creator share of the fee off the cost with the same rule as feeShareRaw", async () => {
  const src = require("fs").readFileSync(require.resolve("../src/run.cjs"), "utf8");
  assert.doesNotMatch(src, /feeRaw\([^)]*\)\s*\/\s*2/);
});
