"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { main, loadRecord } = require("../scripts/always-on-cycle.cjs");
const { createRun } = require("../src/run.cjs");
const { runFolderStore } = require("../src/node/host.cjs");
const { USDC, T0, recordedFeed, fakeClock, fakeChain } = require("./helpers/replay-fakes.cjs");

const HOUR = 3600_000;

function rig({ crashOn = null, usdc = 1000 } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "always-on-"));
  const clock = fakeClock();
  const feed = recordedFeed(clock, { minutes: 200 });
  const world = { markets: new Map(), lines: [], wallet: { usdc: usdc * USDC, lamports: 1e9 }, n: 0 };
  const chain = (crash) => fakeChain(clock, world, { crashOn: crash });
  let current = chain(crashOn);
  const runInFolder = async (config, { runDir, log }) => {
    const run = await createRun(config, { clock, feed, chain: current, store: runFolderStore(runDir), log }).start();
    return { run, chain: current };
  };
  const cycle = async () => {
    const lines = [];
    const errs = [];
    const code = await main(["--out", out], { env: { INTERVAL_S: "3600" }, clock, runInFolder, balances: () => current.balances(), print: (l) => lines.push(l), printErr: (l) => errs.push(l) });
    return { code, lines, errs, record: loadRecord(path.join(out, "record.json")) };
  };
  return { out, clock, world, cycle, heal: () => { current = chain(null); }, sends: () => current.sends };
}

test("a cycle with no market creates one and prints the cycle line last", async () => {
  const r = rig();
  const c = await r.cycle();
  assert.equal(c.code, 0);
  assert.equal(r.sends().create, 1);
  assert.equal(c.record.markets.length, 1);
  const m = c.record.markets[0];
  assert.ok(m.pda && m.createSig && m.question.startsWith("BTC above"));
  assert.equal(m.outcome, null);
  const wantEnd = (T0 + 3600_000 + 180_000) / 1000;
  assert.ok(m.endTs >= wantEnd && m.endTs - wantEnd <= 60, `endTs ${m.endTs} vs ${wantEnd}`);
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 1, settledOnTime: 0, held: 0 }));
  assert.deepEqual(c.record.totals, { created: 1, settledOnTime: 0, held: 0 });
});

test("a cycle far from the end does nothing and creates no second market", async () => {
  const r = rig();
  await r.cycle();
  r.clock.t += 20 * 60_000;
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
  assert.deepEqual(c.record.totals, { created: 2, settledOnTime: 1, held: 0 });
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
  assert.equal(c.record.markets[0].held, true);
  assert.match(c.record.markets[0].heldReason, /^low balance/);
  assert.ok(c.lines.some((l) => l.startsWith("held: low balance")));
  assert.equal(c.lines.at(-1), JSON.stringify({ event: "cycle", marketsCreated: 0, settledOnTime: 0, held: 1 }));
  assert.deepEqual(c.record.totals, { created: 0, settledOnTime: 0, held: 1 });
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
