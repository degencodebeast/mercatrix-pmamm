"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { main, loadRecord } = require("../scripts/always-on-cycle.cjs");
const { createRun } = require("../src/run.cjs");
const { runFolderStore } = require("../src/node/host.cjs");
const { fileStore } = require("../src/node/journal.cjs");
const { loadKeypairSigner } = require("../src/node/keypair.cjs");
const { spawnSync } = require("child_process");
const { USDC, T0, recordedFeed, fakeClock, fakeChain } = require("./helpers/replay-fakes.cjs");

const HOUR = 3600_000;

// Simulated wall time each call takes (added after the call returns, as a confirmation wait), so a cycle lasts about
// as long as a real one.
const TYPICAL = { start: 5_000, history: 5_000, spots: 1_000, iv: 2_000, candles: 3_000, balances: 2_000, readPools: 2_000, createMarket: 40_000, resolve: 20_000, claimAll: 20_000 };
const SLOW = { ...TYPICAL, history: 20_000, createMarket: 150_000, resolve: 60_000, claimAll: 60_000 };

function slowed(obj, clock, latency) {
  const out = { ...obj };
  for (const [k, ms] of Object.entries(latency)) {
    if (typeof obj[k] !== "function") continue;
    out[k] = async (...a) => { const r = await obj[k](...a); clock.t += ms; return r; };
  }
  return out;
}

function rig({ crashOn = null, usdc = 1000, latency = null, minutes = 200, gate = null } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "always-on-"));
  const clock = fakeClock();
  const rawFeed = recordedFeed(clock, { minutes });
  const feed = latency ? slowed(rawFeed, clock, latency) : rawFeed;
  const world = { markets: new Map(), lines: [], wallet: { usdc: usdc * USDC, lamports: 1e9 }, n: 0 };
  const chain = (crash) => fakeChain(clock, world, { crashOn: crash });
  let current = chain(crashOn);
  const runInFolder = async (config, { runDir, log }) => {
    if (gate) await gate(config);
    fs.mkdirSync(runDir, { recursive: true });
    const journal = fileStore(path.join(runDir, "journal.jsonl"));
    try {
      const c = latency ? slowed(current, clock, latency) : current;
      const run = await createRun(config, { clock, feed, chain: c, store: runFolderStore(runDir), log }).start();
      return { run, chain: current };
    } finally { journal.close(); }
  };
  const cycle = async (env = {}) => {
    const lines = [];
    const errs = [];
    if (latency) clock.t += latency.start;
    const code = await main(["--out", out], { env: { INTERVAL_S: "3600", ...env }, clock, runInFolder, balances: () => current.balances(), print: (l) => lines.push(l), printErr: (l) => errs.push(l) });
    return { code, lines, errs, record: loadRecord(path.join(out, "record.json")) };
  };
  return { out, clock, world, cycle, heal: () => { current = chain(null); }, sends: () => current.sends };
}

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

test("a cycle with no market creates one and prints the cycle line last", async () => {
  const r = rig();
  const c = await r.cycle();
  assert.equal(c.code, 0);
  assert.equal(r.sends().create, 1);
  assert.equal(c.record.markets.length, 1);
  const m = c.record.markets[0];
  assert.ok(m.pda && m.createSig && m.question.startsWith("BTC above"));
  assert.equal(m.outcome, null);
  const wantEnd = (T0 + 3600_000 + 270_000 + 300_000) / 1000;
  assert.ok(m.endTs >= wantEnd && m.endTs - wantEnd <= 120, `endTs ${m.endTs} vs ${wantEnd}`);
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 1, settledOnTime: 0, held: 0 }));
  assert.deepEqual(c.record.totals, { created: 1, settledOnTime: 0, held: 0, skipped: 0 });
});

test("a cycle far from the end does nothing and creates no second market", async () => {
  const r = rig();
  await r.cycle();
  r.clock.t += 5 * 60_000;
  const c = await r.cycle();
  assert.equal(r.sends().create, 1);
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 0, held: 0 }));
});

test("a cycle near the end settles and claims, then creates the next market", async () => {
  const r = rig();
  await r.cycle();
  r.clock.t = T0 + HOUR;
  const c = await r.cycle();
  assert.equal(c.code, 0);
  assert.equal(r.sends().resolve, 1);
  assert.equal(r.sends().claim, 1);
  assert.equal(r.sends().create, 2);
  assert.equal(c.record.markets.length, 2);
  const [first, next] = c.record.markets;
  assert.ok(["YES", "NO"].includes(first.outcome));
  assert.ok(first.resolveSig && first.claimSigs.length > 0 && first.settledOnTime && !first.held);
  assert.equal(next.outcome, null);
  assert.ok(next.endTs > first.endTs + 3000);
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 1, settledOnTime: 1, held: 0 }));
  assert.deepEqual(c.record.totals, { created: 2, settledOnTime: 1, held: 0, skipped: 0 });
});

test("a cycle killed right after the create send resumes without a second create", async () => {
  const r = rig({ crashOn: (kind) => kind === "create" });
  const killed = await r.cycle();
  assert.equal(killed.code, 1);
  assert.equal(r.world.effects.length, 1);
  r.heal();
  r.clock.t += 5 * 60_000;
  const c = await r.cycle();
  assert.equal(c.code, 0);
  assert.equal(r.world.markets.size, 1);
  assert.equal(r.world.effects.length, 1);
  assert.equal(c.record.markets.length, 1);
  assert.ok(c.record.markets[0].pda);
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 1, settledOnTime: 0, held: 0 }));
});

test("a low balance holds: no market is created and the record says why", async () => {
  const r = rig({ usdc: 5 });
  const c = await r.cycle();
  assert.equal(c.code, 0);
  assert.equal(r.world.markets.size, 0);
  assert.equal(c.record.markets.length, 1);
  assert.equal(c.record.markets[0].held, false);
  assert.equal(c.record.markets[0].skipped, true);
  assert.match(c.record.markets[0].heldReason, /^low balance/);
  assert.ok(c.lines.some((l) => l.startsWith("held: low balance")));
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 0, held: 0 }));
  assert.deepEqual(c.record.totals, { created: 0, settledOnTime: 0, held: 0, skipped: 1 });
});

test("a missing key file path is an error and prints no cycle line", async () => {
  const lines = [];
  const errs = [];
  const code = await main(["--out", fs.mkdtempSync(path.join(os.tmpdir(), "ao-"))], { env: {}, print: (l) => lines.push(l), printErr: (l) => errs.push(l) });
  assert.equal(code, 1);
  assert.equal(lines.length, 0);
  assert.match(errs[0], /KEEPER_KEY_PATH/);
});

test("a mainnet RPC host is refused before anything is sent, and the error does not print the URL", async () => {
  const errs = [];
  const url = "https://mainnet.helius-rpc.com/?api-key=SECRETKEY123";
  const code = await main(["--out", fs.mkdtempSync(path.join(os.tmpdir(), "ao-"))], { env: { RPC_URL: url, KEEPER_KEY_PATH: "/nonexistent/key.json" }, print: () => {}, printErr: (l) => errs.push(l) });
  assert.equal(code, 1);
  assert.match(errs[0], /mainnet/);
  assert.ok(!errs[0].includes("SECRETKEY123"));
});

// The supervisor arms the next tick INTERVAL_S after the previous cycle finishes, so ticks drift by the cycle's own
// length every hour. Settlement must not depend on that drift.
for (const [name, latency] of [["typical", TYPICAL], ["slow", SLOW]]) {
  test(`24 simulated hours with ${name} call times, each tick at finish + interval: every market settles, none held`, async (t) => {
    const r = rig({ latency, minutes: 26 * 60 });
    const startedAt = [];
    while (r.clock.t < T0 + 24 * HOUR) {
      startedAt.push(r.clock.t);
      const c = await r.cycle();
      assert.equal(c.code, 0, c.errs.join("; "));
      r.clock.t += 3600_000;
    }
    const { markets, totals } = loadRecord(path.join(r.out, "record.json"));
    const held = markets.filter((m) => m.held).map((m) => `${m.id}: ${m.heldReason}`);
    assert.deepEqual(held, []);
    assert.equal(totals.held, 0);
    const settled = markets.filter((m) => m.outcome);
    assert.equal(settled.length, markets.length - 1, "every market but the newest settles");
    assert.ok(settled.every((m) => m.settledOnTime));
    assert.ok(startedAt.length >= 20, `${startedAt.length} cycles`);
    const leads = settled.map((m) => m.endTs * 1000 - Math.max(...startedAt.filter((s) => s < m.endTs * 1000)));
    assert.ok(Math.min(...leads) >= 60_000, `the settle cycle starts at least 60 s before endTs: ${leads}`);
    t.diagnostic(`${startedAt.length} cycles, ${markets.length} markets, ${settled.length} settled on time, 0 held; settle cycle starts ${Math.min(...leads) / 1000}-${Math.max(...leads) / 1000} s before endTs`);
  });
}

test("a cycle that starts inside the sampling window holds the market and says the keeper started late", async () => {
  const r = rig();
  const first = await r.cycle();
  r.clock.t = first.record.markets[0].endTs * 1000 - 15_000;
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  const m = c.record.markets[0];
  assert.equal(m.held, true);
  assert.match(m.heldReason, /^Keeper started after the sampling window/);
  assert.equal(r.sends().create, 2);
});

test("a second cycle while one is running is refused and sends nothing", async () => {
  let entered;
  const inside = new Promise((res) => { entered = res; });
  let release;
  const hold = new Promise((res) => { release = res; });
  let first = true;
  const r = rig({ gate: async () => { if (first) { first = false; entered(); await hold; } } });
  const a = r.cycle();
  await inside;
  const b = await r.cycle();
  assert.equal(b.code, 1);
  assert.match(b.errs[0], /another cycle is running/);
  assert.equal(b.lines.filter((l) => l.startsWith("{")).length, 0);
  release();
  const done = await a;
  assert.equal(done.code, 0);
  assert.equal(r.sends().create, 1);
  assert.equal(fs.existsSync(path.join(r.out, "cycle.lock")), false);
});

test("a cycle lock and journal lock left by a killed cycle are cleared and the next cycle finishes the create", async () => {
  const r = rig({ crashOn: (kind) => kind === "create" });
  assert.equal((await r.cycle()).code, 1);
  r.heal();
  const [runId] = fs.readdirSync(path.join(r.out, "runs"));
  const pid = deadPid();
  fs.writeFileSync(path.join(r.out, "cycle.lock"), JSON.stringify({ pid, startedAt: new Date(r.clock.t).toISOString() }));
  fs.writeFileSync(path.join(r.out, "runs", runId, "journal.jsonl.lock"), String(pid));
  r.clock.t += 5 * 60_000;
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  assert.ok(c.record.markets[0].pda);
  assert.equal(r.world.markets.size, 1);
  assert.equal(fs.existsSync(path.join(r.out, "cycle.lock")), false);
});

test("a journal lock held by a live process is never cleared", async () => {
  const r = rig();
  await r.cycle();
  const [runId] = fs.readdirSync(path.join(r.out, "runs"));
  const live = path.join(r.out, "runs", runId, "journal.jsonl.lock");
  fs.writeFileSync(path.join(r.out, "cycle.lock"), JSON.stringify({ pid: deadPid(), startedAt: new Date(r.clock.t).toISOString() }));
  fs.writeFileSync(live, String(process.pid));
  r.clock.t += 20 * 60_000;
  await r.cycle();
  assert.equal(fs.readFileSync(live, "utf8"), String(process.pid));
  fs.rmSync(live);
});

test("a settlement from a cycle that crashed before its create is still counted in the next cycle line", async () => {
  const r = rig({ crashOn: (kind, n) => kind === "create" && n === 2 });
  await r.cycle();
  r.clock.t = T0 + HOUR;
  const crashed = await r.cycle();
  assert.equal(crashed.code, 1);
  assert.equal(r.sends().resolve, 1);
  r.heal();
  r.clock.t += 5 * 60_000;
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 1, settledOnTime: 1, held: 0 }));
  const next = await r.cycle();
  assert.equal(next.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 0, held: 0 }));
});

test("totals count every market ever run, though the record lists only the newest ones", async () => {
  const r = rig({ usdc: 5, minutes: 400 });
  await r.cycle();
  const runs = path.join(r.out, "runs");
  for (let i = 0; i < 205; i++) {
    const id = `ao-old-${String(i).padStart(3, "0")}`;
    const startMs = T0 + (i + 1) * 60_000;
    const endTs = startMs / 1000 + 3600;
    fs.mkdirSync(path.join(runs, id), { recursive: true });
    fs.writeFileSync(path.join(runs, id, "run.json"), JSON.stringify({
      runId: id, status: "done", startMs, endTs, question: "BTC above $1?", strike: 1,
      pools: { mercatrix: { pda: `Old${i}`, createSignature: "c", endTs } },
      settlement: { status: "resolved", outcome: "YES", atMs: endTs * 1000 + 30_000, resolveAtMs: { mercatrix: endTs * 1000 + 40_000 }, resolveSignatures: { mercatrix: "r" }, claimSignatures: { mercatrix: [] } },
    }));
  }
  r.world.wallet.usdc = 1000 * USDC;
  r.clock.t += 300 * 60_000;
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  assert.deepEqual(c.record.totals, { created: 206, settledOnTime: 205, held: 0, skipped: 1 });
  assert.equal(c.record.markets.length, 200);
  assert.equal(c.record.markets.some((m) => m.held), false);
});

test("settledAt is the keeper's recorded resolve time, even when the record is rebuilt hours later", async () => {
  const r = rig();
  await r.cycle();
  r.clock.t = T0 + HOUR;
  const settledCycle = await r.cycle();
  const want = settledCycle.record.markets[0].settledAt;
  assert.ok(Date.parse(want) <= T0 + HOUR + 15 * 60_000);
  fs.rmSync(path.join(r.out, "record.json"));
  r.clock.t += 3 * HOUR;
  const c = await r.cycle();
  const m = c.record.markets[0];
  assert.equal(m.settledAt, want);
  assert.equal(m.settledOnTime, true);
});

test("a malformed key file is an error that does not echo the file's contents", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-key-"));
  const key = path.join(dir, "key.json");
  fs.writeFileSync(key, "SECRETKEYMATERIAL1234567890");
  assert.throws(() => loadKeypairSigner(key), (e) => !/SECRETKEY/.test(e.message) && /key file/.test(e.message));
  const errs = [];
  const code = await main(["--out", dir], { env: { KEEPER_KEY_PATH: key }, print: () => {}, printErr: (l) => errs.push(l) });
  assert.equal(code, 1);
  assert.ok(!errs.join("\n").includes("SECRETKEY"), errs.join("\n"));
});

const ZERO_LINE = JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 0, held: 0 });
const noRpc = () => { throw new Error("RPC must not be called"); };

test("a missing key file is created 0600 in a 0700 folder, the key event and a zero cycle line print, and nothing is sent", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ao-newkey-"));
  const key = path.join(base, "keys", "keeper.json");
  const lines = [];
  const errs = [];
  const code = await main(["--out", path.join(base, "out")], { env: { KEEPER_KEY_PATH: key }, print: (l) => lines.push(l), printErr: (l) => errs.push(l), balances: noRpc, runInFolder: noRpc });
  assert.equal(code, 0, errs.join("\n"));
  assert.equal(fs.statSync(key).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(key)).mode & 0o777, 0o700);
  const bytes = JSON.parse(fs.readFileSync(key, "utf8"));
  assert.equal(bytes.length, 64);
  const signer = loadKeypairSigner(key);
  assert.equal(lines.length, 2);
  const ev = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(ev), ["event", "pubkey"]);
  assert.equal(ev.event, "key");
  assert.equal(ev.pubkey, require("../src/server/_lib/solana.cjs").loadSecret(JSON.stringify(bytes)).address);
  assert.equal(lines.at(-1), ZERO_LINE);
  const seen = [...lines, ...errs].join("\n");
  assert.ok(!seen.includes(JSON.stringify(bytes)) && !seen.includes(Buffer.from(bytes).toString("base64")) && !seen.includes(Buffer.from(bytes.slice(0, 32)).toString("hex")));
  assert.ok(signer);
  assert.ok(!fs.existsSync(path.join(base, "out", "record.json")));
});

test("an existing valid key runs the normal cycle and the key is not touched", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ao-oldkey-"));
  const key = path.join(base, "keeper.json");
  const { Keypair } = require("@solana/web3.js");
  const text = JSON.stringify(Array.from(Keypair.generate().secretKey));
  fs.writeFileSync(key, text, { mode: 0o600 });
  const r = rig();
  const c = await r.cycle({ KEEPER_KEY_PATH: key });
  assert.equal(c.code, 0, c.errs.join("\n"));
  assert.ok(!c.lines.some((l) => l.includes('"event":"key"')));
  assert.equal(JSON.parse(c.lines.at(-1)).event, "cycle");
  assert.equal(fs.readFileSync(key, "utf8"), text);
});

test("a malformed key file exits non-zero, names the path, and prints no contents", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-badkey-"));
  const key = path.join(dir, "key.json");
  fs.writeFileSync(key, "SECRETKEYMATERIAL1234567890");
  const lines = [];
  const errs = [];
  const code = await main(["--out", dir], { env: { KEEPER_KEY_PATH: key }, print: (l) => lines.push(l), printErr: (l) => errs.push(l), balances: noRpc, runInFolder: noRpc });
  assert.notEqual(code, 0);
  assert.ok(errs.join("\n").includes(key));
  assert.ok(!(errs.join("\n") + lines.join("\n")).includes("SECRETKEY"));
  assert.equal(lines.length, 0);
  assert.equal(fs.readFileSync(key, "utf8"), "SECRETKEYMATERIAL1234567890");
});

// A container restart reuses pids, and the first cycle after it may get the very pid its killed predecessor had.
test("a cycle lock and journal lock naming this process's own pid, left before a restart, are cleared", async () => {
  const r = rig({ crashOn: (kind) => kind === "create" });
  assert.equal((await r.cycle()).code, 1);
  r.heal();
  const [runId] = fs.readdirSync(path.join(r.out, "runs"));
  fs.writeFileSync(path.join(r.out, "cycle.lock"), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  fs.writeFileSync(path.join(r.out, "runs", runId, "journal.jsonl.lock"), String(process.pid));
  r.clock.t += 5 * 60_000;
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  assert.ok(c.record.markets[0].pda);
  assert.equal(fs.existsSync(path.join(r.out, "cycle.lock")), false);
});

function liveChild(t) {
  const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => child.kill());
  return child.pid;
}

test("a lock held by another running cycle blocks, even when the wall clock stepped past its start", async (t) => {
  const { processStamp } = require("../scripts/always-on-cycle.cjs");
  const r = rig();
  const pid = liveChild(t);
  await new Promise((res) => setTimeout(res, 100));
  const lock = JSON.stringify({ pid, startedAt: new Date(0).toISOString(), instance: "other", stamp: processStamp(pid) });
  fs.mkdirSync(r.out, { recursive: true });
  fs.writeFileSync(path.join(r.out, "cycle.lock"), lock);
  const c = await r.cycle();
  assert.equal(c.code, 1);
  assert.match(c.errs[0], /another cycle is running/);
  assert.equal(r.sends().create, 0);
  assert.equal(fs.readFileSync(path.join(r.out, "cycle.lock"), "utf8"), lock);
});

test("a lock from a previous boot or container is cleared even when its pid now runs another process", async (t) => {
  const r = rig();
  const pid = liveChild(t);
  fs.mkdirSync(r.out, { recursive: true });
  fs.writeFileSync(path.join(r.out, "cycle.lock"), JSON.stringify({ pid, startedAt: new Date().toISOString(), instance: "old", stamp: "previous-boot:12345" }));
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  assert.equal(r.sends().create, 1);
});

test("a cycle that finds an open market ending within its time budget waits, settles it, then creates the next", async () => {
  const r = rig();
  const first = await r.cycle();
  const endMs = first.record.markets[0].endTs * 1000;
  r.clock.t = endMs - 2500_000;
  const startMs = r.clock.t;
  const c = await r.cycle();
  assert.equal(c.code, 0, c.errs.join("; "));
  assert.equal(r.sends().resolve, 1);
  assert.equal(r.sends().create, 2);
  const [m] = c.record.markets;
  assert.ok(m.settledOnTime && !m.held, JSON.stringify(m));
  assert.ok(r.clock.t - startMs < 3540_000, `cycle took ${(r.clock.t - startMs) / 1000} s`);
});

test("a cycle leaves an open market alone when settling it would outlast the supervisor timeout", async () => {
  for (const [lead, env] of [[3300_000, {}], [2500_000, { TIMEOUT_S: "1800" }]]) {
    const r = rig();
    const first = await r.cycle();
    r.clock.t = first.record.markets[0].endTs * 1000 - lead;
    const c = await r.cycle(env);
    assert.equal(c.code, 0, c.errs.join("; "));
    assert.equal(r.sends().resolve, 0);
    assert.equal(r.sends().create, 1);
  }
});

test("a held reason is redacted before it reaches the public record", async () => {
  const url = "https://devnet.helius-rpc.com/?api-key=SECRETKEY123";
  const r = rig();
  await r.cycle();
  const id = "ao-held-000";
  const startMs = T0 - HOUR;
  const endTs = startMs / 1000 + 3600;
  fs.mkdirSync(path.join(r.out, "runs", id), { recursive: true });
  fs.writeFileSync(path.join(r.out, "runs", id, "run.json"), JSON.stringify({
    runId: id, status: "done", startMs, endTs, question: "BTC above $1?", strike: 1,
    pools: { mercatrix: { pda: "Held1", createSignature: "c", endTs } },
    settlement: { status: "held", heldReason: `spot read failed: fetch ${url} -> 503 (key SECRETKEY123)` },
  }));
  r.clock.t += 20 * 60_000;
  const c = await r.cycle({ RPC_URL: url, HELIUS_API_KEY: "SECRETKEY123" });
  assert.equal(c.code, 0, c.errs.join("; "));
  const text = fs.readFileSync(path.join(r.out, "record.json"), "utf8");
  assert.ok(!text.includes("SECRETKEY123") && !text.includes("helius"), text);
  assert.match(c.record.markets.find((m) => m.id === id).heldReason, /^spot read failed/);
});

// The supervisor (ops/always-on/supervisor.cjs) arms the next tick INTERVAL_S after a cycle that exits 0, RETRY_S
// (300 s) after one that fails, up to three retries in a row, and kills a cycle after INTERVAL_S - 60 s.
function prng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

for (const p of [0.05, 0.2]) {
  test(`48 simulated hours with ${p * 100}% of cycles crashing right after their create: markets still settle`, async (t) => {
    const rand = prng(7);
    const r = rig({ latency: TYPICAL, minutes: 50 * 60, crashOn: (kind) => kind === "create" && rand() < p });
    let fails = 0;
    let crashes = 0;
    let longest = 0;
    while (r.clock.t < T0 + 48 * HOUR) {
      const start = r.clock.t;
      const c = await r.cycle();
      longest = Math.max(longest, r.clock.t - start);
      if (c.code === 0) { fails = 0; r.clock.t += 3600_000; continue; }
      crashes++;
      fails++;
      r.clock.t += fails <= 3 ? 300_000 : 3600_000;
    }
    const { markets, totals } = loadRecord(path.join(r.out, "record.json"));
    const held = markets.filter((m) => m.held).length;
    t.diagnostic(`p=${p}: ${crashes} crashes, ${markets.length} markets, ${totals.settledOnTime} settled on time, ${held} held; longest cycle ${Math.round(longest / 1000)} s`);
    assert.ok(longest < 3540_000, `a cycle ran ${longest / 1000} s, past the supervisor timeout`);
    assert.equal(held, 0, `${held} held of ${markets.length} after ${crashes} crashes`);
  });
}
