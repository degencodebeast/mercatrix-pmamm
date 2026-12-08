#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

const keeperRequire = createRequire(path.join(__dirname, "..", "..", "keeper", "package.json"));
const { Connection, PublicKey, Transaction, ComputeBudgetProgram, Keypair } = keeperRequire("@solana/web3.js");
const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } = keeperRequire("@solana/spl-token");
const { PmAmmClient } = keeperRequire("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves } = keeperRequire("@pm-amm/sdk/math");

const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const CU_HEAVY = 1_400_000;
const SOLSCAN = (sig) => `https://solscan.io/tx/${sig}?cluster=devnet`;

const USAGE = "usage: node tools/lp-probe/lp-probe.cjs --rpc <url> --market <pda> --keypair <path> --deposit <mUSDC> [--withdraw-pct N] [--claim] [--redeem] [--send] [--json]  (claim-only: --claim without --deposit)";

function parseArgs(argv) {
  const config = { rpc: null, market: null, keypair: null, deposit: null, withdrawPct: null, claim: false, redeem: false, send: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--rpc") config.rpc = next();
    else if (a === "--market") config.market = next();
    else if (a === "--keypair") config.keypair = next();
    else if (a === "--deposit") config.deposit = next();
    else if (a === "--withdraw-pct") config.withdrawPct = next();
    else if (a === "--claim") config.claim = true;
    else if (a === "--redeem") config.redeem = true;
    else if (a === "--send") config.send = true;
    else if (a === "--json") config.json = true;
    else return { error: `unknown argument ${a}` };
  }
  if (!config.rpc || !config.market || !config.keypair) return { error: "missing a required argument (--rpc, --market, --keypair)" };
  if (config.deposit == null && (config.withdrawPct != null || config.redeem)) {
    return { error: "--withdraw-pct and --redeem apply to a deposit made this run; pass --deposit" };
  }
  if (config.deposit == null && !config.claim) return { error: "no --deposit and no --claim: nothing to do", code: 2 };
  if (config.deposit != null) {
    config.deposit = Number(config.deposit);
    if (!Number.isFinite(config.deposit) || config.deposit <= 0) return { error: "--deposit must be a positive number of mUSDC" };
  }
  if (config.withdrawPct != null) {
    config.withdrawPct = Number(config.withdrawPct);
    if (!Number.isInteger(config.withdrawPct) || config.withdrawPct < 1 || config.withdrawPct > 100) return { error: "--withdraw-pct must be an integer from 1 to 100" };
  }
  try { new PublicKey(config.market); } catch { return { error: "--market is not a valid pubkey" }; }
  return config;
}

function loadKeypair(file) {
  const bytes = Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")));
  return Keypair.fromSecretKey(bytes);
}

function mainnetHost(url) {
  let u;
  try { u = new URL(url); } catch { return true; }
  return /mainnet/i.test(u.hostname);
}

const pct = (p) => `${(p * 100).toFixed(2)}%`;
const human = (raw, decimals) => (Number(raw) / 10 ** decimals).toFixed(2);
const signed = (d, decimals) => `${d >= 0 ? "+" : ""}${d.toFixed(decimals)}`;

async function readBalances(connection, owner, market, decimals) {
  const ata = (mint) => getAssociatedTokenAddressSync(mint, owner);
  const token = async (mint) => {
    try { return Number((await connection.getTokenAccountBalance(ata(mint), "confirmed")).value.amount); } catch { return 0; }
  };
  return {
    sol: await connection.getBalance(owner, "confirmed"),
    collateral: await token(market.collateralMint),
    yes: await token(market.yesMint),
    no: await token(market.noMint),
    decimals,
  };
}

async function mintDecimals(connection, mint) {
  const supply = await connection.getTokenSupply(mint, "confirmed");
  return supply.value.decimals;
}

function poolPrice(market, nowS) {
  const lEff = i80f48ToNumber(market.lZero) * Math.sqrt(Math.max(Number(market.endTs.toString()) - nowS, 1));
  return priceFromReserves(i80f48ToNumber(market.reserveYes), i80f48ToNumber(market.reserveNo), lEff);
}

async function sendSigned({ connection, keypair, ixs, sleep, settleMaxPolls = 30 }) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = keypair.publicKey;
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(keypair);
  const signature = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
  let status = "unknown";
  for (let i = 0; i < settleMaxPolls; i++) {
    const { value: [st] } = await connection.getSignatureStatuses([signature]);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { status = st.err ? "failed" : "confirmed"; break; }
    await sleep(1000);
  }
  return { signature, status };
}

async function ataPreIxs(connection, owner, mints) {
  const out = [];
  for (const mint of mints) {
    const ata = getAssociatedTokenAddressSync(mint, owner);
    const info = await connection.getAccountInfo(ata, "confirmed");
    if (!info) out.push(createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint));
  }
  return out;
}

async function runProbe(config, deps) {
  const { io, connection, client, nowS = () => Math.floor(Date.now() / 1000), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = deps;
  const keypair = (deps.loadKeypair ?? loadKeypair)(config.keypair);
  const owner = keypair.publicKey;
  const send = config.send === true;
  const signatures = [];
  const state = { dryRun: !send, signatures: [] };
  const log = (line) => io.log(line);

  if (mainnetHost(config.rpc)) {
    log(`guard: refused: ${new URL(config.rpc).hostname} is a mainnet host; lp-probe is devnet only`);
    return 2;
  }

  const genesis = await connection.getGenesisHash();
  if (genesis !== DEVNET_GENESIS) {
    log(`guard: refused: genesis ${genesis} is not devnet`);
    return 2;
  }
  log(`guard: ${new URL(config.rpc).hostname} ok (genesis devnet)`);

  const marketPk = new PublicKey(config.market);
  const marketBefore = await client.fetchMarket(marketPk);
  if (!marketBefore) { log("market: not found"); return 1; }
  const marketEndTs = Number(marketBefore.endTs.toString());
  const claimOnly = config.claim && config.deposit == null && config.withdrawPct == null && !config.redeem;
  if (claimOnly) {
    if (!marketBefore.resolved) {
      log(`guard: refused: claim-only needs a resolved market; ${config.market} is not resolved`);
      return 2;
    }
  } else if (marketBefore.resolved || marketEndTs <= nowS()) {
    log(`guard: refused: market ${config.market} ${marketBefore.resolved ? "is resolved" : `ended at ${marketEndTs}`}; the deposit and withdraw paths need a live market`);
    return 2;
  }
  const authority = marketBefore.authority.toBase58();
  if (authority === owner.toBase58()) {
    log(`refused: signer ${owner.toBase58()} is the market authority; lp-probe is for a non-creator LP`);
    return 1;
  }
  const priceBefore = poolPrice(marketBefore, nowS());
  log(`market: ${config.market} resolved=${marketBefore.resolved ? "yes" : "no"} authority=${authority} price=${pct(priceBefore)} reserves=yes:${i80f48ToNumber(marketBefore.reserveYes).toFixed(4)} no:${i80f48ToNumber(marketBefore.reserveNo).toFixed(4)} L0:${i80f48ToNumber(marketBefore.lZero).toFixed(4)}`);
  Object.assign(state, {
    market: config.market, signer: owner.toBase58(), authority,
    resolved: marketBefore.resolved, priceBefore,
  });

  const decimals = await mintDecimals(connection, marketBefore.collateralMint);
  const balancesBefore = await readBalances(connection, owner, marketBefore, decimals);
  log(`balances before: SOL=${(balancesBefore.sol / 1e9).toFixed(6)} mUSDC=${human(balancesBefore.collateral, decimals)} YES=${human(balancesBefore.yes, decimals)} NO=${human(balancesBefore.no, decimals)}`);

  const positionBefore = config.deposit != null ? await client.fetchLpPosition(marketPk, owner) : null;
  let depositConfirmed = true;
  if (config.deposit != null) {
    const rawDeposit = BigInt(Math.floor(config.deposit * 10 ** decimals));
    const depositIx = await client.ix.depositLiquidity({ signer: owner, market: marketPk, amount: rawDeposit });
    let depositSig = null;
    if (send) {
      const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: CU_HEAVY }), ...await ataPreIxs(connection, owner, [marketBefore.collateralMint]), depositIx];
      const r = await sendSigned({ connection, keypair, ixs, sleep });
      depositSig = r.signature;
      signatures.push(r.signature);
      depositConfirmed = r.status === "confirmed";
      log(depositConfirmed
        ? `deposit: sent ${r.signature} ${SOLSCAN(r.signature)} (confirmed)`
        : `deposit: sent ${r.signature} ${SOLSCAN(r.signature)} ${r.status}: not confirmed; skipping withdraw, claim and redeem`);
    } else {
      log(`deposit: dry-run would send depositLiquidity signer=${owner.toBase58()} amount=${rawDeposit} raw (${config.deposit} mUSDC); not sent`);
    }
    state.deposit = { human: config.deposit, raw: String(rawDeposit), signature: depositSig };
  } else {
    log("deposit: none requested");
  }

  const position = await client.fetchLpPosition(marketPk, owner);
  const sharesNum = position ? i80f48ToNumber(position.shares) : 0;
  const sharesBeforeRaw = positionBefore ? BigInt(positionBefore.shares.toString()) : 0n;
  const sharesAfterRaw = position ? BigInt(position.shares.toString()) : 0n;
  const sharesThisRunRaw = config.deposit != null ? sharesAfterRaw - sharesBeforeRaw : 0n;
  const sharesThisRun = Number(sharesThisRunRaw) / 2 ** 48;
  log(position
    ? `lp position: shares=${sharesNum.toFixed(4)} thisRun=${sharesThisRun.toFixed(4)} cumulative=${i80f48ToNumber(position.collateralDeposited).toFixed(4)} excessYes=${i80f48ToNumber(position.excessYes).toFixed(4)} excessNo=${i80f48ToNumber(position.excessNo).toFixed(4)}`
    : "lp position: none");
  if (config.deposit != null) state.deposit.sharesThisRun = sharesThisRun;
  state.lpPosition = position
    ? { shares: sharesNum, sharesThisRun, collateralDeposited: i80f48ToNumber(position.collateralDeposited), excessYes: i80f48ToNumber(position.excessYes), excessNo: i80f48ToNumber(position.excessNo) }
    : null;

  const marketAfter = await client.fetchMarket(marketPk);
  const priceAfter = poolPrice(marketAfter, nowS());
  log(`price: ${pct(priceBefore)} -> ${pct(priceAfter)} (change ${((priceAfter - priceBefore) * 100).toFixed(4)} pct pts)`);
  state.priceAfter = priceAfter;
  state.priceChange = priceAfter - priceBefore;

  let withdrawRan = false;
  if (config.withdrawPct != null) {
    if (!depositConfirmed) {
      log("withdraw: skipped, deposit not confirmed");
      state.withdraw = { pct: config.withdrawPct, skipped: "deposit not confirmed" };
    } else if (sharesThisRunRaw <= 0n) {
      log("withdraw: skipped, no shares deposited this run");
      state.withdraw = { pct: config.withdrawPct, skipped: "no shares deposited this run" };
    } else {
      const sharesToBurn = sharesThisRunRaw * BigInt(config.withdrawPct) / 100n;
      const ix = await client.ix.withdrawLiquidity({ signer: owner, market: marketPk, sharesToBurn });
      let withdrawSig = null;
      if (send) {
        const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: CU_HEAVY }), ...await ataPreIxs(connection, owner, [marketAfter.yesMint, marketAfter.noMint]), ix];
        const r = await sendSigned({ connection, keypair, ixs, sleep });
        withdrawSig = r.signature;
        signatures.push(r.signature);
        log(`withdraw: sent ${r.signature} ${SOLSCAN(r.signature)} (${r.status}) burning ${i80f48ToNumber(sharesToBurn).toFixed(4)} of this run's ${sharesThisRun.toFixed(4)} shares (${config.withdrawPct}%)`);
      } else {
        log(`withdraw: dry-run would send withdrawLiquidity sharesToBurn=${sharesToBurn} (${i80f48ToNumber(sharesToBurn).toFixed(4)} of this run's ${sharesThisRun.toFixed(4)} shares, ${config.withdrawPct}%); not sent`);
      }
      withdrawRan = true;
      state.withdraw = { pct: config.withdrawPct, ofSharesThisRun: String(sharesThisRunRaw), sharesToBurn: String(sharesToBurn), signature: withdrawSig };
    }
  }

  if (config.redeem) {
    if (config.withdrawPct == null) {
      log("redeem: skipped, no withdraw step");
      state.redeem = { skipped: "no withdraw step" };
    } else if (!depositConfirmed) {
      log("redeem: skipped, deposit not confirmed");
      state.redeem = { skipped: "deposit not confirmed" };
    } else if (!withdrawRan) {
      log("redeem: skipped, the withdraw did not run");
      state.redeem = { skipped: "withdraw did not run" };
    } else {
      const holdings = await readBalances(connection, owner, marketAfter, decimals);
      const redeemRaw = BigInt(Math.min(holdings.yes, holdings.no));
      if (redeemRaw <= 0n) {
        log("redeem: skipped, no complete pairs held");
        state.redeem = { skipped: "no complete pairs" };
      } else {
        const ix = await client.ix.redeemPair({ signer: owner, market: marketPk, amount: redeemRaw });
        let redeemSig = null;
        if (send) {
          const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: CU_HEAVY }), ...await ataPreIxs(connection, owner, [marketAfter.yesMint, marketAfter.noMint, marketAfter.collateralMint]), ix];
          const r = await sendSigned({ connection, keypair, ixs, sleep });
          redeemSig = r.signature;
          signatures.push(r.signature);
          log(`redeem: sent ${r.signature} ${SOLSCAN(r.signature)} (${r.status}) returning ${human(redeemRaw, decimals)} mUSDC for ${human(redeemRaw, decimals)} pairs`);
        } else {
          log(`redeem: dry-run would send redeemPair amount=${redeemRaw} raw (${human(redeemRaw, decimals)} mUSDC); not sent`);
        }
        state.redeem = { amount: String(redeemRaw), mUSDC: Number(redeemRaw) / 10 ** decimals, signature: redeemSig };
      }
    }
  }

  if (config.claim) {
    if (!depositConfirmed) {
      log("claim: skipped, deposit not confirmed");
      state.claim = { skipped: "deposit not confirmed" };
    } else if (!marketAfter.resolved) {
      log("claim: skipped, market not resolved");
      state.claim = { skipped: "market not resolved" };
    } else {
      const ix = await client.ix.claimLpResiduals({ signer: owner, market: marketPk });
      let claimSig = null;
      if (send) {
        const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: CU_HEAVY }), ...await ataPreIxs(connection, owner, [marketAfter.yesMint, marketAfter.noMint]), ix];
        const r = await sendSigned({ connection, keypair, ixs, sleep });
        claimSig = r.signature;
        signatures.push(r.signature);
        log(`claim: sent ${r.signature} ${SOLSCAN(r.signature)} (${r.status})`);
      } else {
        log("claim: dry-run would send claimLpResiduals; not sent");
      }
      state.claim = { signature: claimSig };
    }
  }

  const balancesAfter = await readBalances(connection, owner, marketAfter, decimals);
  log(`balances after: SOL=${(balancesAfter.sol / 1e9).toFixed(6)} mUSDC=${human(balancesAfter.collateral, decimals)} YES=${human(balancesAfter.yes, decimals)} NO=${human(balancesAfter.no, decimals)}`);
  const delta = {
    sol: (balancesAfter.sol - balancesBefore.sol) / 1e9,
    collateral: (balancesAfter.collateral - balancesBefore.collateral) / 10 ** decimals,
    yes: (balancesAfter.yes - balancesBefore.yes) / 10 ** decimals,
    no: (balancesAfter.no - balancesBefore.no) / 10 ** decimals,
  };
  log(`net: SOL ${signed(delta.sol, 6)} mUSDC ${signed(delta.collateral, 2)} YES ${signed(delta.yes, 2)} NO ${signed(delta.no, 2)}`);
  state.balances = {
    before: { sol: balancesBefore.sol / 1e9, mUSDC: balancesBefore.collateral / 10 ** decimals, YES: balancesBefore.yes / 10 ** decimals, NO: balancesBefore.no / 10 ** decimals },
    after: { sol: balancesAfter.sol / 1e9, mUSDC: balancesAfter.collateral / 10 ** decimals, YES: balancesAfter.yes / 10 ** decimals, NO: balancesAfter.no / 10 ** decimals },
    net: delta,
  };

  state.signatures = signatures.map((s) => ({ signature: s, url: SOLSCAN(s) }));
  if (signatures.length === 0) log(`sigs: none sent${send ? "" : " (dry run)"}`);
  else for (const s of signatures) log(`sig: ${s} ${SOLSCAN(s)}`);

  if (config.json) log(JSON.stringify(state));
  return depositConfirmed ? 0 : 1;
}

async function main(argv, { io = { log: (l) => console.log(l), err: (l) => console.error(l) } } = {}) {
  const config = parseArgs(argv);
  if (config.error) {
    io.err(`${config.error}`);
    io.err(USAGE);
    return config.code ?? 1;
  }
  const connection = new Connection(config.rpc, "confirmed");
  const client = PmAmmClient.readOnly(connection, PROGRAM_ID, USDC_MINT);
  try {
    return await runProbe(config, { io, connection, client });
  } catch (e) {
    io.err(`lp-probe: ${e.message}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = { parseArgs, runProbe, main, loadKeypair, mainnetHost, USAGE };
