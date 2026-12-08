#!/usr/bin/env node
"use strict";
// A4 live check: one 7-minute devnet pool, keeping off, from ~/.config/solana/pmamm-devnet.json.
// Usage: npm run live:run            (new run)
//        npm run live:run -- --resume <runId>   (continue a stopped run from its folder)
// Pass if the forecast was saved before the create, every state.json write validated, settlement resolved on the
// 60 s average (or held with a reason), claims landed, and creator value equals the wallet change within 0.00001.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runInFolder } = require("../src/node/host.cjs");
const { validate } = require("../src/state.cjs");
const { sha256 } = require("../src/commit.cjs");
const { createChain } = require("../src/chain.cjs");
const { createJournal, memoryStore } = require("../src/intents.cjs");
const { loadKeypairSigner } = require("../src/node/keypair.cjs");
const { connectionFromEnv } = require("../src/node/connection.cjs");
const { walletAudit } = require("../src/node/walletdelta.cjs");

const KEY = path.join(os.homedir(), ".config", "solana", "pmamm-devnet.json");
const RUNS = path.join(__dirname, "..", "runs", "run-live");
const DEPOSIT = 50;
const MIN_SOL = 0.05;

const secrets = [process.env.HELIUS_API_KEY, process.env.ORBITFLARE_LICENSE_KEY, process.env.RPC_KEY, process.env.RPC_URL].filter(Boolean);
const redact = (s) => {
  let t = String(s);
  for (const k of secrets) t = t.split(k).join("<redacted>");
  return t.replace(/https?:\/\/[^\s"'<>\\]+/g, (u) => { try { return new URL(u).host; } catch { return "<url>"; } });
};
const say = (o) => console.log(redact(JSON.stringify(o)));

async function main() {
  const i = process.argv.indexOf("--resume");
  const runId = i > 0 ? process.argv[i + 1] : `a4-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
  const runDir = path.join(RUNS, runId);

  const { connection } = connectionFromEnv(process.env);
  const probe = createChain({ connection, signer: loadKeypairSigner(KEY), journal: createJournal(memoryStore()) });
  const b0 = await probe.balances();
  say({ step: "balances", runId, wallet: probe.publicKey.toBase58(), sol: b0.lamports / 1e9, usdc: b0.usdc / 1e6 });
  if (i < 0 && (b0.lamports / 1e9 < MIN_SOL || b0.usdc / 1e6 < DEPOSIT + 10)) { say({ step: "stop", reason: `need ${MIN_SOL} SOL and ${DEPOSIT + 10} mUSDC` }); process.exit(1); }

  const config = { runId, minutes: 7, keep: false, depositUsdc: DEPOSIT, mode: "live", notes: "A4 live check: one pool, keeping off." };
  const { run } = await runInFolder(config, { runDir, keyFile: KEY, log: (e) => say(e) });

  const forecast = fs.readFileSync(path.join(runDir, "forecast.json"), "utf8");
  const journal = fs.readFileSync(path.join(runDir, "journal.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const pool = run.pools.mercatrix;
  const createSigned = journal.find((r) => r.id === pool.createIntentId && r.status === "signed");
  const finalState = JSON.parse(fs.readFileSync(path.join(runDir, "state.json"), "utf8"));
  const s = run.settlement;
  const checks = {
    forecastBeforeCreate: run.commit.beforeCreate === true && (await sha256(forecast)) === run.commit.hash
      && Date.parse(run.commit.writtenAt) <= Date.parse(createSigned?.at ?? 0),
    stateValidEveryWrite: run.invalidWrites === 0 && validate(finalState).length === 0,
    settledOrHeldWithReason: s.status === "resolved" ? ["YES", "NO"].includes(s.outcome) : typeof s.heldReason === "string" && s.heldReason.length > 0,
    claimsLanded: s.status !== "resolved" || (s.claimSignatures.mercatrix?.length > 0 && typeof s.resolveSignatures.mercatrix === "string"),
    creatorValueIsWalletChange: s.status !== "resolved" || s.walletCheck?.ok === true,
  };
  say({
    step: "result", runId, pda: pool.pda, strike: run.strike, endTs: run.endTs, plannedEndTs: run.plannedEndTs,
    commit: run.commit.hash, commitWrittenAt: run.commit.writtenAt, createSignedAt: createSigned?.at,
    signatures: { create: pool.createSignature, resolve: s.resolveSignatures.mercatrix ?? null, claims: s.claimSignatures.mercatrix ?? [] },
    settlement: { status: s.status, outcome: s.outcome, averages: s.averages, mean: s.mean, counts: s.counts, attempts: s.attempts, heldReason: s.heldReason,
      candles: s.candles && { coinbase: s.candles.coinbase && { low: s.candles.coinbase.low, high: s.candles.coinbase.high }, kraken: s.candles.kraken && { low: s.candles.kraken.low, high: s.candles.kraken.high } } },
    creatorValue: s.settledValues?.mercatrix ?? null, walletCheck: s.walletCheck ?? null, invalidWrites: run.invalidWrites, checks,
  });
  // The wallet is shared: every USDC move since the start is either the run's own transaction or listed here.
  if (s.status === "resolved") {
    const audit = walletAudit(probe.publicKey);
    const nowUsdc = (await probe.balances()).usdc;
    const all = await audit.signaturesSince(Math.floor(run.startMs / 1000) - 5);
    const ownSet = new Set([pool.createSignature, ...Object.values(s.resolveSignatures), ...Object.values(s.claimSignatures).flat(), ...run.trades.map((t) => t.signature)]);
    const outside = await audit.changes(all.filter((x) => !ownSet.has(x)));
    const outsideChange = Object.values(outside).reduce((a, x) => a + x, 0);
    const rawChange = (nowUsdc - run.walletStart.usdcRaw) / 1e6;
    checks.walletChangeFullyExplained = Math.abs(rawChange - s.walletCheck.ownChange - outsideChange) <= 0.00001;
    say({ step: "wallet audit", rawChange, ownChange: s.walletCheck.ownChange, outsideChange, outside, creatorTotal: s.walletCheck.creatorTotal });
  }
  const pass = Object.values(checks).every(Boolean);
  say({ step: pass ? "PASS" : "FAIL", stateFile: path.relative(process.cwd(), path.join(runDir, "state.json")) });
  process.exit(pass ? 0 : 1);
}

main().catch((e) => { say({ step: "error", error: e.message, signature: e.signature ?? undefined, status: e.status ?? undefined }); process.exit(1); });
