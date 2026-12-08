"use strict";
// Seeded property test of one-tap trade retry sequences.
// Replay one failing sequence: SEED=<printed seed> SEQS=1 node --test test/pmamm-tradeflow.prop.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { Keypair, PublicKey, SystemProgram, Transaction } = require("@solana/web3.js");
const { utils } = require("@anchor-lang/core");
const curve = require("../src/curve.cjs");
const intents = require("../src/intents.cjs");
const { createChain, keypairSigner, DEVNET_GENESIS } = require("../src/chain.cjs");
const { createIntentStore, withSendLock } = require("../src/browser/journal.cjs");

const dash = (f) => import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", f)).href);

const SEQUENCES = Number(process.env.SEQS || 300);
const MASTER_SEED = process.env.SEED !== undefined ? Number(process.env.SEED) >>> 0 : 20261208; // fixed so npm test is repeatable; set SEED to explore new sequences
const POOL = { reserveYes: 30_000_000, reserveNo: 20_000_000, lZero: 90_000, endTs: 2_000_000_000, lastAccrualTs: 1_999_999_000, winningSide: 0 };
const END_TS = 2_000_000_000;
const T0 = (END_TS - 3600) * 1000;
const BUCKET_MS = 60_000;
const LAST_VALID_SPAN = 150;
const EXPIRY_MARGIN = 32;
const UNRESOLVED = new Set(["signed", "sent"]);

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const makeRand = (seed) => {
  const next = mulberry32(seed);
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)] };
};

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function makeLocks() {
  const names = new Map();
  return {
    request(name, opts, cb) {
      if (!names.has(name)) names.set(name, { held: false, waiters: [] });
      const s = names.get(name);
      const grant = () => {
        s.held = true;
        return Promise.resolve().then(() => cb({ name })).finally(() => { s.held = false; const w = s.waiters.shift(); if (w) w(); });
      };
      if (!s.held) return grant();
      if (opts.ifAvailable) return Promise.resolve(cb(null));
      return new Promise((res) => s.waiters.push(() => res(grant())));
    },
  };
}

function makeWorld(seed) {
  const rand = makeRand(seed);
  const world = {
    rand, height: 1000, nowMs: T0, stepNo: 0, txs: [], violations: [], trace: [], locks: makeLocks(), runs: 0,
    storages: [], markets: [], sugg: new Map(), counter: 0,
    resolved: (tx) => tx.state === "confirmed" || world.height > tx.lastValid,
    tick() {
      world.stepNo++;
      for (const tx of world.txs) {
        if (tx.state !== "pending" || world.stepNo < tx.matureAt) continue;
        if (tx.fate === "late") tx.state = world.height > tx.lastValid ? "expired" : "confirmed";
        else if (tx.fate === "dropped") { world.height = Math.max(world.height, tx.lastValid + EXPIRY_MARGIN + 8); tx.state = "expired"; }
      }
    },
  };
  const burners = rand.int(1, 2);
  for (let i = 0; i < burners; i++) world.storages.push(memoryStorage());
  const markets = rand.int(1, 3);
  for (let i = 0; i < markets; i++) {
    const pda = Keypair.fromSeed(Uint8Array.from({ length: 32 }, () => rand.int(0, 255))).publicKey.toBase58();
    world.markets.push(pda);
    world.sugg.set(pda, rand.pick([1.2, 2.8, 3, 5, 7.5, 10]));
  }
  return world;
}

const burnerOf = (world, storage) => {
  let seed = storage.getItem("burner.seed");
  if (!seed) { seed = Array.from({ length: 32 }, () => world.rand.int(0, 255)).join(","); storage.setItem("burner.seed", seed); }
  return Keypair.fromSeed(Uint8Array.from(seed.split(",").map(Number)));
};

const journalOf = (storage) => intents.createJournal(createIntentStore(storage));
const tripleOf = (burner, pda, direction) => `${burner}|${pda}|${direction}`;
const DIRECTION = { YES: "usdcToYes", NO: "usdcToNo" };

function makeConnection(world, run) {
  const lastValids = new Map();
  const conn = {
    rpcEndpoint: "https://x.test/api/rpc",
    ctx: null,
    getGenesisHash: async () => DEVNET_GENESIS,
    getLatestBlockhash: async () => {
      const blockhash = PublicKey.unique().toBase58();
      const lastValidBlockHeight = world.height + LAST_VALID_SPAN;
      lastValids.set(blockhash, lastValidBlockHeight);
      return { blockhash, lastValidBlockHeight };
    },
    getBlockHeight: async () => world.height,
    sendRawTransaction: async (wire) => {
      const parsed = Transaction.from(wire);
      const signature = utils.bytes.bs58.encode(parsed.signature);
      const c = conn.ctx;
      const triple = tripleOf(c.burner, c.pda, c.direction);
      const prior = world.txs.filter((t) => t.triple === triple && !world.resolved(t));
      if (prior.length) world.violations.push(`(a) double send: ${signature.slice(0, 8)} sent for ${triple.slice(0, 20)} while ${prior.map((t) => t.signature.slice(0, 8) + ":" + t.state).join(",")} unresolved`);
      const { plan } = run;
      const tx = { signature, triple, intentId: c.intentId, amountIn: c.amountIn, runNo: run.no, lastValid: lastValids.get(parsed.recentBlockhash), state: "confirmed", fate: null, matureAt: Infinity };
      if (plan.kind === "unknown" || plan.kind === "late") {
        tx.state = "pending";
        tx.fate = plan.kind === "late" ? "late" : plan.fate;
        tx.matureAt = tx.fate === "stuck" ? Infinity : world.stepNo + 1 + world.rand.int(0, 2);
        tx.throwLookup = plan.lookupThrows;
      }
      world.txs.push(tx);
      run.sent.push(tx);
      if (plan.sendThrows && tx.state === "pending") throw new Error("send timed out");
      return signature;
    },
    getSignatureStatuses: async ([signature]) => {
      const tx = world.txs.find((t) => t.signature === signature);
      if (tx && tx.throwLookup && tx.runNo === run.no) throw new Error("status lookup down");
      return { value: [tx && tx.state === "confirmed" ? { confirmationStatus: "confirmed", err: null } : null] };
    },
  };
  return conn;
}

function makeBundle(world, run, page) {
  const M = {
    curve, intents, createIntentStore,
    withSendLock: (owner, fn) => withSendLock(owner, fn, world.locks),
    loadOrCreateBurner: (storage) => burnerOf(world, storage),
    keypairSigner: (kp) => {
      const real = keypairSigner(kp);
      return { ...real, signTransaction: async (tx) => { if (run.plan.kind === "failSign") throw new Error("wallet refused to sign"); return real.signTransaction(tx); } };
    },
    createConnection: () => makeConnection(world, run),
    createChain: ({ connection, signer, journal }) => {
      const address = signer.publicKey.toBase58();
      const client = {
        send: {
          swap: async (pda, direction, amountIn) => {
            const ix = SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: signer.publicKey, lamports: ++world.counter });
            return client.sendIxs([ix]);
          },
        },
      };
      const real = createChain({ connection, signer, journal, client, nowS: () => Math.floor(run.nowMs / 1000), sleep: async () => {} });
      return {
        publicKey: signer.publicKey,
        balances: async () => ({ lamports: 100_000_000, usdc: 1_000_000_000 }),
        readPools: async () => [POOL],
        swap: async (args) => {
          const triple = tripleOf(address, args.pda, args.direction);
          const pending = journal.entries().filter((r) => UNRESOLVED.has(r.status) && tripleOf(r.burner, r.pda, r.direction) === triple);
          run.swaps.push({ args, pending });
          if (pending.length && !pending.some((r) => r.id === args.intentId && r.amountIn === args.amountIn)) {
            world.violations.push(`(b) swap with intent ${args.intentId.slice(0, 8)} amount ${args.amountIn} ignored unresolved ${pending.map((r) => `${r.id.slice(0, 8)}/${r.amountIn}`).join(",")}`);
          }
          connection.ctx = { burner: address, pda: args.pda, direction: args.direction, intentId: args.intentId, amountIn: args.amountIn };
          return real.swap(args);
        },
      };
    },
  };
  return M;
}

function drawPlan(rand) {
  const kind = rand.pick(["confirm", "confirm", "confirm", "unknown", "unknown", "late", "failSign"]);
  const plan = { kind };
  if (kind === "unknown") { plan.fate = rand.pick(["late", "dropped", "stuck"]); plan.lookupThrows = rand.next() < 0.4; plan.sendThrows = rand.next() < 0.25; }
  if (kind === "late") { plan.lookupThrows = rand.next() < 0.3; plan.sendThrows = rand.next() < 0.2; }
  return plan;
}

const freshRow = (world, pda, side) => ({ pda, side, endTs: END_TS, suggestedUsdc: { value: world.sugg.get(pda) }, fair: { value: 0.3 } });

async function click(world, flow, trade, page, row, plan, concurrent) {
  const run = { no: ++world.runs, plan, nowMs: world.nowMs, sent: [], swaps: [] };
  const burner = burnerOf(world, page.storage).publicKey.toBase58();
  const direction = DIRECTION[row.side];
  const triple = tripleOf(burner, row.pda, direction);
  const pendingAtStart = journalOf(page.storage).entries().filter((r) => UNRESOLVED.has(r.status) && tripleOf(r.burner, r.pda, r.direction) === triple);
  const reports = [];
  await flow.runTrade({
    row, nowMs: run.nowMs, report: (t) => reports.push(t),
    deps: { loadBundle: async () => makeBundle(world, run, page), storage: page.storage, fetchFn: async () => { throw new Error("no network in this test"); }, origin: "https://x.test", sleep: async () => {} },
  });
  const last = reports[reports.length - 1];
  page.last = { row, report: last };
  const sentHere = run.sent.filter((t) => t.triple === triple);
  const text = !last ? "" : last.status === "failed"
    ? (last.error.kind === "slippage" ? trade.slippageMessage(last.error) : trade.ERROR_COPY[last.error.kind] || "")
    : "";
  world.trace.push(`#${world.stepNo} b${world.storages.indexOf(page.storage)}${page.tab} ${concurrent ? "[concurrent] " : ""}click ${row.pda.slice(0, 4)} ${row.side} ${row.suggestedUsdc.value} plan=${plan.kind}${plan.fate ? "/" + plan.fate : ""}${plan.lookupThrows ? "+lookupThrows" : ""}${plan.sendThrows ? "+sendThrows" : ""} pending=${pendingAtStart.length} sent=${sentHere.length} -> ${last ? last.status + (last.error ? ":" + last.error.kind : "") : "no report"}`);

  if (!concurrent && !pendingAtStart.length && plan.kind !== "failSign" && sentHere.length !== 1) {
    world.violations.push(`(c) click with nothing pending and a working signer sent ${sentHere.length} transactions; report ${JSON.stringify(last)}`);
  }
  const endPending = journalOf(page.storage).entries().filter((r) => UNRESOLVED.has(r.status) && tripleOf(r.burner, r.pda, r.direction) === triple);
  if (/Nothing was traded/.test(text)) {
    const live = sentHere.filter((t) => t.state !== "expired");
    if (endPending.length || live.length) world.violations.push(`(d) "Nothing was traded" shown with ${endPending.length} unresolved journal intents and ${live.length} sent transactions for the triple; report ${JSON.stringify(last)}`);
  }
  if (last && last.status === "done") {
    const resumed = run.swaps[run.swaps.length - 1];
    if (resumed && !resumed.pending.some((r) => r.id === resumed.args.intentId)) resumed.pending = [];
    if (resumed && resumed.pending.length) {
      const prior = resumed.pending.find((r) => r.id === resumed.args.intentId);
      if (last.done.usdc !== prior.amountIn / 1e6) world.violations.push(`(b) resumed trade reported ${last.done.usdc} mUSDC, original amount ${prior.amountIn / 1e6}`);
    }
  }
  for (const s of run.swaps) {
    if (s.pending.length && s.args.amountIn !== s.pending.find((r) => r.id === s.args.intentId)?.amountIn) world.violations.push("(b) resumed swap changed amount");
  }
  return last;
}

async function runSequence(seed, flow, trade) {
  const world = makeWorld(seed);
  const { rand } = world;
  const tabs = world.storages.map((storage) => [{ storage, tab: "A", last: null }, { storage, tab: "B", last: null }]);
  const steps = rand.int(5, 20);
  const drawRow = (page) => {
    const pda = rand.pick(world.markets);
    return freshRow(world, pda, rand.pick(["YES", "NO"]));
  };
  for (let i = 0; i < steps; i++) {
    for (const [pda] of world.sugg) if (rand.next() < 0.5) world.sugg.set(pda, rand.pick([1.2, 2.8, 3, 5, 7.5, 10]));
    const b = rand.int(0, tabs.length - 1);
    const roll = rand.next();
    if (roll < 0.4) {
      const page = rand.pick(tabs[b]);
      await click(world, flow, trade, page, drawRow(page), drawPlan(rand), false);
    } else if (roll < 0.55) {
      const page = rand.pick(tabs[b]);
      if (page.last && page.last.report && page.last.report.status === "failed") {
        await click(world, flow, trade, page, freshRow(world, page.last.row.pda, page.last.row.side), drawPlan(rand), false);
      } else world.trace.push(`#${world.stepNo} b${b}${page.tab} try again: nothing to retry`);
    } else if (roll < 0.63) {
      const k = rand.int(0, 1);
      tabs[b][k] = { storage: tabs[b][k].storage, tab: tabs[b][k].tab, last: null };
      world.trace.push(`#${world.stepNo} b${b}${tabs[b][k].tab} reload`);
    } else if (roll < 0.78) {
      const [A, B] = tabs[b];
      const same = rand.next() < 0.5;
      const rowA = drawRow(A);
      const rowB = same ? freshRow(world, rowA.pda, rowA.side) : drawRow(B);
      await Promise.all([click(world, flow, trade, A, rowA, drawPlan(rand), true), click(world, flow, trade, B, rowB, drawPlan(rand), true)]);
    } else {
      const ms = rand.pick([BUCKET_MS + 1000, 2 * BUCKET_MS, 5 * BUCKET_MS]);
      world.nowMs += ms;
      world.trace.push(`#${world.stepNo} time +${ms / 1000}s`);
    }
    world.nowMs += rand.int(0, 4000);
    world.tick();
  }
  return world;
}

async function withFastLockWait(fn) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (cb, ms, ...rest) => (ms === 250 ? setImmediate(cb, ...rest) : real(cb, ms, ...rest));
  try { return await fn(); } finally { globalThis.setTimeout = real; }
}

async function replay(seed) {
  const [flow, trade] = await Promise.all([dash("tradeflow.mjs"), dash("trade.mjs")]);
  return withFastLockWait(() => runSequence(seed, flow, trade));
}

test("seeded retry sequences never double send, keep the resumed amount and intent, and never claim nothing was traded", async () => {
  const [flow, trade] = await Promise.all([dash("tradeflow.mjs"), dash("trade.mjs")]);
  let steps = 0;
  const started = Date.now();
  await withFastLockWait(async () => {
    for (let i = 0; i < SEQUENCES; i++) {
      const seed = (MASTER_SEED + i) >>> 0;
      let world;
      try {
        world = await runSequence(seed, flow, trade);
      } catch (e) {
        assert.fail(`sequence crashed. Replay: SEED=${seed} SEQS=1 node --test test/pmamm-tradeflow.prop.test.cjs\n${e.stack}`);
      }
      steps += world.trace.length;
      if (world.violations.length) {
        assert.fail(`property violated. Replay: SEED=${seed} SEQS=1 node --test test/pmamm-tradeflow.prop.test.cjs\n${world.violations.join("\n")}\ntrace:\n${world.trace.join("\n")}`);
      }
    }
  });
  console.log(`prop: ${SEQUENCES} sequences, ${steps} steps, master seed ${MASTER_SEED}, ${Date.now() - started} ms`);
});

module.exports = { replay };
