"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cli = require("../src/cli.cjs");
const { createRun } = require("../src/run.cjs");
const { seedPool, quoteSwap, FEE_BPS } = require("../src/curve.cjs");

const USDC = 1e6;
const T0 = Date.UTC(2026, 11, 8, 10, 0, 7);
const GOOD = ["create", "--asset", "BTC", "--strike", "100000", "--minutes", "7", "--deposit", "200", "--keypair", "/nonexistent/key.json"];

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cli-test-"));
const capture = () => { const out = []; const err = []; return { out, err, print: (l) => out.push(l), printErr: (l) => err.push(l) }; };

function fakeClock(t = T0) {
  const c = { t, nowMs: () => c.t, sleep: async (ms) => { c.t += Math.max(0, ms); } };
  return c;
}

function recordedFeed(clock, { jumpAtS = 120, jump = 0.004 } = {}) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 - 0.5; };
  const rows = [];
  let p = 100_000;
  for (let s = -300 * 60; s <= 20 * 60 + 300; s++) {
    p *= 1 + rnd() * 0.0004 + (s === jumpAtS ? jump : 0);
    rows.push({ atMs: T0 + s * 1000, coinbase: p, kraken: p * (1 + rnd() * 0.0002) });
  }
  const at = (t) => { let i = 0; while (i + 1 < rows.length && rows[i + 1].atMs <= t) i++; return rows[i]; };
  return {
    spots: async () => { const r = at(clock.nowMs()); return [{ source: "coinbase", price: r.coinbase, atMs: r.atMs }, { source: "kraken", price: r.kraken, atMs: r.atMs }]; },
    history: async (asOfMs) => { const out = []; for (let t = Math.floor(asOfMs / 60_000) * 60_000 - 120 * 60_000; t + 60_000 <= asOfMs; t += 60_000) out.push({ price: at(t + 60_000).coinbase, atMs: t + 60_000 }); return out; },
    iv: async () => ({ markIv: 0.6, markIvAtMs: clock.nowMs() - 1000 }),
    candles: async ({ startMs }) => {
      const inMin = rows.filter((r) => r.atMs >= startMs && r.atMs < startMs + 60_000);
      const c = (src) => ({ low: Math.min(...inMin.map((r) => r[src])), high: Math.max(...inMin.map((r) => r[src])), url: "recorded" });
      return { coinbase: c("coinbase"), kraken: c("kraken") };
    },
  };
}

function fakeChain(clock) {
  const sends = { create: 0, swap: 0, resolve: 0, claim: 0 };
  const wallet = { usdc: 1000 * USDC };
  let m = null;
  const nowS = () => Math.floor(clock.nowMs() / 1000);
  return {
    sends, publicKey: { toBase58: () => "FakeWallet" },
    balances: async (pda) => (pda == null ? { lamports: 1e9, usdc: wallet.usdc } : { lamports: 1e9, usdc: wallet.usdc, yes: m.yes, no: m.no, vault: m.vault, yesSupply: m.yesSupply, noSupply: m.noSupply }),
    readPools: async (pdas) => pdas.map((pda) => ({ ...m.pool, pda })),
    createMarket: async ({ durationSecs, seedBps, depositUsdc }) => {
      sends.create++;
      m = { pool: seedPool({ price: seedBps / 1e4, depositRaw: depositUsdc * USDC, nowS: nowS(), endTs: nowS() + durationSecs }), vault: depositUsdc * USDC, yesSupply: 0, noSupply: 0, yes: 0, no: 0 };
      wallet.usdc -= depositUsdc * USDC;
      return { pda: "Pda0", signature: "S1", sent: true };
    },
    swap: async ({ direction, amountIn }) => {
      sends.swap++;
      const q = quoteSwap(m.pool, direction, amountIn, nowS());
      m.pool = q.after;
      const fee = Math.floor((amountIn * FEE_BPS) / 10_000);
      wallet.usdc -= amountIn; wallet.usdc += fee - Math.floor(fee / 2); m.vault += amountIn - fee;
      if (direction === "usdcToYes") { m.yesSupply += q.out; m.yes += q.out; } else { m.noSupply += q.out; m.no += q.out; }
      return { signature: `T${sends.swap}`, quotedOut: q.out };
    },
    resolve: async (pda, side) => { sends.resolve++; m.pool = { ...m.pool, resolved: true, winningSide: side === "yes" ? 1 : 2 }; return "R1"; },
    claimAll: async () => {
      sends.claim++;
      m.yes += m.vault - m.yesSupply; m.no += m.vault - m.noSupply; m.yesSupply = m.vault; m.noSupply = m.vault;
      const won = m.pool.winningSide === 1 ? "yes" : "no";
      wallet.usdc += m[won]; m.vault -= m[won]; m[`${won}Supply`] -= m[won]; m[won] = 0;
      return ["C1"];
    },
    recentSignatures: async () => [],
  };
}

function memoryRunStore() {
  const f = new Map();
  const json = (k) => (f.has(k) ? JSON.parse(f.get(k)) : null);
  return {
    samplesFile: "samples", loadRun: () => json("run"), saveRun: (r) => f.set("run", JSON.stringify(r)),
    loadSamples: () => json("s"), saveSamples: (s) => f.set("s", JSON.stringify(s)),
    readCommit: () => f.get("c") ?? null, writeCommit: (t) => f.set("c", t), writeState: () => {},
  };
}

test("parse: a full create command", () => {
  const { command, flags } = cli.parseArgs([...GOOD, "--keep", "--max-trade", "5", "--dry-run"]);
  assert.equal(command, "create");
  assert.equal(flags.keep, true);
  assert.equal(flags["max-trade"], "5");
  const o = cli.createOptions({ ...flags, "dry-run": undefined });
  assert.deepEqual(o.limits, { maxTrade: 5 * USDC });
  assert.equal(o.keep, true);
  assert.equal(o.depositUsdc, 200);
});

test("parse: keeping is off by default and asset defaults to BTC", () => {
  const o = cli.createOptions(cli.parseArgs(GOOD.filter((x, i) => i < 1 || i > 2)).flags);
  assert.equal(o.keep, false);
  assert.equal(o.asset, "BTC");
});

test("parse: errors are clear", () => {
  const bad = (argv, re) => assert.throws(() => cli.createOptions(cli.parseArgs(argv).flags), re);
  const withFlag = (name, value) => { const a = [...GOOD]; const i = a.indexOf(name); a[i + 1] = value; return a; };
  assert.throws(() => cli.parseArgs([]), /missing command/);
  assert.throws(() => cli.parseArgs(["keep"]), /unknown command/);
  assert.throws(() => cli.parseArgs([...GOOD, "--bogus", "1"]), /unknown flag --bogus/);
  assert.throws(() => cli.parseArgs([...GOOD, "--strike", "5"]), /given twice/);
  assert.throws(() => cli.parseArgs(["create", "--strike"]), /needs a value/);
  assert.throws(() => cli.parseArgs(["create", "--strike", "--minutes", "7"]), /needs a value/);
  bad(withFlag("--asset", "ETH"), /BTC only/);
  bad(withFlag("--minutes", "6"), /at least 7/);
  bad(withFlag("--minutes", "7.5"), /whole number/);
  bad(withFlag("--strike", "abc"), /--strike must be a positive number/);
  bad(withFlag("--deposit", "0"), /--deposit must be a positive number/);
  bad([...GOOD, "--min-edge", "2"], /fraction/);
  bad(GOOD.slice(0, -2), /--keypair is required/);
  bad(GOOD.filter((x, i) => i < 5 || i > 6), /--minutes is required/);
});

test("parse: --dry-run does not need a key", () => {
  const o = cli.createOptions(cli.parseArgs([...GOOD.slice(0, -2), "--dry-run"]).flags);
  assert.equal(o.keyFile, null);
});

test("a usage error exits 2 and prints no key path", async () => {
  const io = capture();
  const code = await cli.main(["create", "--strike", "1"], io);
  assert.equal(code, 2);
  assert.match(io.err.join("\n"), /error: --minutes is required/);
});

test("mainnet RPC URLs are refused before any request or key read", async () => {
  for (const url of ["https://api.mainnet-beta.solana.com", "https://mainnet.helius-rpc.com/?api-key=SECRETKEY", "https://example.com/rpc", "http://api.devnet.solana.com"]) {
    const io = capture();
    let touched = 0;
    const feed = new Proxy({}, { get: () => () => { touched++; } });
    const code = await cli.main([...GOOD.slice(0, -2), "--dry-run"], { ...io, env: { RPC_URL: url }, feed, runInFolder: () => { touched++; } });
    assert.equal(code, 2, url);
    assert.equal(touched, 0, url);
    assert.ok(!io.err.join("\n").includes("SECRETKEY"));
  }
  const io = capture();
  let touched = 0;
  const code = await cli.main(GOOD, { ...io, env: { RPC_URL: "https://api.mainnet-beta.solana.com" }, runInFolder: () => { touched++; } });
  assert.equal(code, 2);
  assert.equal(touched, 0);
});

test("a live create with a missing key file stops before the run starts", async () => {
  const io = capture();
  let touched = 0;
  const code = await cli.main(GOOD, { ...io, env: {}, runInFolder: () => { touched++; } });
  assert.equal(code, 2);
  assert.equal(touched, 0);
  assert.match(io.err.join("\n"), /key file does not exist/);
});

test("--dry-run sends nothing: zero sends, the forecast and decisions are printed, no key is read", async () => {
  const io = capture();
  const clock = fakeClock();
  const chain = cli.stubChain(clock);
  const code = await cli.main([...GOOD.slice(0, -2), "--dry-run", "--keep"], { ...io, env: {}, clock, feed: recordedFeed(clock), chain, steps: 4 });
  assert.equal(code, 0, io.err.join("\n"));
  assert.deepEqual(chain.sends, { swap: 0, resolve: 0, claim: 0 });
  const text = io.out.join("\n");
  assert.match(text, /forecast: strike 100000, fair 0\.\d+/);
  assert.match(text, /forecast hash: sha256:[0-9a-f]{64}/);
  assert.match(text, /market \(simulated, nothing sent\)/);
  assert.equal(io.out.filter((l) => l.startsWith("decision:")).length, 4);
  assert.match(text, /nothing was sent \(swaps 0, resolves 0, claims 0\)/);
  assert.ok(!/signature/i.test(text.replace(/forecast hash/g, "")));
});

test("--dry-run refuses every send even if the run asked for one", async () => {
  const clock = fakeClock();
  const chain = cli.stubChain(clock);
  await assert.rejects(chain.swap(), /dry run/);
  await assert.rejects(chain.resolve(), /dry run/);
  await assert.rejects(chain.claimAll(), /dry run/);
  assert.deepEqual(chain.sends, { swap: 1, resolve: 1, claim: 1 });
});

test("stop writes the stop file by run id or by market address, and rejects unknown ids", async () => {
  const out = tmp();
  const dir = path.join(out, "cli-1");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify({ pools: { mercatrix: { pda: "PdaAbc123" } } }));
  const io = capture();
  assert.equal(await cli.main(["stop", "--market", "cli-1", "--out", out], io), 0);
  assert.ok(fs.existsSync(cli.stopFile(dir)));
  fs.rmSync(cli.stopFile(dir));
  assert.equal(await cli.main(["stop", "--market", "PdaAbc123", "--out", out], io), 0);
  assert.ok(fs.existsSync(cli.stopFile(dir)));
  const bad = capture();
  assert.equal(await cli.main(["stop", "--market", "nope", "--out", out], bad), 2);
  assert.match(bad.err.join("\n"), /no run found/);
  assert.equal(await cli.main(["stop", "--out", out], capture()), 2);
  assert.equal(await cli.main(["stop", "--market", "../x", "--out", out], capture()), 2);
});

async function runWith({ stop }) {
  const out = tmp();
  const dir = path.join(out, "cli-1");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "run.json"), "{}");
  if (stop) assert.equal(await cli.main(["stop", "--market", "cli-1", "--out", out], capture()), 0);
  const clock = fakeClock();
  const chain = fakeChain(clock);
  const config = { runId: "cli-1", minutes: 20, keep: true, depositUsdc: 200, limits: { maxTrade: 20 * USDC, maxLoss: 50 * USDC, minEdge: 0.003 }, settleDelayMs: 0 };
  const run = await createRun(config, { clock, feed: recordedFeed(clock), chain, store: memoryRunStore(), stopRequested: () => fs.existsSync(cli.stopFile(dir)) }).start();
  return { run, chain };
}

test("the stop file stops trading but the market still settles and claims", async () => {
  const control = await runWith({ stop: false });
  assert.ok(control.run.trades.length > 0, "control: the keeper trades without a stop file");
  const stopped = await runWith({ stop: true });
  assert.equal(stopped.chain.sends.swap, 0);
  assert.equal(stopped.run.controls.status, "Stopped by creator");
  assert.equal(stopped.run.settlement.status, "resolved");
  assert.equal(stopped.chain.sends.resolve, 1);
  assert.equal(stopped.chain.sends.claim, 1);
});
