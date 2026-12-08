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

function setup({ row = ROW, sponsorMusdc, faucetStatus = 200, balances = [{ lamports: 0, usdc: 0 }], pools = [POOL, POOL, POOL], swap, sponsor = 200, faucet = { signature: GOOD_SIG }, fetchThrows = false, topup = 503, faucetThrows = false, faucetHangs = false, storage = memoryStorage() } = {}) {
  const calls = { topups: [], fetch: [], swap: [], steps: [], journal: null };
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
        readPools: async () => { const x = pools[Math.min(p++, pools.length - 1)]; if (x instanceof Error) throw x; return [x]; },
        swap: async (args) => { calls.swap.push(args); return swap ? swap(args) : { signature: GOOD_SIG, status: "confirmed", sent: true }; },
      };
    },
  };
  const fetchFn = async (url, init) => {
    calls.fetch.push(url.split("/").slice(-2).join("/"));
    if (fetchThrows) throw new Error("secret network text");
    const faucetCall = url.includes("faucet");
    if (faucetCall && faucetThrows) throw new Error("timeout");
    if (faucetCall && faucetHangs) return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("abort"))));
    const only = !faucetCall && JSON.parse(init.body).musdcOnly === true;
    if (only) calls.topups.push(JSON.parse(init.body));
    if (only) return { status: topup, json: async () => (topup === 200 ? { signature: GOOD_SIG, musdc: 5 } : { error: "sponsor empty" }) };
    return { status: faucetCall ? faucetStatus : sponsor, json: async () => (faucetCall ? faucet : sponsor === 200 ? { signature: GOOD_SIG, ...(sponsorMusdc ? { musdc: sponsorMusdc } : {}) } : { error: "sponsor empty" }) };
  };
  const reports = [];
  const deps = { loadBundle: async () => M, storage, fetchFn, origin: "http://x.test", sleep: async () => {} };
  const run = async (opts = {}) => (await flow()).runTrade({ row, nowMs: opts.nowMs ?? NOW, report: (t) => { reports.push(t); calls.steps.push(`${t.status}${t.step}`); }, deps });
  return { calls, reports, run, storage, last: () => reports[reports.length - 1] };
}

test("a fresh burner is funded, then buys NO with minOut at 0.99 of the click-time quote", async () => {
  const s = setup({ balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 0 }, { lamports: 50_000_000, usdc: 20_000_000 }] });
  await s.run();
  assert.deepEqual(s.calls.fetch, ["api/sponsor", "api/faucet"]);
  const [sw] = s.calls.swap;
  const quote = curve.quoteSwap(POOL, "usdcToNo", 5_000_000, NOW / 1000).out;
  assert.equal(sw.direction, "usdcToNo");
  assert.equal(sw.amountIn, 5_000_000);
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

const { ChainError } = require("../src/chain.cjs");

function realishSwap(getJournal, { sends = ["unknown"], resume = "unknown" } = {}) {
  const state = { sends: 0 };
  const swap = async (a) => {
    const j = getJournal();
    const prev = j.get(a.intentId);
    if (prev) {
      if (intents.FINAL.has(prev.status)) {
        if (prev.status === "confirmed") return { signature: prev.signature, status: "confirmed", sent: false };
        throw new ChainError("final", { signature: prev.signature, status: prev.status });
      }
      if (resume === "unknown") throw new ChainError("unresolved", { signature: prev.signature, status: prev.status });
      j.add(a.intentId, { status: resume });
      if (resume === "confirmed") return { signature: prev.signature, status: "confirmed", sent: false };
      throw new ChainError("final", { signature: prev.signature, status: resume });
    }
    const outcome = sends[Math.min(state.sends++, sends.length - 1)];
    const signature = String(state.sends).repeat(88).slice(0, 88);
    j.add(a.intentId, { status: "sent", signature, burner: "BurnerKey", pda: a.pda, direction: a.direction, amountIn: a.amountIn });
    if (outcome === "unknown") throw new ChainError("unknown", { signature, status: "sent" });
    j.add(a.intentId, { status: "confirmed" });
    return { signature, status: "confirmed", sent: true };
  };
  return { state, swap };
}
const FUNDED = [{ lamports: 50_000_000, usdc: 20_000_000 }];
const NEXT_BUCKET = NOW + 61_000;

test("unknown outcome then Try again in a later minute sends no second swap", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal);
  const first = setup({ balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  assert.deepEqual(first.last().error, { kind: "unknown", signature: "1".repeat(88) });
  const second = setup({ balances: FUNDED, storage: first.storage, swap: fake.swap });
  cur = second;
  await second.run({ nowMs: NEXT_BUCKET });
  assert.equal(fake.state.sends, 1);
  assert.equal(second.calls.swap[0].intentId, first.calls.swap[0].intentId);
  assert.equal(second.last().error.kind, "unknown");
  assert.equal(second.last().error.signature, "1".repeat(88));
});

test("a pending intent that confirms on resume finishes the trade without a new swap", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal, { resume: "confirmed" });
  const first = setup({ balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  const second = setup({ balances: FUNDED, storage: first.storage, swap: fake.swap });
  cur = second;
  await second.run({ nowMs: NEXT_BUCKET });
  assert.equal(fake.state.sends, 1);
  assert.equal(second.last().status, "done");
  assert.equal(second.last().done.signature, "1".repeat(88));
});

test("a pending intent that resolves failed lets a new attempt send", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal, { sends: ["unknown", "confirmed"], resume: "failed" });
  const first = setup({ balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  const second = setup({ balances: FUNDED, storage: first.storage, swap: fake.swap });
  cur = second;
  await second.run({ nowMs: NEXT_BUCKET });
  assert.equal(fake.state.sends, 2);
  assert.notEqual(second.calls.swap[1].intentId, first.calls.swap[0].intentId);
  assert.equal(second.last().status, "done");
});

test("the unknown state never says failed and links the pending signature", async () => {
  const { stepStates, STATE_WORD, ERROR_COPY } = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "trade.mjs")).href);
  const t = { status: "failed", step: 3, error: { kind: "unknown", signature: GOOD_SIG } };
  const states = stepStates(t);
  assert.ok(!states.includes("failed"));
  assert.ok(!STATE_WORD[states[2]].includes("failed"));
  assert.equal(ERROR_COPY.unknown, "Not confirmed yet. Check Solscan before you try again.");
});

test("a swap that ends sent and unknown is never labelled slippage, even when the pool moved", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal);
  const s = setup({ balances: FUNDED, pools: [POOL, POOL, MOVED], swap: fake.swap });
  cur = s;
  await s.run();
  assert.equal(s.last().error.kind, "unknown");
});

test("sponsor that sends mUSDC with the SOL skips the faucet", async () => {
  const s = setup({ sponsorMusdc: 10, balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 10_000_000 }] });
  await s.run();
  assert.deepEqual(s.calls.fetch, ["api/sponsor"]);
  assert.equal(s.calls.swap[0].amountIn, 5_000_000);
  assert.equal(s.last().status, "done");
});

test("sponsor mUSDC below the suggested size caps the trade at the balance and skips the faucet", async () => {
  const s = setup({ sponsorMusdc: 5, balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 5_000_000 }] });
  await s.run();
  assert.deepEqual(s.calls.fetch, ["api/sponsor"]);
  assert.equal(s.calls.swap[0].amountIn, 5_000_000);
  assert.equal(s.last().done.usdc, 5);
});

test("sponsor 409 with no mUSDC tries the faucet; both failing shows the faucet state", async () => {
  const ok = setup({ sponsor: 409, balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 0 }, { lamports: 50_000_000, usdc: 20_000_000 }] });
  await ok.run();
  assert.deepEqual(ok.calls.fetch, ["api/sponsor", "api/faucet"]);
  assert.equal(ok.last().status, "done");
  const bad = setup({ sponsor: 409, faucet: {}, balances: [{ lamports: 0, usdc: 0 }, { lamports: 50_000_000, usdc: 0 }] });
  await bad.run();
  assert.deepEqual(bad.last(), { status: "failed", step: 2, error: { kind: "faucet" } });
});

test("a balance between 1 mUSDC and the suggested size caps the trade; under 1 mUSDC stops", async () => {
  const cap = setup({ faucet: {}, balances: [{ lamports: 50_000_000, usdc: 4_000_000 }] });
  await cap.run();
  assert.equal(cap.calls.swap[0].amountIn, 4_000_000);
  assert.equal(cap.last().done.usdc, 4);
  const low = setup({ faucet: {}, balances: [{ lamports: 50_000_000, usdc: 500_000 }] });
  await low.run();
  assert.deepEqual(low.last().error, { kind: "faucet" });
  assert.equal(low.calls.swap.length, 0);
});

const row3 = (v) => ({ ...ROW, suggestedUsdc: { value: v } });

test("an unknown trade at 3 mUSDC is resumed by a click with a different amount in a later minute", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal, { resume: "confirmed" });
  const first = setup({ row: row3(3), balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  assert.equal(first.last().error.kind, "unknown");
  const second = setup({ row: row3(2.8), balances: FUNDED, storage: first.storage, swap: fake.swap });
  cur = second;
  await second.run({ nowMs: NEXT_BUCKET });
  assert.equal(fake.state.sends, 1);
  assert.equal(second.calls.swap.length, 1);
  assert.equal(second.calls.swap[0].intentId, first.calls.swap[0].intentId);
  assert.equal(second.calls.swap[0].amountIn, 3_000_000);
  assert.equal(second.last().status, "done");
  assert.equal(second.last().done.usdc, 3);
});

test("a network error while resuming a pending swap is unknown with the prior signature, not rpc", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal);
  const first = setup({ balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  const second = setup({ balances: FUNDED, storage: first.storage, swap: async () => { throw new Error("socket hang up"); } });
  await second.run({ nowMs: NEXT_BUCKET });
  assert.deepEqual(second.last().error, { kind: "unknown", signature: "1".repeat(88) });
});

test("a pool read that fails after a confirmed swap still reports done with no after price", async () => {
  const s = setup({ balances: FUNDED, pools: [POOL, POOL, new Error("rpc down")] });
  await s.run();
  assert.equal(s.last().status, "done");
  assert.equal(s.last().done.after, null);
  assert.equal(s.last().done.gapNow, null);
  assert.ok(s.last().done.signature);
  const { doneMessage } = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "trade.mjs")).href);
  assert.match(doneMessage(s.last().done), /price updates on the next scan/);
});

test("a landed first trade that spent the balance resumes to its result instead of the faucet state", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal, { resume: "confirmed" });
  const first = setup({ row: row3(3), balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  const second = setup({ row: row3(3), balances: [{ lamports: 50_000_000, usdc: 0 }], faucet: {}, storage: first.storage, swap: fake.swap });
  cur = second;
  await second.run({ nowMs: NEXT_BUCKET });
  assert.equal(second.last().status, "done");
  assert.equal(second.last().done.signature, "1".repeat(88));
});

test("a plain error after the swap was sent is unknown with its signature, not rpc", async () => {
  let cur;
  const swap = async (a) => {
    cur.calls.journal.add(a.intentId, { status: "sent", signature: GOOD_SIG, burner: "BurnerKey", pda: a.pda, direction: a.direction, amountIn: a.amountIn });
    throw new Error("getSignatureStatuses down");
  };
  const s = setup({ balances: FUNDED, swap });
  cur = s;
  await s.run();
  assert.deepEqual(s.last().error, { kind: "unknown", signature: GOOD_SIG });
});

test("a ChainError with no status while resuming is unknown, not a fresh send", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal);
  const first = setup({ balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  const second = setup({ balances: FUNDED, storage: first.storage, swap: async () => { throw new ChainError("validation"); } });
  await second.run({ nowMs: NEXT_BUCKET });
  assert.deepEqual(second.last().error, { kind: "unknown", signature: "1".repeat(88) });
  assert.equal(second.calls.swap.length, 1);
});

test("a second click in the same minute after a confirmed trade sends a new swap with a new intent id", async () => {
  let cur;
  const fake = realishSwap(() => cur.calls.journal, { sends: ["confirmed"] });
  const first = setup({ balances: FUNDED, swap: fake.swap });
  cur = first;
  await first.run();
  const second = setup({ balances: FUNDED, storage: first.storage, swap: fake.swap });
  cur = second;
  await second.run();
  assert.equal(fake.state.sends, 2);
  assert.notEqual(second.calls.swap[0].intentId, first.calls.swap[0].intentId);
  assert.equal(second.last().done.signature, "2".repeat(88));
});

const NOUSDC = { lamports: 50_000_000, usdc: 0 };
const FIVEU = { lamports: 50_000_000, usdc: 5_000_000 };

test("faucet 402 then the sponsor top-up pays and the trade continues", async () => {
  const s = setup({ faucetStatus: 402, faucet: { error: "x" }, topup: 200, balances: [NOUSDC, NOUSDC, FIVEU] });
  await s.run();
  assert.deepEqual(s.calls.fetch, ["api/faucet", "api/sponsor"]);
  assert.deepEqual(s.calls.topups, [{ pubkey: "BurnerKey", musdcOnly: true }]);
  assert.equal(s.calls.swap.length, 1);
  const t = s.last();
  assert.equal(t.status, "done");
  assert.equal(t.done.topup, true);
  const { doneMessage } = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "trade.mjs")).href);
  assert.match(doneMessage(t.done), /pm-AMM's test faucet is down, so Mercatrix airdropped 5 test mUSDC\./);
});

test("a faucet network error or a 200 without a signature also falls back to the sponsor", async () => {
  const a = setup({ faucetThrows: true, topup: 200, balances: [NOUSDC, NOUSDC, FIVEU] });
  await a.run();
  assert.deepEqual(a.calls.fetch, ["api/faucet", "api/sponsor"]);
  assert.equal(a.last().done.topup, true);
  const b = setup({ faucet: {}, topup: 200, balances: [NOUSDC, NOUSDC, FIVEU] });
  await b.run();
  assert.deepEqual(b.calls.fetch, ["api/faucet", "api/sponsor"]);
  assert.equal(b.last().status, "done");
});

test("a faucet that never answers is abandoned after 8 seconds", async () => {
  const s = setup({ faucetHangs: true, topup: 200, balances: [NOUSDC, NOUSDC, FIVEU] });
  const orig = globalThis.setTimeout;
  const delays = [];
  globalThis.setTimeout = (fn, ms, ...r) => { delays.push(ms); return orig(fn, ms === 8000 ? 1 : ms, ...r); };
  try { await s.run(); } finally { globalThis.setTimeout = orig; }
  assert.ok(delays.includes(8000));
  assert.deepEqual(s.calls.fetch, ["api/faucet", "api/sponsor"]);
  assert.equal(s.last().status, "done");
});

test("a faucet that works never calls the sponsor top-up", async () => {
  const s = setup({ balances: [NOUSDC, { lamports: 50_000_000, usdc: 20_000_000 }] });
  await s.run();
  assert.deepEqual(s.calls.fetch, ["api/faucet"]);
  assert.equal(s.last().done.topup, undefined);
});

test("faucet and sponsor both failing says so and trades nothing", async () => {
  const s = setup({ faucetStatus: 402, faucet: {}, topup: 503, balances: [NOUSDC] });
  await s.run();
  assert.deepEqual(s.last(), { status: "failed", step: 2, error: { kind: "faucet" } });
  assert.equal(s.calls.swap.length, 0);
  const { ERROR_COPY } = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "trade.mjs")).href);
  assert.equal(ERROR_COPY.faucet, "pm-AMM's test faucet is down and our test-token airdrop is empty. Nothing traded.");
});

test("a sponsor that refuses a second top-up gets its own message", async () => {
  const s = setup({ faucetStatus: 402, faucet: {}, topup: 409, balances: [NOUSDC] });
  await s.run();
  assert.deepEqual(s.last().error, { kind: "topup" });
  assert.equal(s.calls.swap.length, 0);
  const { ERROR_COPY } = await import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "trade.mjs")).href);
  assert.match(ERROR_COPY.topup, /already got its 5 test mUSDC from Mercatrix\. Nothing traded\. Open the page in a private window for a fresh wallet\.$/);
  assert.doesNotMatch(ERROR_COPY.topup, /try again/i);
});

test("a sponsor at its limit says busy, not that the wallet was funded", async () => {
  const s = setup({ faucetStatus: 402, faucet: {}, topup: 429, balances: [NOUSDC] });
  await s.run();
  assert.deepEqual(s.last().error, { kind: "busy" });
  assert.equal(s.calls.swap.length, 0);
});
