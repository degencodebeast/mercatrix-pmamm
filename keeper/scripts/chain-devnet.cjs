#!/usr/bin/env node
"use strict";
// A3 live check on devnet: create a 7-minute market, one USDC swap, one fee-free YES->NO swap whose process is
// killed right after the send, a restart with the same intent (must not send again), resolve, claim.
// Pass: every action has a signature, the restart sends nothing, and the creator's mUSDC change equals minus the
// DAO half of the USDC-leg fee and the accounting.cjs total, each within 0.00001.
// Usage: node --env-file=.env scripts/chain-devnet.cjs. Prints statuses, signatures and deltas only.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createChain } = require("../src/chain.cjs");
const { createJournal, intentId, actionIntentId } = require("../src/intents.cjs");
const { fileStore } = require("../src/node/journal.cjs");
const { loadKeypairSigner } = require("../src/node/keypair.cjs");
const { connectionFromEnv } = require("../src/node/connection.cjs");
const { creatorValue } = require("../src/accounting.cjs");

const KEY = path.join(os.homedir(), ".config", "solana", "pmamm-devnet.json");
const RUN_DIR = path.join(__dirname, "..", "runs", "chain-devnet");
const USDC = 1_000_000;
const BUY_RAW = 5 * USDC;
const DEPOSIT = 50;
const MIN_SOL = 0.05;
const MIN_USDC = DEPOSIT + 10;
const TOL = 0.00001;

const secrets = [process.env.HELIUS_API_KEY, process.env.ORBITFLARE_LICENSE_KEY, process.env.RPC_KEY, process.env.RPC_URL].filter(Boolean);
const redact = (s) => {
  let t = String(s);
  for (const k of secrets) t = t.split(k).join("<redacted>");
  return t.replace(/https?:\/\/[^\s"'<>]+/g, (u) => { try { return new URL(u).host; } catch { return "<url>"; } }).slice(0, 300);
};
const say = (o) => console.log(JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeChain(journalFile, onAppend) {
  const { connection, host } = connectionFromEnv(process.env);
  const store = fileStore(journalFile);
  const journal = createJournal({ load: store.load, append: (line) => { store.append(line); onAppend?.(JSON.parse(line)); } });
  return { chain: createChain({ connection, signer: loadKeypairSigner(KEY), journal }), connection, host, journal, close: store.close };
}

// Child: send the YES->NO swap, then die by SIGKILL the moment the journal records it as sent.
async function child([journalFile, pda, amountIn, id]) {
  const { chain } = makeChain(journalFile, (rec) => { if (rec.status === "sent") process.kill(process.pid, "SIGKILL"); });
  await chain.swap({ pda, direction: "yesToNo", amountIn: Number(amountIn), intentId: id });
  process.exit(3); // reaching here means the kill did not happen
}

function runChild(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [__filename, "--child", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    p.on("exit", (code, signal) => resolve({ code, signal, err: redact(err.split("\n").filter((l) => !/punycode|trace-deprecation/.test(l)).join(" ").trim()) }));
  });
}

async function main() {
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const journalFile = path.join(RUN_DIR, `${runId}.jsonl`);
  const { chain, host, close } = makeChain(journalFile);
  say({ step: "rpc", host, wallet: chain.publicKey.toBase58() });

  const b0 = await chain.balances();
  const sol0 = b0.lamports / 1e9;
  say({ step: "balances", sol: sol0, usdc: b0.usdc / USDC });
  if (sol0 < MIN_SOL || b0.usdc / USDC < MIN_USDC) { say({ step: "stop", reason: `need ${MIN_SOL} SOL and ${MIN_USDC} mUSDC` }); process.exit(1); }

  const sigs = {};
  const name = `mercatrix chain ${runId.slice(0, 16)}`;
  const idCreate = await actionIntentId(runId, "createMarket", name, Math.floor(Date.now() / 1000) + 420);
  const created = await chain.createMarket({ name, durationSecs: 420, seedBps: 3000, depositUsdc: DEPOSIT, intentId: idCreate });
  sigs.create = created.signature;
  say({ step: "create", status: "confirmed", pda: created.pda, signature: created.signature });
  const startS = Math.floor(Date.now() / 1000) - 30;

  const idA = await intentId(runId, created.pda, 1, "usdcToYes", BUY_RAW);
  const a = await chain.swap({ pda: created.pda, direction: "usdcToYes", amountIn: BUY_RAW, intentId: idA });
  sigs.swapUsdc = a.signature;
  say({ step: "swap usdcToYes 5", status: a.status, minOut: a.minOut, quotedOut: a.quotedOut, signature: a.signature });

  const held = await chain.balances(created.pda);
  const amountB = Math.floor(held.yes / 2);
  const idB = await intentId(runId, created.pda, 2, "yesToNo", amountB);
  close(); // the child takes the journal lock; its SIGKILL leaves the lock behind
  const killed = await runChild([journalFile, created.pda, String(amountB), idB]);
  // The child has exited, so its lock is stale. The journal never takes over a lock, so remove it here.
  fs.rmSync(`${journalFile}.lock`, { force: true });
  say({ step: "removed the killed child's journal lock", file: `${path.basename(journalFile)}.lock` });
  const restart = makeChain(journalFile);
  const recB = restart.journal.get(idB);
  say({ step: "swap yesToNo (child killed after send)", exit: killed.code, signal: killed.signal, journal: recB?.status ?? null, signature: recB?.signature ?? null, err: killed.err || undefined });
  if (killed.signal !== "SIGKILL" || recB?.status !== "sent") throw new Error("child was not killed right after the send");

  let sends = 0;
  const send = restart.connection.sendRawTransaction.bind(restart.connection);
  restart.connection.sendRawTransaction = (...x) => { sends++; return send(...x); };
  const b = await restart.chain.swap({ pda: created.pda, direction: "yesToNo", amountIn: amountB, intentId: idB });
  sigs.swapYesToNo = b.signature;
  const sendsOnRestart = sends;
  say({ step: "restart same intent", status: b.status, sent: b.sent, sendsOnRestart, signature: b.signature, sameSignature: b.signature === recB.signature });

  await sleep(3000);
  const seen = await restart.chain.recentSignatures(created.pda, startS);
  say({ step: "recentSignatures", count: seen.length, allByWallet: seen.every((s) => s.signer === chain.publicKey.toBase58()), expected: [sigs.create, sigs.swapUsdc, sigs.swapYesToNo].every((s) => seen.some((x) => x.signature === s)) });

  const wait = held.endTs * 1000 - Date.now() + 8000;
  say({ step: "waiting", secs: Math.round(wait / 1000) });
  await sleep(Math.max(wait, 0));

  sigs.resolve = await restart.chain.resolve(created.pda, "no", await actionIntentId(runId, "resolve", created.pda));
  say({ step: "resolve no", status: "confirmed", signature: sigs.resolve });

  const pre = await restart.chain.balances(created.pda);
  const feeRaw = Math.floor((BUY_RAW * 200) / 10_000);
  const creatorFeeRaw = feeRaw / 2;
  const cv = creatorValue({
    deposit: DEPOSIT, vaultUsdc: pre.vault / USDC, yesSupply: pre.yesSupply / USDC, noSupply: pre.noSupply / USDC,
    wallet: { yes: pre.yes / USDC, no: pre.no / USDC }, keeperUsdcNet: -BUY_RAW / USDC, feeShare: creatorFeeRaw / USDC, yesPrice: 0,
  });

  sigs.claims = await restart.chain.claimAll(created.pda, await actionIntentId(runId, "claimAll", created.pda));
  say({ step: "claimAll", status: "confirmed", signatures: sigs.claims });

  const b1 = await restart.chain.balances(created.pda);
  const delta = (b1.usdc - b0.usdc) / USDC;
  const daoHalf = (feeRaw - creatorFeeRaw) / USDC;
  const checks = {
    everyActionSigned: [sigs.create, sigs.swapUsdc, sigs.swapYesToNo, sigs.resolve, ...sigs.claims].every((s) => typeof s === "string" && s.length >= 64) && sigs.claims.length > 0,
    noSecondSend: sendsOnRestart === 0 && b.sent === false && b.signature === recB.signature,
    deltaIsMinusDaoHalf: Math.abs(delta + daoHalf) <= TOL,
    deltaIsAccountingTotal: Math.abs(delta - cv.total) <= TOL,
  };
  say({ step: "result", creatorDelta: +delta.toFixed(6), minusDaoHalf: -daoHalf, accountingTotal: +cv.total.toFixed(6), lpClaim: +cv.lpClaim.toFixed(6), solSpent: +(sol0 - b1.lamports / 1e9).toFixed(6), leftoverYes: b1.yes, leftoverNo: b1.no, checks });
  const pass = Object.values(checks).every(Boolean);
  say({ step: pass ? "PASS" : "FAIL" });
  process.exit(pass ? 0 : 1);
}

if (process.argv[2] === "--child") child(process.argv.slice(3)).catch((e) => { process.stderr.write(redact(e.message)); process.exit(2); });
else main().catch((e) => { say({ step: "error", error: redact(e.message), signature: e.signature ?? undefined, status: e.status ?? undefined }); process.exit(1); });
