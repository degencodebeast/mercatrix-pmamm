"use strict";
// USDC change of one wallet per transaction, from each transaction's pre and post token balances. The keeper
// wallet is shared (other units fund or drip from it), so a run's creator value is checked against the change in
// the run's own transactions, and every other transaction on the USDC account is listed. Read-only history calls
// go to public devnet, which keeps full history.
const { Connection, PublicKey } = require("@solana/web3.js");
const { utils } = require("@anchor-lang/core");
const { USDC_MINT } = require("../chain.cjs");
const { FALLBACK_URL } = require("../server/_lib/upstream.cjs");

function walletAudit(owner, connection = new Connection(FALLBACK_URL, "confirmed")) {
  const ownerKey = new PublicKey(owner);
  const ata = utils.token.associatedAddress({ mint: USDC_MINT, owner: ownerKey });
  const raw = (list) => (list ?? []).filter((b) => b.owner === ownerKey.toBase58() && b.mint === USDC_MINT.toBase58()).reduce((a, b) => a + Number(b.uiTokenAmount.amount), 0);
  async function change(signature) {
    const tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx?.meta) throw new Error(`walletAudit: transaction ${signature} not found`);
    return (raw(tx.meta.postTokenBalances) - raw(tx.meta.preTokenBalances)) / 1e6;
  }
  return {
    async changes(signatures) {
      const out = {};
      for (const s of signatures) out[s] = await change(s);
      return out;
    },
    // Signatures that touched the wallet's USDC account at or after sinceS, oldest first.
    async signaturesSince(sinceS) {
      const list = await connection.getSignaturesForAddress(ata, { limit: 100 }, "confirmed");
      return list.filter((s) => !s.err && s.blockTime != null && s.blockTime >= sinceS).map((s) => s.signature).reverse();
    },
  };
}

module.exports = { walletAudit };
