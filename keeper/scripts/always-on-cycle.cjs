#!/usr/bin/env node
"use strict";
// One cycle of the always-on devnet keeper (KEEPER_CMD for ops/always-on).
// Record file: <STATE_DIR>/record.json
//   { schema, updatedAt, markets: [{ id, pda, question, strike, endTs, createdAt, createSig, outcome, settledAt,
//     settledOnTime, held, heldReason, resolveSig, claimSigs }], totals: { created, settledOnTime, held } }
// Each market is one run folder <STATE_DIR>/runs/<id> (run.json, journal.jsonl, samples). The record is rebuilt from
// those folders every cycle, so a killed cycle loses nothing. Settlement needs 60 s of spot samples taken before endTs,
// so a market ends about 3 minutes after the next expected tick and the cycle that starts near the end settles it.
const fs = require("fs");
const path = require("path");
const { writeAtomic, readText } = require("../src/node/files.cjs");
const { flat } = require("../src/cli.cjs");

const SCHEMA = "mercatrix.always-on.record.v1";
const USDC = 1e6;
const DEPOSIT_USDC = 20;
const MIN_MINUTES = 7;
const MIN_LAMPORTS = 50_000_000;
const SETTLE_WINDOW_S = 300;
const END_AFTER_TICK_S = 180;
const ON_TIME_S = 600;
const KEEP_MARKETS = 200;
const POOL = "mercatrix";

const iso = (ms) => new Date(ms).toISOString();
const readJson = (file) => { const t = readText(file); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };

function emptyRecord() {
  return { schema: SCHEMA, updatedAt: null, markets: [], totals: { created: 0, settledOnTime: 0, held: 0 } };
}

function loadRecord(file) {
  const r = readJson(file);
  return r && r.schema === SCHEMA && Array.isArray(r.markets) ? r : emptyRecord();
}

function marketFromRun(run, prior, nowMs) {
  const pool = run.pools?.[POOL];
  if (!pool?.pda) return null;
  const s = run.settlement;
  const resolveSig = s?.resolveSignatures?.[POOL] ?? null;
  const endTs = run.endTs ?? pool.endTs ?? run.plannedEndTs;
  const settledAt = prior?.settledAt ?? (resolveSig ? iso(nowMs) : null);
  return {
    id: run.runId, pda: pool.pda, question: run.question, strike: run.strike, endTs,
    createdAt: prior?.createdAt ?? iso(run.startMs), createSig: pool.createSignature ?? null,
    outcome: s?.status === "resolved" ? s.outcome : null,
    settledAt,
    settledOnTime: settledAt !== null && Date.parse(settledAt) <= (endTs + ON_TIME_S) * 1000,
    held: s?.status === "held", heldReason: s?.status === "held" ? s.heldReason : null,
    resolveSig, claimSigs: s?.claimSignatures?.[POOL] ?? [],
  };
}

function totalsOf(markets) {
  return {
    created: markets.filter((m) => m.pda).length,
    settledOnTime: markets.filter((m) => m.settledOnTime).length,
    held: markets.filter((m) => m.held).length,
  };
}

function runFolders(runsDir) {
  if (!fs.existsSync(runsDir)) return [];
  return fs.readdirSync(runsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ id: e.name, dir: path.join(runsDir, e.name) }));
}

function writeRecord(file, runsDir, nowMs, extra = []) {
  const prior = loadRecord(file);
  const byId = new Map(prior.markets.map((m) => [m.id, m]));
  for (const { id } of runFolders(runsDir)) {
    const run = readJson(path.join(runsDir, id, "run.json"));
    const m = run && marketFromRun(run, byId.get(id), nowMs);
    if (m) byId.set(id, m);
  }
  for (const m of extra) byId.set(m.id, m);
  const markets = [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).slice(-KEEP_MARKETS);
  const record = { schema: SCHEMA, updatedAt: iso(nowMs), markets, totals: totalsOf(markets) };
  writeAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

// A run is open until it finishes. One that never reached its create intent sent nothing, so it is dropped.
function openRun(runsDir) {
  for (const { id, dir } of runFolders(runsDir).sort((a, b) => b.id.localeCompare(a.id))) {
    const run = readJson(path.join(dir, "run.json"));
    if (run?.status !== "live") continue;
    if (!run.pools?.[POOL]?.createIntentId) continue;
    return { id, dir, endMs: (run.endTs ?? run.pools[POOL].endTs ?? run.plannedEndTs) * 1000, run };
  }
  return null;
}

class CreatedStop extends Error {}

async function runCycle(opts, deps) {
  const { clock, runInFolder, balances, print, env } = deps;
  const { out, intervalS, depositUsdc, keyFile } = opts;
  const recordFile = path.join(out, "record.json");
  const runsDir = path.join(out, "runs");
  const startMs = clock.nowMs();
  const before = loadRecord(recordFile).totals;
  const say = (e) => { if (e.step === "create" || e.step === "resolved") print(`${e.step}: ${e.pda ?? e.outcome}`); else if (e.step === "settle") print(`settle: ${e.status}${e.outcome ? ` ${e.outcome}` : ""}`); };
  const go = async (config, runDir, { stopAfterCreate = false } = {}) => {
    const log = (e) => { say(e); if (stopAfterCreate && e.step === "create") throw new CreatedStop(); };
    try { return await runInFolder(config, { runDir, keyFile, env, log }); } catch (e) { if (e instanceof CreatedStop) return null; throw e; }
  };
  const resumeConfig = (id) => ({ runId: id, asset: "BTC", depositUsdc, keep: false, limits: {}, mode: "live" });

  let open = openRun(runsDir);
  if (open && !open.run.pools[POOL].pda) {
    print(`finishing the create of ${open.id}`);
    await go(resumeConfig(open.id), open.dir, { stopAfterCreate: true });
    writeRecord(recordFile, runsDir, clock.nowMs());
    open = openRun(runsDir);
  }
  if (open && open.endMs - clock.nowMs() > SETTLE_WINDOW_S * 1000) {
    print(`open market ${open.id} ends in ${Math.round((open.endMs - clock.nowMs()) / 60000)} min; nothing to do this cycle.`);
    return finish();
  }
  if (open) {
    print(`settling ${open.id} (ends ${iso(open.endMs).slice(11, 16)}Z)`);
    await go(resumeConfig(open.id), open.dir);
    writeRecord(recordFile, runsDir, clock.nowMs());
  }

  const b = await balances();
  if (b.usdc < depositUsdc * USDC || b.lamports < MIN_LAMPORTS) {
    const reason = `low balance: ${(b.usdc / USDC).toFixed(2)} mUSDC and ${(b.lamports / 1e9).toFixed(3)} SOL; one market needs ${depositUsdc} mUSDC and ${MIN_LAMPORTS / 1e9} SOL`;
    print(`held: ${reason}`);
    const at = iso(clock.nowMs());
    return finish([{ id: `skip-${at.replace(/[-:.]/g, "").slice(0, 15)}`, pda: null, question: null, strike: null, endTs: null, createdAt: at, createSig: null,
      outcome: null, settledAt: null, settledOnTime: false, held: true, heldReason: reason, resolveSig: null, claimSigs: [] }]);
  }

  const nowMs = clock.nowMs();
  const targetEndMs = startMs + (intervalS + END_AFTER_TICK_S) * 1000;
  const minutes = Math.max(MIN_MINUTES, Math.ceil((targetEndMs - nowMs) / 60_000));
  const runId = `ao-${iso(nowMs).replace(/[-:]/g, "").slice(0, 15)}`;
  await go({ ...resumeConfig(runId), minutes }, path.join(runsDir, runId), { stopAfterCreate: true });
  return finish();

  function finish(extra = []) {
    const record = writeRecord(recordFile, runsDir, clock.nowMs(), extra);
    const line = {
      event: "cycle", marketsCreated: record.totals.created - before.created,
      settledOnTime: record.totals.settledOnTime - before.settledOnTime, held: record.totals.held - before.held,
    };
    return { record, line };
  }
}

function parseArgs(argv, env) {
  const o = { out: env.STATE_DIR || "always-on-state", intervalS: Number(env.INTERVAL_S) || 3600, depositUsdc: DEPOSIT_USDC };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (v === undefined) throw new Error(`${k} needs a value`);
    if (k === "--out") o.out = v;
    else if (k === "--interval") o.intervalS = Number(v);
    else if (k === "--deposit") o.depositUsdc = Number(v);
    else throw new Error(`unknown flag ${k}`);
  }
  if (!(o.intervalS > 0) || !(o.depositUsdc > 0)) throw new Error("--interval and --deposit must be positive numbers");
  o.out = path.resolve(o.out);
  return o;
}

async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const print = deps.print ?? ((l) => console.log(l));
  const printErr = deps.printErr ?? ((l) => console.error(l));
  try {
    const opts = parseArgs(argv, env);
    const keyPath = env.KEEPER_KEY_PATH;
    if (!deps.runInFolder && !keyPath) throw new Error("KEEPER_KEY_PATH is required");
    opts.keyFile = keyPath ? path.resolve(keyPath) : null;
    const live = () => {
      const { connectionFromEnv } = require("../src/node/connection.cjs");
      const { createChain } = require("../src/chain.cjs");
      const { createJournal, memoryStore } = require("../src/intents.cjs");
      const { loadKeypairSigner } = require("../src/node/keypair.cjs");
      return { connectionFromEnv, createChain, createJournal, memoryStore, loadKeypairSigner };
    };
    const balances = deps.balances ?? (async () => {
      const l = live();
      const { connection } = l.connectionFromEnv(env);
      return l.createChain({ connection, signer: l.loadKeypairSigner(opts.keyFile), journal: l.createJournal(l.memoryStore([])) }).balances();
    });
    const { line } = await runCycle(opts, {
      clock: deps.clock ?? require("../src/node/host.cjs").realClock,
      runInFolder: deps.runInFolder ?? require("../src/node/host.cjs").runInFolder,
      balances, print, env,
    });
    print(JSON.stringify(line));
    return 0;
  } catch (e) {
    printErr(`error: ${flat(e.message, env)}`);
    return 1;
  }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code));

module.exports = { runCycle, main, parseArgs, loadRecord, writeRecord, SCHEMA };
