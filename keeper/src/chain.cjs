"use strict";
const { Connection, PublicKey, Transaction, VersionedTransaction } = require("@solana/web3.js");
const { AnchorProvider, utils } = require("@anchor-lang/core");
const { PmAmmClient, decodeName } = require("@pm-amm/sdk");
const { i80f48ToNumber } = require("@pm-amm/sdk/math");
const { quoteSwap } = require("./curve.cjs");
const { lpTokensRaw } = require("./accounting.cjs");
const { FINAL } = require("./intents.cjs");
const { FALLBACK_URL, isDevnetHttps } = require("./server/_lib/devnet-host.cjs");

const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SWAP_DIRECTIONS = Object.freeze(["usdcToYes", "usdcToNo", "yesToNo", "noToYes"]);
const MIN_DURATION_SECS = 360; // 300 s fails on chain with 6012 InvalidDuration
const SLIPPAGE = 0.99;
const SETTLE_POLL_MS = 1000;
const SETTLE_MAX_POLLS = 150;
// Height and status may come from different nodes (proxy or -32011 fallback); a lagging status node may still show the tx.
const EXPIRY_MARGIN_BLOCKS = 32;

class ChainError extends Error {
  constructor(message, { signature = null, status = null } = {}) {
    super(message);
    this.name = "ChainError";
    this.signature = signature;
    this.status = status;
  }
}

function assertDevnetUrl(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { throw new ChainError("chain: refused: RPC endpoint is not a valid URL"); }
  if (/mainnet/i.test(u.hostname)) throw new ChainError("chain: refused: mainnet RPC host");
  if (u.pathname.replace(/\/+$/, "") === "/api/rpc") return;
  if (!isDevnetHttps(endpoint)) throw new ChainError("chain: refused: RPC host must be an https devnet host");
}

function keypairSigner(keypair) {
  const sign = (tx) => { if (tx instanceof VersionedTransaction) tx.sign([keypair]); else tx.partialSign(keypair); return tx; };
  return {
    publicKey: keypair.publicKey,
    signTransaction: async (tx) => sign(tx),
    signAllTransactions: async (txs) => txs.map(sign),
  };
}

function requireIntent(id, action) {
  if (typeof id !== "string" || !id) throw new ChainError(`chain: ${action} needs an intentId`);
}

// initializeMarket is the first program instruction of createMarket; its accounts start authority, market.
const signedMarketPda = (ixs) => ({ pda: ixs.find((ix) => ix.programId.equals(PROGRAM_ID))?.keys[1]?.pubkey.toBase58() ?? null });

function requireSignature(sig, action) {
  if (typeof sig !== "string" || sig.length < 64) throw new ChainError(`chain: ${action} returned no signature`);
  return sig;
}

const isNoHistory = (e) => e?.code === -32011 || /-32011/.test(String(e?.message));
const TX_BATCH = 10;

function toPool(pda, m) {
  return {
    pda,
    name: decodeName(m.name),
    authority: m.authority.toBase58(),
    reserveYes: i80f48ToNumber(m.reserveYes),
    reserveNo: i80f48ToNumber(m.reserveNo),
    lZero: i80f48ToNumber(m.lZero),
    endTs: Number(m.endTs.toString()),
    lastAccrualTs: Number(m.lastAccrualTs.toString()),
    resolved: m.resolved,
    winningSide: m.winningSide,
  };
}

function minOutFor(pool, direction, amountIn, nowS) {
  const { out } = quoteSwap(pool, direction, amountIn, nowS);
  if (!(out > 0)) throw new ChainError(`chain: quote for ${direction} ${amountIn} is zero`);
  return { quotedOut: out, minOut: Math.floor(out * SLIPPAGE) };
}

function createChain({
  connection,
  signer,
  journal,
  historyConnection = connection,
  client,
  nowS = () => Math.floor(Date.now() / 1000),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  publicConnection = () => new Connection(FALLBACK_URL, "confirmed"),
  signaturePage = 1000,
  historyPauseMs = 0,
}) {
  assertDevnetUrl(connection.rpcEndpoint);
  assertDevnetUrl(historyConnection.rpcEndpoint);
  const sdk = client ?? PmAmmClient.fromProvider(new AnchorProvider(connection, signer, { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);

  let genesis = null;
  const ensureDevnet = () => {
    genesis ??= connection.getGenesisHash().then((hash) => {
      if (hash !== DEVNET_GENESIS) throw new ChainError("chain: refused: RPC genesis hash is not devnet");
    });
    genesis.catch(() => { genesis = null; });
    return genesis;
  };

  let queue = Promise.resolve();
  let hooks = {};
  const exclusive = (fn, callHooks = {}) => {
    const run = queue.then(async () => {
      hooks = callHooks;
      try { return await fn(); } finally { hooks = {}; }
    });
    queue = run.catch(() => {});
    return run;
  };

  let fallback = null;
  const isRateLimit = (e) => /429|too many requests/i.test(String(e?.message ?? e));
  const withHistory = async (fn) => {
    let useFallback = false;
    for (let i = 1; ; i++) {
      try {
        if (!useFallback) {
          try { return await fn(historyConnection); } catch (e) {
            if (!isNoHistory(e)) throw e;
            useFallback = true;
          }
        }
        fallback ??= publicConnection();
        return await fn(fallback);
      } catch (e) {
        if (!isRateLimit(e) || i >= 10) throw e;
        if (i >= 2) useFallback = true;
        await sleep(Math.min(3000 * i, 20_000));
      }
    }
  };

  const lookupStatus = async (signature) => {
    const { value: [st] } = await withHistory((c) => c.getSignatureStatuses([signature], { searchTransactionHistory: true }));
    return st ?? null;
  };

  const landed = (st) => {
    if (!st || (st.confirmationStatus !== "confirmed" && st.confirmationStatus !== "finalized")) return null;
    return st.err ? { status: "failed", error: JSON.stringify(st.err) } : { status: "confirmed" };
  };

  async function settle(signature, lastValidBlockHeight) {
    for (let i = 0; i < SETTLE_MAX_POLLS; i++) {
      const st = await lookupStatus(signature);
      if (landed(st)) return landed(st);
      if (!st && lastValidBlockHeight != null && (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
        const again = await lookupStatus(signature);
        if (landed(again)) return landed(again);
        if (!again) return { status: "expired" };
      }
      await sleep(SETTLE_POLL_MS);
    }
    return { status: "unknown" };
  }

  async function sendSigned(ixs) {
    await ensureDevnet();
    const call = hooks;
    const tx = new Transaction().add(...ixs);
    tx.feePayer = signer.publicKey;
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    const signed = await signer.signTransaction(tx);
    const raw = signed?.signature;
    if (!raw) throw new ChainError("chain: signer returned no signature; nothing sent");
    const signature = utils.bytes.bs58.encode(raw);
    const wire = signed.serialize();
    await call.onSigned?.({ signature, lastValidBlockHeight, ixs });
    let sent = true;
    try {
      await connection.sendRawTransaction(wire, { preflightCommitment: "confirmed" });
    } catch {
      sent = false;
    }
    if (sent) await call.onSent?.();
    const result = await settle(signature, lastValidBlockHeight);
    if (result.status === "unknown") throw new ChainError("chain: confirmation unknown; the journal keeps the signature", { signature, status: sent ? "sent" : "signed" });
    await call.onFinal?.(result);
    if (result.status !== "confirmed") throw new ChainError(`chain: transaction ${result.status}`, { signature, status: result.status });
    return signature;
  }
  sdk.sendIxs = (ixs) => sendSigned(ixs);

  const journalHooks = (id, extra) => ({
    onSigned: ({ signature, lastValidBlockHeight, ixs }) => journal.add(id, { status: "signed", signature, lastValidBlockHeight, ...extra?.(ixs) }),
    onSent: () => journal.add(id, { status: "sent" }),
    onFinal: (r) => journal.add(id, r),
  });

  async function resumeIntent(id, rec) {
    let { status } = rec;
    if (!FINAL.has(status)) {
      const r = await settle(rec.signature, rec.lastValidBlockHeight);
      if (r.status === "unknown") throw new ChainError(`chain: intent ${id} still unresolved; not resent`, { signature: rec.signature, status });
      status = journal.add(id, r).status;
    }
    if (status !== "confirmed") throw new ChainError(`chain: intent ${id} is ${status}; not resent`, { signature: rec.signature, status });
    return { signature: rec.signature, status, sent: false };
  }

  const journaled = (id, fn, extra) => exclusive(async () => {
    const prev = journal.get(id);
    return prev ? resumeIntent(id, prev) : fn();
  }, journalHooks(id, extra));

  async function readPools(pdas) {
    await ensureDevnet();
    const infos = await connection.getMultipleAccountsInfo(pdas.map((p) => new PublicKey(p)), "confirmed");
    return infos.map((info, i) => (info ? toPool(String(pdas[i]), sdk.program.coder.accounts.decode("market", info.data)) : null));
  }

  return {
    publicKey: signer.publicKey,
    readPools,

    async balances(pda) {
      await ensureDevnet();
      const owner = signer.publicKey;
      const amount = (account) => connection.getTokenAccountBalance(account, "confirmed").then((r) => Number(r.value.amount), () => 0);
      const ata = (mint) => utils.token.associatedAddress({ mint, owner });
      const out = { lamports: await connection.getBalance(owner, "confirmed"), usdc: await amount(ata(USDC_MINT)) };
      if (pda == null) return out;
      const market = new PublicKey(pda);
      const m = await sdk.fetchMarket(market);
      if (!m) throw new ChainError("chain: market not found");
      const pos = await sdk.fetchLpPosition(market, owner);
      const lp = (cum, checkpoint, excess, reserve) => (pos ? lpTokensRaw({
        cumPerShare: cum.toString(), checkpoint: checkpoint.toString(), shares: pos.shares.toString(), totalShares: m.totalLpShares.toString(),
        excess: excess.toString(), reserve: i80f48ToNumber(reserve),
      }) : 0);
      return {
        ...out,
        yes: await amount(ata(m.yesMint)), no: await amount(ata(m.noMint)),
        lpYes: lp(m.cumYesPerShare, pos?.yesPerShareCheckpoint, pos?.excessYes, m.reserveYes),
        lpNo: lp(m.cumNoPerShare, pos?.noPerShareCheckpoint, pos?.excessNo, m.reserveNo),
        resolved: m.resolved, winningSide: m.winningSide, endTs: Number(m.endTs.toString()),
      };
    },

    createMarket: async ({ name, durationSecs, seedBps, depositUsdc, intentId }) => {
      requireIntent(intentId, "createMarket");
      if (!(durationSecs >= MIN_DURATION_SECS)) throw new ChainError(`chain: durationSecs must be at least ${MIN_DURATION_SECS}`);
      const r = await journaled(intentId, async () => {
        const made = await sdk.send.createMarket({ name, durationSecs, initialPriceBps: seedBps, depositUsdc });
        const signature = requireSignature(made?.signature, "createMarket");
        if (journal.get(intentId)?.pda !== made.marketPda) throw new ChainError("chain: journaled market pda does not match the SDK's", { signature, status: "confirmed" });
        return { pda: made.marketPda, id: String(made.marketId), signature, sent: true };
      }, signedMarketPda);
      return r.sent ? r : { pda: journal.get(intentId).pda, id: null, signature: r.signature, sent: false };
    },

    swap: async ({ pda, direction, amountIn, minOut, intentId }) => {
      if (!SWAP_DIRECTIONS.includes(direction)) throw new ChainError(`chain: unknown swap direction ${direction}`);
      requireIntent(intentId, "swap");
      if (!Number.isInteger(amountIn) || amountIn <= 0) throw new ChainError("chain: amountIn must be a positive integer (raw units)");
      return journaled(intentId, async () => {
        let quotedOut = null;
        if (minOut == null) {
          const [pool] = await readPools([pda]);
          if (!pool) throw new ChainError("chain: market not found");
          ({ quotedOut, minOut } = minOutFor(pool, direction, amountIn, nowS()));
        }
        const sig = await sdk.send.swap(new PublicKey(pda), direction, amountIn, minOut);
        return { signature: requireSignature(sig, "swap"), status: "confirmed", sent: true, minOut, quotedOut };
      }, () => ({ burner: signer.publicKey.toBase58(), pda, direction, amountIn }));
    },

    resolve: async (pda, side, intentId) => {
      if (side !== "yes" && side !== "no") throw new ChainError("chain: side must be yes or no");
      requireIntent(intentId, "resolve");
      const r = await journaled(intentId, async () => ({ signature: requireSignature(await sdk.send.resolveMarket(new PublicKey(pda), side), "resolve") }));
      return r.signature;
    },

    // claimLpResiduals pays the LP its sets as YES + NO tokens; claimWinnings then redeems the winning side.
    claimAll: async (pda, intentId) => {
      requireIntent(intentId, "claimAll");
      const market = new PublicKey(pda);
      const lp = await journaled(`${intentId}:lp`, async () => {
        const pos = await sdk.fetchLpPosition(market, signer.publicKey);
        if (!pos || !(i80f48ToNumber(pos.shares) > 0)) return null;
        return { signature: requireSignature(await sdk.send.claimLpResiduals(market), "claimLpResiduals") };
      });
      const win = await journaled(`${intentId}:win`, async () => {
        const m = await sdk.fetchMarket(market);
        if (!m?.resolved) throw new ChainError("chain: market is not resolved");
        const winMint = m.winningSide === 1 ? sdk.yesMint(market) : sdk.noMint(market);
        const ata = utils.token.associatedAddress({ mint: winMint, owner: signer.publicKey });
        const bal = await connection.getTokenAccountBalance(ata, "confirmed").then((r) => Number(r.value.amount), () => 0);
        if (!(bal > 0)) return null;
        return { signature: requireSignature(await sdk.send.claimWinnings(market), "claimWinnings") };
      });
      return [lp, win].filter(Boolean).map((r) => r.signature);
    },

    async recentSignatures(pda, sinceS) {
      return withHistory(async (c) => {
        const address = new PublicKey(pda);
        const list = [];
        for (let before; ;) {
          const page = await c.getSignaturesForAddress(address, before ? { limit: signaturePage, before } : { limit: signaturePage }, "confirmed");
          list.push(...page);
          const last = page[page.length - 1];
          if (page.length < signaturePage || (last.blockTime != null && last.blockTime < sinceS)) break;
          before = last.signature;
        }
        const fresh = list.filter((s) => !s.err && s.blockTime != null && s.blockTime >= sinceS).reverse();
        if (!fresh.length) return [];
        const txs = [];
        const opts = { commitment: "confirmed", maxSupportedTransactionVersion: 0 };
        if (historyPauseMs) {
          for (const [i, s] of fresh.entries()) {
            if (i > 0) await sleep(historyPauseMs);
            txs.push(await c.getTransaction(s.signature, opts));
          }
        } else {
          for (let i = 0; i < fresh.length; i += TX_BATCH) {
            txs.push(...(await c.getTransactions(fresh.slice(i, i + TX_BATCH).map((x) => x.signature), opts)));
          }
        }
        return fresh.map((s, i) => {
          const msg = txs[i]?.transaction.message;
          const payer = msg ? (msg.staticAccountKeys ?? msg.accountKeys)[0] : null;
          return { signature: s.signature, signer: payer ? payer.toBase58() : null, blockTime: s.blockTime };
        });
      });
    },
  };
}

module.exports = { PROGRAM_ID, USDC_MINT, DEVNET_GENESIS, SWAP_DIRECTIONS, ChainError, assertDevnetUrl, keypairSigner, minOutFor, createChain };
