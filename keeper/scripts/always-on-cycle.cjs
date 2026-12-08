#!/usr/bin/env node
"use strict";
// One cycle of the always-on devnet keeper (KEEPER_CMD for ops/always-on).
// Record file: <STATE_DIR>/record.json
//   { schema, updatedAt, markets: [{ id, pda, question, strike, endTs, createdAt, createSig, outcome, settledAt,
//     settledOnTime, held, skipped, heldReason, resolveSig, claimSigs }], totals: { created, settledOnTime, held, skipped }, reported }
// Each market is one run folder <STATE_DIR>/runs/<id> (run.json, journal.jsonl, samples); a low-balance cycle is one
// file <STATE_DIR>/skips/<id>.json. The record is rebuilt from those files every cycle, so a killed cycle loses
// nothing. totals count every market ever run; markets lists the newest KEEP_MARKETS. reported is the totals the last
// printed cycle line covered, so a cycle that crashed before its line is counted in the next line.
// settledAt is the time the keeper recorded the resolve transaction (run.settlement.resolveAtMs).
//
// Timing. The supervisor arms the next tick INTERVAL_S after a cycle exits 0, RETRY_S after one that fails, and kills a
// cycle after TIMEOUT_S (INTERVAL_S - 60). A cycle creates its market just before it finishes, so the market ends
// END_MARGIN_S + RETRY_S (plus up to END_ROUNDING_S) after the create. The next tick lands that long before the end,
// less RETRY_S when a crash after the create cost one retry, however long earlier cycles took. A cycle that finds the
// end within SETTLE_WINDOW_S settles at once; one that finds it further off waits for the sampling lead and settles in
// the same cycle when that still fits its timeout, and otherwise leaves it to the next tick.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { writeAtomic, writeOnce, readText } = require("../src/node/files.cjs");
const { flat } = require("../src/cli.cjs");
const { loadSecret, b58encode } = require("../src/server/_lib/solana.cjs");

const SCHEMA = "mercatrix.always-on.record.v1";
const USDC = 1e6;
const DEPOSIT_USDC = 20;
const MIN_MINUTES = 7;
const MIN_LAMPORTS = 50_000_000;
const SAMPLE_WINDOW_S = 60;    // settlement averages the spot samples of the last 60 s before endTs
const SAMPLE_LEAD_S = 90;      // a settle cycle starts at least this long before endTs: the window plus 30 s to start sampling
const CREATE_BUDGET_S = 180;   // longest time from the create-time reading to the cycle's end: plan reads, commit, create with RPC retries
const END_MARGIN_S = CREATE_BUDGET_S + SAMPLE_LEAD_S;
const END_ROUNDING_S = 120;    // the run rounds minutes up, then endTs up to a whole minute
const SETTLE_WINDOW_S = END_MARGIN_S + END_ROUNDING_S + 60;
const SETTLE_TAIL_S = SAMPLE_LEAD_S + 240 + CREATE_BUDGET_S; // a settle from its sampling lead: the window, resolve and claim, the next create
const TIMEOUT_MARGIN_S = 120;
const ON_TIME_S = 600;
const KEEP_MARKETS = 200;
const POOL = "mercatrix";
const LATE = "late-start.json";
const ZERO = Object.freeze({ created: 0, settledOnTime: 0, held: 0, skipped: 0 });

const iso = (ms) => new Date(ms).toISOString();
const readJson = (file) => { const t = readText(file); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };

function emptyRecord() {
  return { schema: SCHEMA, updatedAt: null, markets: [], totals: { ...ZERO }, reported: { ...ZERO } };
}

function loadRecord(file) {
  const r = readJson(file);
  return r && r.schema === SCHEMA && Array.isArray(r.markets) ? r : emptyRecord();
}

function marketFromRun(run, late) {
  const pool = run.pools?.[POOL];
  if (!pool?.pda) return null;
  const s = run.settlement;
  const resolveSig = s?.resolveSignatures?.[POOL] ?? null;
  const endTs = run.endTs ?? pool.endTs ?? run.plannedEndTs;
  const resolveAtMs = s?.resolveAtMs?.[POOL] ?? s?.atMs;
  const settledAt = resolveSig && Number.isFinite(resolveAtMs) ? iso(resolveAtMs) : null;
  const held = s?.status === "held";
  return {
    id: run.runId, pda: pool.pda, question: run.question, strike: run.strike, endTs,
    createdAt: iso(run.startMs), createSig: pool.createSignature ?? null,
    outcome: s?.status === "resolved" ? s.outcome : null,
    settledAt,
    settledOnTime: settledAt !== null && Date.parse(settledAt) <= (endTs + ON_TIME_S) * 1000,
    held, heldReason: held ? (late ? `Keeper started after the sampling window (${late.startedAt}, ${late.lateByS} s late): ${s.heldReason}` : s.heldReason) : null,
    resolveSig, claimSigs: s?.claimSignatures?.[POOL] ?? [],
  };
}

function totalsOf(markets) {
  return {
    created: markets.filter((m) => m.pda).length,
    settledOnTime: markets.filter((m) => m.settledOnTime).length,
    held: markets.filter((m) => m.held && !m.skipped).length,
    skipped: markets.filter((m) => m.skipped).length,
  };
}

function folders(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ id: e.name, dir: path.join(dir, e.name) }));
}

function skips(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJson(path.join(dir, f))).filter((m) => m && typeof m === "object");
}

// The free-text fields come from run errors and could carry an RPC URL or key, so they pass the stdout redactor.
const redacted = (m, env) => ({ ...m, question: m.question == null ? null : flat(m.question, env), heldReason: m.heldReason == null ? null : flat(m.heldReason, env) });

function writeRecord(out, nowMs, env, reported) {
  const file = path.join(out, "record.json");
  const all = [];
  for (const { dir } of folders(path.join(out, "runs"))) {
    const run = readJson(path.join(dir, "run.json"));
    const m = run && marketFromRun(run, readJson(path.join(dir, LATE)));
    if (m) all.push(m);
  }
  all.push(...skips(path.join(out, "skips")));
  all.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const record = {
    schema: SCHEMA, updatedAt: iso(nowMs), markets: all.slice(-KEEP_MARKETS).map((m) => redacted(m, env)), totals: totalsOf(all),
    reported: reported ?? loadRecord(file).reported ?? { ...ZERO },
  };
  writeAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

// A run is open until it finishes. One that never reached its create intent sent nothing, so it is dropped.
function openRun(runsDir) {
  for (const { id, dir } of folders(runsDir).sort((a, b) => b.id.localeCompare(a.id))) {
    const run = readJson(path.join(dir, "run.json"));
    if (run?.status !== "live") continue;
    if (!run.pools?.[POOL]?.createIntentId) continue;
    return { id, dir, endMs: (run.endTs ?? run.pools[POOL].endTs ?? run.plannedEndTs) * 1000, run };
  }
  return null;
}

// Cycle lock: <out>/cycle.lock holds {pid, startedAt, instance, stamp}; only its owner removes it. instance is random
// per lock taken; stamp names the owner process apart from its pid (on Linux the boot id and the process start time in
// ticks since boot, elsewhere the ps start time), so neither follows the wall clock. A container restart reuses pids,
// so a lock is live only while its exact process runs: same pid as this process and an instance this process holds,
// or another pid that is running with the same stamp. A lock with no stamp (an older keeper) falls back to "running
// and taken after the last boot". The journal locks a dead owner left in run folders are cleared with its cycle lock;
// journal.cjs never clears a lock.
const pidAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
const bootMs = () => Date.now() - os.uptime() * 1000;
const heldInstances = new Set();

function processStamp(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    if (start && boot) return `${boot}:${start}`;
  } catch {}
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
  const t = r.status === 0 ? r.stdout.trim() : "";
  return t || null;
}

function holderOf(text) {
  try { const h = JSON.parse(text); return Number.isInteger(h?.pid) && h.pid > 0 && Number.isFinite(Date.parse(h.startedAt)) ? h : null; } catch { return null; }
}

function ownerRunning(h) {
  if (h.pid === process.pid) return heldInstances.has(h.instance);
  if (!pidAlive(h.pid)) return false;
  if (typeof h.stamp === "string") return processStamp(h.pid) === h.stamp;
  return Date.parse(h.startedAt) >= bootMs();
}

function clearDeadJournalLocks(out, h) {
  for (const { dir } of folders(path.join(out, "runs"))) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl.lock"))) {
      const file = path.join(dir, f);
      const text = readText(file);
      if (text?.trim() !== String(h.pid)) continue;
      if (typeof h.stamp !== "string" && h.pid !== process.pid && pidAlive(h.pid) && fs.statSync(file).mtimeMs >= bootMs()) continue;
      fs.rmSync(file, { force: true });
    }
  }
}

function lockCycle(out) {
  const file = path.join(out, "cycle.lock");
  const instance = crypto.randomBytes(8).toString("hex");
  const stamp = processStamp(process.pid);
  const mine = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), instance, ...(stamp ? { stamp } : {}) });
  fs.mkdirSync(out, { recursive: true });
  const tmp = `${file}.${process.pid}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    fs.writeFileSync(tmp, mine);
    try {
      fs.linkSync(tmp, file);
      heldInstances.add(instance);
      return () => { heldInstances.delete(instance); if (readText(file) === mine) fs.rmSync(file, { force: true }); };
    } catch (e) { if (e.code !== "EEXIST") throw e; } finally { fs.rmSync(tmp, { force: true }); }
    const text = readText(file);
    if (text === null) continue;
    const h = holderOf(text);
    if (!h) throw new Error(`another cycle is running: ${file} names no owner; if no cycle is running, delete it`);
    if (ownerRunning(h)) throw new Error(`another cycle is running (pid ${h.pid}, since ${h.startedAt})`);
    // Move the stale lock aside, then check it is the one read: a live cycle may have replaced it meanwhile.
    const aside = `${file}.stale.${process.pid}`;
    try { fs.renameSync(file, aside); } catch (e) { if (e.code === "ENOENT") continue; throw e; }
    if (readText(aside) !== text) {
      try { fs.linkSync(aside, file); } catch {}
      fs.rmSync(aside, { force: true });
      throw new Error("another cycle is running (it took the lock while a stale one was cleared)");
    }
    clearDeadJournalLocks(out, h);
    fs.rmSync(aside, { force: true });
  }
  throw new Error(`another cycle is running: could not take ${file}`);
}

class CreatedStop extends Error {}

async function runCycle(opts, deps) {
  const { clock, runInFolder, balances, print, env } = deps;
  const { out, intervalS, depositUsdc, keyFile } = opts;
  const runsDir = path.join(out, "runs");
  const startMs = clock.nowMs();
  const timeoutS = Number(env.TIMEOUT_S) > 0 ? Number(env.TIMEOUT_S) : intervalS - 60;
  const retryS = Number(env.RETRY_S) > 0 ? Number(env.RETRY_S) : 300;
  const say = (e) => { if (e.step === "create" || e.step === "resolved") print(`${e.step}: ${e.pda ?? e.outcome}`); else if (e.step === "settle") print(`settle: ${e.status}${e.outcome ? ` ${e.outcome}` : ""}`); };
  const go = async (config, runDir, { stopAfterCreate = false } = {}) => {
    const log = (e) => { say(e); if (stopAfterCreate && e.step === "create") throw new CreatedStop(); };
    try { return await runInFolder(config, { runDir, keyFile, env, log }); } catch (e) { if (e instanceof CreatedStop) return null; throw e; }
  };
  const resumeConfig = (id) => ({ runId: id, asset: "BTC", depositUsdc, keep: false, limits: {}, mode: "live" });
  const finish = () => {
    const record = writeRecord(out, clock.nowMs(), env);
    const was = record.reported;
    const line = { event: "cycle", marketsCreated: record.totals.created - was.created, settledOnTime: record.totals.settledOnTime - was.settledOnTime, held: record.totals.held - was.held };
    return { record, line, reported: () => writeRecord(out, clock.nowMs(), env, record.totals) };
  };

  let open = openRun(runsDir);
  if (open && !open.run.pools[POOL].pda) {
    print(`finishing the create of ${open.id}`);
    await go(resumeConfig(open.id), open.dir, { stopAfterCreate: true });
    writeRecord(out, clock.nowMs(), env);
    open = openRun(runsDir);
  }
  if (open && open.endMs - clock.nowMs() > SETTLE_WINDOW_S * 1000) {
    const min = Math.round((open.endMs - clock.nowMs()) / 60000);
    const wakeMs = open.endMs - SAMPLE_LEAD_S * 1000;
    if (wakeMs + (SETTLE_TAIL_S + TIMEOUT_MARGIN_S) * 1000 - startMs > timeoutS * 1000) {
      print(`open market ${open.id} ends in ${min} min; nothing to do this cycle.`);
      return finish();
    }
    print(`open market ${open.id} ends in ${min} min; waiting to settle it in this cycle.`);
    await clock.sleep(wakeMs - clock.nowMs());
  }
  if (open) {
    const lateByS = Math.floor((clock.nowMs() - (open.endMs - SAMPLE_WINDOW_S * 1000)) / 1000);
    if (!open.run.settlement && lateByS > 0) {
      print(`late: this cycle started ${lateByS} s after the sampling window of ${open.id} opened`);
      try { writeOnce(path.join(open.dir, LATE), JSON.stringify({ startedAt: iso(clock.nowMs()), lateByS })); } catch (e) { if (e.code !== "EEXIST") throw e; }
    }
    print(`settling ${open.id} (ends ${iso(open.endMs).slice(11, 16)}Z)`);
    await go(resumeConfig(open.id), open.dir);
    writeRecord(out, clock.nowMs(), env);
  }

  const b = await balances();
  if (b.usdc < depositUsdc * USDC || b.lamports < MIN_LAMPORTS) {
    const reason = `low balance: ${(b.usdc / USDC).toFixed(2)} mUSDC and ${(b.lamports / 1e9).toFixed(3)} SOL; one market needs ${depositUsdc} mUSDC and ${MIN_LAMPORTS / 1e9} SOL`;
    print(`held: ${reason}`);
    const at = iso(clock.nowMs());
    const id = `skip-${at.replace(/[-:.]/g, "").slice(0, 15)}`;
    writeAtomic(path.join(out, "skips", `${id}.json`), JSON.stringify({ id, pda: null, question: null, strike: null, endTs: null, createdAt: at, createSig: null,
      outcome: null, settledAt: null, settledOnTime: false, held: false, skipped: true, heldReason: reason, resolveSig: null, claimSigs: [] }));
    return finish();
  }

  // The run plans endTs from its own clock reading, just before the create: at least intervalS + END_MARGIN_S + retryS later.
  const minutes = Math.max(MIN_MINUTES, Math.ceil((intervalS + END_MARGIN_S + retryS) / 60));
  const runId = `ao-${iso(clock.nowMs()).replace(/[-:]/g, "").slice(0, 15)}`;
  await go({ ...resumeConfig(runId), minutes }, path.join(runsDir, runId), { stopAfterCreate: true });
  return finish();
}

// Creates a devnet keypair at file (64-byte JSON array, mode 0600, folder 0700) when none exists. Returns the base58
// pubkey, or null when a file is already there. The secret bytes are written to the file only.
function createKeyIfMissing(file) {
  if (fs.existsSync(file)) return null;
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
  const pub = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(file, JSON.stringify([...seed, ...pub]), { flag: "wx", mode: 0o600 }); } catch (e) {
    if (e.code === "EEXIST") return null;
    throw new Error(`key file ${file} could not be created (${e.code ?? "error"})`);
  }
  return b58encode(pub);
}

function checkKeyFile(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { throw new Error(`key file ${file} could not be read (${e.code ?? "error"})`); }
  if (!loadSecret(text)) throw new Error(`key file ${file} is not a valid 64-byte JSON array keypair`);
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
    if (opts.keyFile) {
      if (!deps.balances) require("../src/node/connection.cjs").connectionFromEnv(env); // refuses a mainnet host before a key is made; no RPC call
      const pubkey = createKeyIfMissing(opts.keyFile);
      if (pubkey) {
        print(JSON.stringify({ event: "key", pubkey }));
        print(JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 0, held: 0 }));
        return 0;
      }
      checkKeyFile(opts.keyFile);
    }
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
    const unlock = lockCycle(opts.out);
    process.on("exit", unlock);
    try {
      const { line, reported } = await runCycle(opts, {
        clock: deps.clock ?? require("../src/node/host.cjs").realClock,
        runInFolder: deps.runInFolder ?? require("../src/node/host.cjs").runInFolder,
        balances, print, env,
      });
      print(JSON.stringify(line));
      reported();
    } finally {
      process.off("exit", unlock);
      unlock();
    }
    return 0;
  } catch (e) {
    printErr(`error: ${flat(e.message, env)}`);
    return 1;
  }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code));

const CONSTANTS = { SAMPLE_LEAD_S, SETTLE_TAIL_S, TIMEOUT_MARGIN_S, END_MARGIN_S, END_ROUNDING_S };

module.exports = { CONSTANTS, runCycle, main, parseArgs, loadRecord, writeRecord, processStamp, SCHEMA };
