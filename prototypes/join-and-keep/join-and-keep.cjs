#!/usr/bin/env node
"use strict";
const path = require("node:path");
const { createRequire } = require("node:module");

const keeperRequire = createRequire(path.join(__dirname, "..", "..", "keeper", "package.json"));
const { Connection, PublicKey } = keeperRequire("@solana/web3.js");
const { PmAmmClient, decodeName } = keeperRequire("@pm-amm/sdk");
const { i80f48ToNumber } = keeperRequire("@pm-amm/sdk/math");
const { createRun } = require("../../keeper/src/run.cjs");

const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const USAGE = "usage: node prototypes/join-and-keep/join-and-keep.cjs --rpc <url> --market <pda> [--minutes N] [--strike N] [--steps N]";

function parseArgs(argv) {
  const config = { rpc: null, market: null, minutes: 30, strike: null, steps: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--rpc") config.rpc = next();
    else if (a === "--market") config.market = next();
    else if (a === "--minutes") config.minutes = next();
    else if (a === "--strike") config.strike = next();
    else if (a === "--steps") config.steps = next();
    else return { error: `unknown argument ${a}` };
  }
  if (!config.rpc || !config.market) return { error: "missing a required argument (--rpc, --market)" };
  try { new URL(config.rpc); } catch { return { error: "--rpc is not a valid URL" }; }
  try { new PublicKey(config.market); } catch { return { error: "--market is not a valid pubkey" }; }
  for (const name of ["minutes", "steps"]) {
    config[name] = Number(config[name]);
    if (!Number.isInteger(config[name]) || config[name] < 1) return { error: `--${name} must be a positive integer` };
  }
  if (config.strike != null) {
    config.strike = Number(config.strike);
    if (!Number.isFinite(config.strike) || config.strike <= 0) return { error: "--strike must be a positive number" };
  }
  return config;
}

function mainnetHost(url) {
  let u;
  try { u = new URL(url); } catch { return true; }
  return /mainnet/i.test(u.hostname);
}

function poolFromAccount(pda, m) {
  return {
    pda,
    name: decodeName(m.name),
    authority: m.authority.toBase58(),
    reserveYes: i80f48ToNumber(m.reserveYes),
    reserveNo: i80f48ToNumber(m.reserveNo),
    lZero: i80f48ToNumber(m.lZero),
    endTs: Number(m.endTs.toString()),
    lastAccrualTs: Number(m.lastAccrualTs.toString()),
    resolved: m.resolved,
    winningSide: m.winningSide,
  };
}

function createJoinChain({ marketPda, readPools, signerB58 = "DryRun" }) {
  let n = 0;
  const drySig = (kind) => `DRYRUN${kind}${String(++n).padEnd(80, "0")}`.slice(0, 88);
  const chain = {
    publicKey: { toBase58: () => signerB58 },
    adopted: [],
    planned: { swaps: [], claims: [] },
    blocked: [],
    createMarket: async ({ durationSecs, seedBps, depositUsdc }) => {
      chain.adopted.push({ market: marketPda, skipped: { durationSecs, seedBps, depositUsdc } });
      return { pda: marketPda, signature: null, sent: false };
    },
    readPools: async (pdas) => readPools(pdas),
    balances: async (pda) => (pda == null
      ? { lamports: 0, usdc: 0 }
      : { lamports: 0, usdc: 0, yes: 0, no: 0, lpYes: 0, lpNo: 0, resolved: false, winningSide: 0, endTs: 0 }),
    swap: async (args) => {
      chain.planned.swaps.push(args);
      return { signature: drySig("SWAP"), status: "confirmed", sent: false, minOut: args.minOut, quotedOut: args.minOut };
    },
    resolve: async (pda, side) => {
      chain.blocked.push({ kind: "resolve", pda, side, reason: "authority-only: resolveMarket is the creator's call, and this signer did not create the market" });
      return drySig("RESOLVE");
    },
    claimAll: async (pda) => {
      chain.planned.claims.push({ pda, instructions: ["claimLpResiduals", "claimWinnings"] });
      return [drySig("CLAIM")];
    },
    recentSignatures: async () => [],
  };
  return chain;
}

function memoryRunStore() {
  const f = new Map();
  const json = (k) => (f.has(k) ? JSON.parse(f.get(k)) : null);
  return {
    samplesFile: "settlement-samples.json",
    loadRun: () => json("run"), saveRun: (r) => f.set("run", JSON.stringify(r)),
    loadSamples: () => json("samples"), saveSamples: (s) => f.set("samples", JSON.stringify(s)),
    readCommit: () => f.get("commit") ?? null,
    writeCommit: (t) => f.set("commit", t),
    writeState: () => {},
  };
}

async function runJoined(opts, deps) {
  const { io, clock, feed, chain, store, steps = opts.steps ?? 3 } = deps;
  let seen = 0;
  const JoinedDone = class extends Error {};
  const log = (e) => {
    if (e.step === "plan") io.log(`forecast: strike ${e.strike}, fair ${e.fair.toFixed(3)}, u ${e.u.toFixed(3)} (the joined pool is kept toward this)`);
    if (e.step === "commit") io.log(`commit: ${e.hash}`);
    if (e.step === "create") io.log(`adopted market ${e.pda} (create skipped: the signer joined an existing pool; nothing was sent)`);
    if (e.step === "endTs differs from the plan") io.log(`note: the joined market ends ${e.by} s from the planned time`);
    if (e.step === "action") {
      io.log(`decision: ${e.pool} ${e.kind}: ${e.reason}`);
      if (++seen >= steps) throw new JoinedDone();
    }
    if (e.step === "settle") io.log(`settle: ${e.status}${e.outcome ? ` ${e.outcome}` : ""}`);
    if (e.step === "resolved") io.log(`feed says ${e.outcome}; on chain nothing was sent (resolve refused, claims planned)`);
  };
  const config = {
    runId: "join-and-keep",
    asset: "BTC",
    strike: opts.strike ?? null,
    minutes: opts.minutes,
    depositUsdc: 0,
    keep: true,
    mode: "dry-run",
    pools: [{ id: "joined", title: "Joined pool", role: "Seeded by its creator, kept by this signer", rules: "keeper" }],
  };
  try {
    await createRun(config, { clock, feed, chain, store, log }).start();
  } catch (e) {
    if (!(e instanceof JoinedDone)) throw e;
  }
  for (const b of chain.blocked) io.log(`${b.kind} refused: ${b.reason}`);
  io.log(`dry run done: nothing was sent (planned swaps ${chain.planned.swaps.length}, planned claims ${chain.planned.claims.length}).`);
  return 0;
}

async function main(argv, deps = {}) {
  const io = deps.io ?? { log: (l) => console.log(l), err: (l) => console.error(l) };
  const parsed = parseArgs(argv);
  if (parsed.error) {
    io.err(parsed.error);
    io.err(USAGE);
    return 1;
  }
  if (mainnetHost(parsed.rpc)) {
    io.log(`guard: refused: ${new URL(parsed.rpc).hostname} is a mainnet host; join-and-keep is devnet only`);
    return 2;
  }
  try {
    let { chain, readPools } = deps;
    if (!readPools) {
      const connection = new Connection(parsed.rpc, "confirmed");
      const client = PmAmmClient.readOnly(connection, PROGRAM_ID, USDC_MINT);
      readPools = async (pdas) => {
        const out = [];
        for (const pda of pdas) {
          const m = await client.fetchMarket(new PublicKey(pda));
          out.push(m ? poolFromAccount(pda, m) : null);
        }
        return out;
      };
    }
    chain ??= createJoinChain({ marketPda: parsed.market, readPools });
    const clock = deps.clock ?? require("../../keeper/src/node/host.cjs").realClock;
    const feed = deps.feed ?? require("../../keeper/src/node/feed.cjs").liveFeed({ asset: "BTC" });
    return await runJoined(parsed, { io, clock, feed, chain, store: deps.store ?? memoryRunStore() });
  } catch (e) {
    io.err(`join-and-keep: ${e.message}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = { parseArgs, main, runJoined, createJoinChain, memoryRunStore, USAGE };
