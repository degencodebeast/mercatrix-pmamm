"use strict";
// Read-only history calls go to public devnet, which keeps full history.
const { Connection, PublicKey } = require("@solana/web3.js");
const { utils } = require("@anchor-lang/core");
const { USDC_MINT } = require("../chain.cjs");
const { FALLBACK_URL } = require("../server/_lib/upstream.cjs");

const isRateLimit = (e) => /429|too many requests/i.test(String(e?.message ?? e));

async function retryRateLimit(fn, { tries = 8, waitMs = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (!isRateLimit(e) || i >= tries) throw e;
      await sleep(Math.min(waitMs * i, 15_000));
    }
  }
}

function walletAudit(owner, connection = new Connection(FALLBACK_URL, "confirmed"), retry = {}) {
  const ownerKey = new PublicKey(owner);
  const ata = utils.token.associatedAddress({ mint: USDC_MINT, owner: ownerKey });
  const raw = (list) => (list ?? []).filter((b) => b.owner === ownerKey.toBase58() && b.mint === USDC_MINT.toBase58()).reduce((a, b) => a + Number(b.uiTokenAmount.amount), 0);
  async function change(signature) {
    const tx = await retryRateLimit(() => connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }), retry);
    if (!tx?.meta) throw new Error(`walletAudit: transaction ${signature} not found`);
    return (raw(tx.meta.postTokenBalances) - raw(tx.meta.preTokenBalances)) / 1e6;
  }
  return {
    async changes(signatures) {
      const out = {};
      for (const s of signatures) { out[s] = await change(s); await (retry.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(retry.pauseMs ?? 300); }
      return out;
    },
    async signaturesSince(sinceS) {
      const list = await retryRateLimit(() => connection.getSignaturesForAddress(ata, { limit: 100 }, "confirmed"), retry);
      return list.filter((s) => !s.err && s.blockTime != null && s.blockTime >= sinceS).map((s) => s.signature).reverse();
    },
  };
}

module.exports = { walletAudit, retryRateLimit };
