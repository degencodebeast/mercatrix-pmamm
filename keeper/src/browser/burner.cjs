"use strict";
const { Keypair, VersionedTransaction } = require("@solana/web3.js");

const KEY = "mercatrix.burner.v1";
// The second burner trades in the creator's own market. It must never share the creator's key.
const TRADER_KEY = "mercatrix.trader.v1";

function loadOrCreateBurner(storage, key = KEY) {
  const saved = storage.getItem(key);
  if (saved) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved)));
  const kp = Keypair.generate();
  storage.setItem(key, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

function forgetBurner(storage) {
  storage.removeItem(KEY);
}

const signOne = (kp, tx) => {
  if (tx instanceof VersionedTransaction) tx.sign([kp]);
  else tx.partialSign(kp);
  return tx;
};

// Anchor's Wallet interface: @anchor-lang/core/dist/cjs/provider.d.ts.
function burnerWallet(kp) {
  return {
    publicKey: kp.publicKey,
    signTransaction: async (tx) => signOne(kp, tx),
    signAllTransactions: async (txs) => txs.map((tx) => signOne(kp, tx)),
  };
}

module.exports = { loadOrCreateBurner, forgetBurner, burnerWallet, TRADER_KEY };
