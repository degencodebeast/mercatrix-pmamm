#!/usr/bin/env node
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runInFolder } = require("../src/node/host.cjs");
const { validate } = require("../src/state.cjs");
const { createChain } = require("../src/chain.cjs");
const { createJournal, memoryStore } = require("../src/intents.cjs");
const { loadKeypairSigner } = require("../src/node/keypair.cjs");
const { connectionFromEnv } = require("../src/node/connection.cjs");
const { liveFeed } = require("../src/node/feed.cjs");
const { makeFault } = require("../src/scripted/fault.cjs");
const { makeTrader } = require("../src/scripted/trader.cjs");
const { checkFunding, evidenceConfig, FAULT_AT_MIN, FAULT_MIN, FAULT_SIZE } = require("../src/scripted/evidence.cjs");

const SOLANA = path.join(os.homedir(), ".config", "solana");
const KEY = path.join(SOLANA, "pmamm-devnet.json");
const TRADER_KEY = path.join(SOLANA, "pmamm-trader-devnet.json");
const RUNS = path.join(__dirname, "..", "runs", "evidence");
const LAST_RUN = path.join(__dirname, "..", "..", "dashboard", "data", "last-run.json");

const secrets = [process.env.HELIUS_API_KEY, process.env.ORBITFLARE_LICENSE_KEY, process.env.RPC_KEY, process.env.RPC_URL].filter(Boolean);
const redact = (s) => {
  let t = String(s);
  for (const k of secrets) t = t.split(k).join("<redacted>");
  t = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>");
  return t.replace(/https?:\/\/[^\s"'<>\\]+/g, (u) => { try { return new URL(u).host; } catch { return "<url>"; } });
};
const say = (o) => console.log(redact(JSON.stringify(o)));

async function main() {
  const ri = process.argv.indexOf("--resume");
  const resuming = ri > 0;
  const runId = resuming ? process.argv[ri + 1] : `a6-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
  const runDir = path.join(RUNS, runId);
  const { connection } = connectionFromEnv(process.env);
  const probe = (file) => createChain({ connection, signer: loadKeypairSigner(file), journal: createJournal(memoryStore()) });
  const mainChain = probe(KEY);
  const traderProbe = probe(TRADER_KEY);
  const [mb, tb] = [await mainChain.balances(), await traderProbe.balances()];
  say({ step: "balances", runId, main: { sol: mb.lamports / 1e9, usdc: mb.usdc / 1e6 }, trader: { sol: tb.lamports / 1e9, usdc: tb.usdc / 1e6 } });
  const funding = checkFunding({ main: mb, trader: tb });
  if (!resuming && !funding.ok) { say({ step: "stop", reason: funding.need }); process.exit(1); }

  let strike;
  let window;
  if (resuming) {
    const saved = JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8"));
    strike = saved.strike;
    window = { fromMs: Date.parse(saved.fault.from), toMs: Date.parse(saved.fault.to) };
  } else {
    const spots = await liveFeed({ asset: "BTC" }).spots();
    if (spots.length !== 2) throw new Error("need both spot sources to pick a strike");
    strike = Math.round((spots[0].price + spots[1].price) / 2 / 10) * 10;
    const t0 = Date.now();
    window = { fromMs: t0 + FAULT_AT_MIN * 60_000, toMs: t0 + (FAULT_AT_MIN + FAULT_MIN) * 60_000 };
  }
  const fault = makeFault({ source: "coinbase", size: FAULT_SIZE, ...window });
  // A failed balance read means no order this minute.
  const balanceRaw = async () => { try { return (await traderProbe.balances()).usdc; } catch (e) { say({ step: "trader balance unavailable", error: e.message }); return 0; } };
  const trader = makeTrader({ strike, rawSpots: fault.rawSpots, balanceRaw });
  const config = evidenceConfig({ runId, strike, fault: fault.config });
  say({ step: "start", runId, strike, fault: fault.config });

  const { run } = await runInFolder(config, { runDir, keyFile: KEY, traderKeyFile: TRADER_KEY, log: (e) => say(e), hooks: { transformSpots: fault.transformSpots, trader } });

  const finalState = JSON.parse(fs.readFileSync(path.join(runDir, "state.json"), "utf8"));
  const errors = validate(finalState);
  const s = run.settlement;
  const perPool = Object.fromEntries(run.poolConfigs.map((p) => [p.id, {
    pda: run.pools[p.id].pda, createSignature: run.pools[p.id].createSignature,
    resolve: s.resolveSignatures[p.id] ?? null, claims: s.claimSignatures[p.id] ?? [], creatorValue: s.settledValues?.[p.id] ?? null,
    trades: run.trades.filter((t) => t.pool === p.id).length,
  }]));
  const checks = {
    stateValid: run.invalidWrites === 0 && errors.length === 0,
    settledOrHeldWithReason: s.status === "resolved" || (typeof s.heldReason === "string" && s.heldReason.length > 0),
    everyTradeHasSignature: run.trades.every((t) => typeof t.signature === "string" && t.signature.length > 0),
    walletCheckOk: s.status !== "resolved" || s.walletCheck?.ok === true,
  };
  say({ step: "result", runId, strike, endTs: run.endTs, settlement: { status: s.status, outcome: s.outcome, averages: s.averages, mean: s.mean, heldReason: s.heldReason },
    pools: perPool, walletCheck: s.walletCheck ?? null, invalidWrites: run.invalidWrites, checks });
  if (errors.length === 0) {
    fs.mkdirSync(path.dirname(LAST_RUN), { recursive: true });
    fs.copyFileSync(path.join(runDir, "state.json"), LAST_RUN);
    say({ step: "copied", to: path.relative(process.cwd(), LAST_RUN) });
  }
  const pass = Object.values(checks).every(Boolean);
  say({ step: pass ? "PASS" : "FAIL" });
  process.exit(pass ? 0 : 1);
}

main().catch((e) => { say({ step: "error", error: e.message, signature: e.signature ?? undefined, status: e.status ?? undefined }); process.exit(1); });
