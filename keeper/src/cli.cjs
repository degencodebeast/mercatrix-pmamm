#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { loadCfg } = require("./server/_lib/upstream.cjs");
const { createRun } = require("./run.cjs");
const { seedPool } = require("./curve.cjs");

const USDC = 1e6;
const MIN_MINUTES = 7;
const DRY_STEPS = 3;
const DEFAULT_OUT = "mercatrix-runs";

const USAGE = `Usage:
  mercatrix-keeper create --asset BTC --strike <n> --minutes <n> --deposit <mUSDC> --keypair <path>
                          [--keep] [--max-trade <mUSDC>] [--max-loss <mUSDC>] [--min-edge <x>]
                          [--dry-run] [--out <dir>]
  mercatrix-keeper stop --market <id> [--out <dir>]`;

class UsageError extends Error {}

const FLAGS = {
  create: { value: ["asset", "strike", "minutes", "deposit", "keypair", "max-trade", "max-loss", "min-edge", "out"], bool: ["keep", "dry-run"] },
  stop: { value: ["market", "out"], bool: [] },
};

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!command) throw new UsageError("missing command (create or stop)");
  const spec = FLAGS[command];
  if (!spec) throw new UsageError(`unknown command "${command}" (use create or stop)`);
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) throw new UsageError(`unexpected argument "${a}"`);
    const name = a.slice(2);
    if (name in flags) throw new UsageError(`--${name} given twice`);
    if (spec.bool.includes(name)) { flags[name] = true; continue; }
    if (!spec.value.includes(name)) throw new UsageError(`unknown flag --${name} for ${command}`);
    const v = rest[++i];
    if (v === undefined || v.startsWith("--")) throw new UsageError(`--${name} needs a value`);
    flags[name] = v;
  }
  return { command, flags };
}

function positive(flags, name, { required = true } = {}) {
  const raw = flags[name];
  if (raw === undefined) { if (required) throw new UsageError(`--${name} is required`); return undefined; }
  const n = Number(raw);
  if (!(raw.trim() !== "" && Number.isFinite(n) && n > 0)) throw new UsageError(`--${name} must be a positive number`);
  return n;
}

function createOptions(flags) {
  const asset = (flags.asset ?? "BTC").toUpperCase();
  if (asset !== "BTC") throw new UsageError(`--asset ${asset} is not supported; P0 runs BTC only`);
  const strike = positive(flags, "strike");
  const minutes = positive(flags, "minutes");
  if (!Number.isInteger(minutes) || minutes < MIN_MINUTES) throw new UsageError(`--minutes must be a whole number of at least ${MIN_MINUTES} (the program refuses markets under 6 minutes)`);
  const deposit = positive(flags, "deposit");
  const dry = flags["dry-run"] === true;
  if (!dry && !flags.keypair) throw new UsageError("--keypair is required (a path to a devnet key file)");
  const limits = {};
  for (const [flag, key, scale] of [["max-trade", "maxTrade", USDC], ["max-loss", "maxLoss", USDC], ["min-edge", "minEdge", 1]]) {
    const v = positive(flags, flag, { required: false });
    if (v !== undefined) limits[key] = Math.round(v * scale);
  }
  if (limits.minEdge !== undefined && limits.minEdge > 1) throw new UsageError("--min-edge is a fraction of a dollar, like 0.005");
  return {
    asset, strike, minutes, depositUsdc: deposit, keep: flags.keep === true, dry, limits,
    keyFile: flags.keypair ? path.resolve(flags.keypair) : null, out: path.resolve(flags.out ?? DEFAULT_OUT),
  };
}

function checkRpc(env) {
  try { loadCfg(env); } catch (e) { throw new UsageError(`${e.message.replace(/^rpc: /, "RPC: ")}`); }
}

const stopFile = (runDir) => path.join(runDir, "stop");

function findRunDir(out, market) {
  if (!/^[\w.-]+$/.test(market)) throw new UsageError("--market must be a run id or a market address");
  const direct = path.join(out, market);
  if (fs.existsSync(path.join(direct, "run.json"))) return direct;
  if (fs.existsSync(out)) {
    for (const e of fs.readdirSync(out, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      try {
        const run = JSON.parse(fs.readFileSync(path.join(out, e.name, "run.json"), "utf8"));
        if (Object.values(run.pools ?? {}).some((p) => p.pda === market)) return path.join(out, e.name);
      } catch { /* not a run folder */ }
    }
  }
  throw new UsageError(`no run found for "${market}" in the output folder`);
}

const flat = (s, env = process.env) => {
  let t = String(s);
  for (const k of [env.HELIUS_API_KEY, env.ORBITFLARE_LICENSE_KEY, env.RPC_KEY, env.RPC_URL]) if (k) t = t.split(k).join("<redacted>");
  return t.replace(/https?:\/\/[^\s"'<>\\]+/g, "<url>");
};

function progress(print, { dry }) {
  return (e) => {
    if (e.step === "plan") print(`forecast: strike ${e.strike}, fair ${e.fair.toFixed(4)}, uncertainty ${e.u.toFixed(4)}, ends ${new Date(e.plannedEndTs * 1000).toISOString().slice(11, 16)}Z`);
    else if (e.step === "commit") print(`forecast hash: ${e.hash} (saved before the market is created)`);
    else if (e.step === "create") print(dry ? `market (simulated, nothing sent): ${e.pda}` : `market created: ${e.pda} (signature ${e.signature})`);
    else if (e.step === "action" && dry) print(`decision: ${e.kind}: ${e.reason}`);
    else if (e.step === "action" && ["Trade", "Skip", "Settle"].includes(e.kind)) print(`${e.kind.toLowerCase()}: ${e.reason}`);
    else if (e.step === "trade") print(`trade: ${e.direction} ${e.amountIn} mUSDC (signature ${e.signature})`);
    else if (e.step === "settle") print(`settlement attempt ${e.attempt}: ${e.status}${e.outcome ? ` ${e.outcome}` : ""}${e.heldReason ? ` (${e.heldReason})` : ""}`);
    else if (e.step === "resolved") print(`resolved ${e.outcome}: resolve signature ${e.resolve}; claim signatures ${e.claims.length}; creator total ${e.creatorTotal.toFixed(2)} mUSDC`);
    else if (e.step === "wallet check") print(`wallet check: ${e.ok ? "ok" : "MISMATCH"} (wallet change ${e.walletChange.toFixed(2)} mUSDC, creator total ${e.creatorTotal.toFixed(2)})`);
  };
}

function memoryStore() {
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

function stubChain(clock) {
  const sends = { swap: 0, resolve: 0, claim: 0 };
  const world = { pool: null, depositRaw: 0 };
  const refuse = (kind) => async () => { sends[kind] += 1; throw new Error(`dry run: ${kind} refused`); };
  return {
    sends,
    publicKey: { toBase58: () => "DryRun" },
    balances: async (pda) => (pda == null ? { lamports: 0, usdc: 0 } : { lamports: 0, usdc: 0, yes: 0, no: 0, vault: world.depositRaw, yesSupply: 0, noSupply: 0 }),
    createMarket: async ({ durationSecs, seedBps, depositUsdc }) => {
      const nowS = Math.floor(clock.nowMs() / 1000);
      world.depositRaw = depositUsdc * USDC;
      world.pool = seedPool({ price: seedBps / 1e4, depositRaw: world.depositRaw, nowS, endTs: nowS + durationSecs });
      return { pda: "DryRunMarket", signature: null, sent: false };
    },
    readPools: async (pdas) => pdas.map((pda) => ({ ...world.pool, pda })),
    recentSignatures: async () => [],
    swap: refuse("swap"), resolve: refuse("resolve"), claimAll: refuse("claim"),
  };
}

class DryRunDone extends Error {}

async function dryRun(opts, deps) {
  const { feed, clock, print } = deps;
  const chain = deps.chain ?? stubChain(clock);
  let seen = 0;
  const say = progress(print, { dry: true });
  const config = { runId: "dry-run", asset: opts.asset, strike: opts.strike, minutes: opts.minutes, depositUsdc: opts.depositUsdc, keep: opts.keep, limits: opts.limits, mode: "dry-run" };
  const log = (e) => {
    say(e);
    if (e.step === "action" && ++seen >= (deps.steps ?? DRY_STEPS)) throw new DryRunDone();
  };
  try {
    await createRun(config, { clock, feed, chain, store: memoryStore(), log }).start();
  } catch (e) {
    if (!(e instanceof DryRunDone)) throw e;
  }
  print(`dry run done: nothing was sent (swaps ${chain.sends.swap}, resolves ${chain.sends.resolve}, claims ${chain.sends.claim}).`);
  return 0;
}

async function liveCreate(opts, deps) {
  const { print, env, runInFolder } = deps;
  const runId = `cli-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
  const runDir = path.join(opts.out, runId);
  if (!fs.existsSync(opts.keyFile)) throw new UsageError("the key file does not exist");
  print(`run id: ${runId} (stop it with: mercatrix-keeper stop --market ${runId})`);
  const config = { runId, asset: opts.asset, strike: opts.strike, minutes: opts.minutes, depositUsdc: opts.depositUsdc, keep: opts.keep, limits: opts.limits, mode: "live" };
  const { run } = await runInFolder(config, { runDir, keyFile: opts.keyFile, env, log: progress(print, { dry: false }) });
  const s = run.settlement;
  if (s?.status === "resolved") { print(`done: resolved ${s.outcome}, claimed.`); return 0; }
  print(`done: market not resolved${s?.heldReason ? ` (${s.heldReason})` : ""}.`);
  return 1;
}

async function main(argv, deps = {}) {
  const print = deps.print ?? ((l) => console.log(l));
  const env = deps.env ?? process.env;
  try {
    const { command, flags } = parseArgs(argv);
    if (command === "stop") {
      if (!flags.market) throw new UsageError("--market is required");
      const dir = findRunDir(path.resolve(flags.out ?? DEFAULT_OUT), flags.market);
      fs.writeFileSync(stopFile(dir), `${new Date().toISOString()}\n`);
      print("stop requested: the keeper stops trading and still settles the market.");
      return 0;
    }
    const opts = createOptions(flags);
    checkRpc(env);
    if (opts.dry) {
      const { liveFeed } = require("./node/feed.cjs");
      const { realClock } = require("./node/host.cjs");
      return await dryRun(opts, { feed: deps.feed ?? liveFeed({ asset: opts.asset }), clock: deps.clock ?? realClock, print, chain: deps.chain, steps: deps.steps });
    }
    return await liveCreate(opts, { print, env, runInFolder: deps.runInFolder ?? require("./node/host.cjs").runInFolder });
  } catch (e) {
    if (e instanceof UsageError) { (deps.printErr ?? ((l) => console.error(l)))(`error: ${e.message}\n${USAGE}`); return 2; }
    (deps.printErr ?? ((l) => console.error(l)))(`error: ${flat(e.message, env)}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = { parseArgs, createOptions, checkRpc, findRunDir, stopFile, stubChain, main, UsageError };
