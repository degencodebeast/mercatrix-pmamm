#!/usr/bin/env node
"use strict";
// Read-only. Rebuilds the creator values and walletCheck of a finished evidence run from chain history plus
// the run folder's run.json, with the accounting in src/accounting.cjs. It sends no transaction and never
// writes into the run folder.
//
//   node --env-file=.env scripts/recompute-run.cjs --run runs/evidence/<runId> --out <state.json>
//
// For each pool it reads from chain (Helius first when HELIUS_API_KEY is set, public devnet last):
//   - the create transaction: the deposit is the creator's mUSDC change
//   - the claimLpResiduals transaction: the LP claim is the creator's YES and NO change,
//     and the wallet's YES and NO before the claim are the balances the run read at settlement
// From run.json it takes the keeper's recorded USDC net and fee share per pool (their sum over the run is
// checked against the chain by walletCheck). walletChange is the wallet balance read at the end of the run;
// it cannot be read again later, so it is copied as recorded.
const fs = require("fs");
const path = require("path");
const { Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { PROGRAM_ID, USDC_MINT, createChain, keypairSigner } = require("../src/chain.cjs");
const { creatorValue } = require("../src/accounting.cjs");
const { createJournal, memoryStore } = require("../src/intents.cjs");
const { walletAudit, retryRateLimit } = require("../src/node/walletdelta.cjs");
const { historyFromEnv } = require("../src/node/connection.cjs");
const state = require("../src/state.cjs");

const USDC = 1e6;
const argOf = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const runDir = argOf("--run");
const outFile = argOf("--out");
if (!runDir || !outFile) { console.error("usage: recompute-run.cjs --run <run folder> --out <state.json>"); process.exit(2); }
if (path.resolve(outFile).startsWith(path.resolve(runDir) + path.sep)) { console.error("refused: --out must be outside the run folder"); process.exit(2); }

const run = JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8"));
const written = JSON.parse(fs.readFileSync(path.join(runDir, "state.json"), "utf8"));
const s = run.settlement;
if (s?.status !== "resolved") { console.error("refused: the run is not resolved"); process.exit(2); }

const history = historyFromEnv(process.env);
const connections = history.ordered;
const dummy = keypairSigner(Keypair.generate());
const sdk = PmAmmClient.fromProvider(new AnchorProvider(connections[0], dummy, { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);

async function txOf(signature) {
  let last;
  for (const c of connections) {
    try {
      return await retryRateLimit(async () => {
        const t = await c.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        if (!t?.meta) throw new Error(`transaction ${signature} not found`);
        return t;
      });
    } catch (e) { last = e; }
  }
  throw last;
}

const feePayer = (tx) => { const m = tx.transaction.message; return (m.staticAccountKeys ?? m.accountKeys)[0].toBase58(); };
// Raw change of one owner's balance of one mint in one transaction.
function change(tx, owner, mint) {
  const sum = (list) => (list ?? []).filter((b) => b.owner === owner && b.mint === mint.toBase58()).reduce((a, b) => a + Number(b.uiTokenAmount.amount), 0);
  return { pre: sum(tx.meta.preTokenBalances), delta: sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances) };
}

async function main() {
  const yesPrice = s.outcome === "YES" ? 1 : 0;
  const ids = run.poolConfigs.map((p) => p.id);
  const owner = feePayer(await txOf(run.pools[ids[0]].createSignature));
  const traderTrade = run.trades.find((t) => t.actor === "Scripted trader");
  const trader = traderTrade ? feePayer(await txOf(traderTrade.signature)) : null;

  const settledValues = {};
  const poolInputs = {};
  for (const id of ids) {
    const pool = run.pools[id];
    const market = new PublicKey(pool.pda);
    const [yesMint, noMint] = [sdk.yesMint(market), sdk.noMint(market)];
    const create = await txOf(pool.createSignature);
    const deposit = -change(create, owner, USDC_MINT).delta;
    const lpSig = (s.claimSignatures[id] ?? [])[0];
    if (!lpSig) throw new Error(`pool ${id}: no claimLpResiduals signature`);
    const lpTx = await txOf(lpSig);
    const y = change(lpTx, owner, yesMint);
    const n = change(lpTx, owner, noMint);
    poolInputs[id] = { depositRaw: deposit, lpYesRaw: y.delta, lpNoRaw: n.delta, walletYesRaw: y.pre, walletNoRaw: n.pre };
    settledValues[id] = creatorValue({
      deposit: deposit / USDC, lp: { yes: y.delta / USDC, no: n.delta / USDC }, wallet: { yes: y.pre / USDC, no: n.pre / USDC },
      keeperUsdcNet: pool.keeperUsdcNetRaw / USDC, feeShare: pool.feeShareRaw / USDC, yesPrice,
    });
    await sleep(300);
  }

  // The same signature list the run used for its own walletCheck.
  const own = [
    ...ids.map((id) => run.pools[id].createSignature), ...run.trades.map((t) => t.signature),
    ...Object.values(s.resolveSignatures), ...Object.values(s.claimSignatures).flat(),
  ].filter(Boolean);
  const changes = await walletAudit(owner, connections).changes(own);
  const ownChange = Object.values(changes).reduce((a, x) => a + x, 0);

  // Per pool: the creator value against the wallet's own mUSDC change in that pool's transactions.
  const poolOf = new Map();
  for (const id of ids) {
    poolOf.set(run.pools[id].createSignature, id);
    for (const sig of [s.resolveSignatures[id], ...(s.claimSignatures[id] ?? [])]) if (sig) poolOf.set(sig, id);
  }
  for (const t of run.trades) if (t.signature) poolOf.set(t.signature, t.pool);
  const perPool = {};
  for (const id of ids) {
    const poolChange = own.filter((sig) => poolOf.get(sig) === id).reduce((a, sig) => a + changes[sig], 0);
    perPool[id] = { creatorTotal: settledValues[id].total, walletChange: poolChange, diffRaw: Math.round((settledValues[id].total - poolChange) * USDC), ...poolInputs[id] };
  }

  const chain = createChain({ connection: connections[0], signer: dummy, journal: createJournal(memoryStore()), historyConnection: connections[0], historyPauseMs: 300 });
  const signers = new Set([owner, trader].filter(Boolean));
  const known = new Set(own);
  const unrecorded = [];
  for (const id of ids) {
    for (const x of await chain.recentSignatures(run.pools[id].pda, Math.floor(run.startMs / 1000))) {
      if (signers.has(x.signer) && !known.has(x.signature) && !unrecorded.includes(x.signature)) unrecorded.push(x.signature);
    }
  }

  const creatorTotal = ids.reduce((a, id) => a + settledValues[id].total, 0);
  const walletChange = s.walletCheck.walletChange;
  const walletCheck = { walletChange, ownChange, ownSignatures: own.length, unrecorded, creatorTotal, diff: creatorTotal - ownChange, ok: Math.abs(creatorTotal - ownChange) <= 0.00001 && unrecorded.length === 0 };

  const rebuilt = JSON.parse(JSON.stringify(run));
  rebuilt.settlement.settledValues = settledValues;
  rebuilt.settlement.walletCheck = walletCheck;
  for (const id of ids) rebuilt.pools[id].value = { basis: "settled", ...settledValues[id] };
  const out = state.build(rebuilt, Date.parse(written.writtenAt));
  const errors = state.validate(out);
  if (errors.length) throw new Error(`rebuilt state is invalid: ${errors.slice(0, 3).join("; ")}`);
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`);

  console.log(JSON.stringify({
    runId: run.runId, owner, out: path.relative(process.cwd(), outFile), perPool,
    walletCheck: { walletChange, ownChange, ownSignatures: own.length, unrecorded, creatorTotal, diffRaw: Math.round((creatorTotal - ownChange) * USDC), ok: walletCheck.ok },
    recorded: { creatorTotal: written.settlement.walletCheck.creatorTotal.value, diffRaw: Math.round(written.settlement.walletCheck.diff * USDC) },
  }, null, 2));
}

main().catch((e) => { console.error(`recompute failed: ${String(e.message).replace(/https?:\/\/\S+/g, "<url>")}`); process.exit(1); });
