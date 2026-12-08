"use strict";
const { Keypair, VersionedTransaction } = require("@solana/web3.js");

const KEY = "mercatrix.burner.v1";

function loadOrCreateBurner(storage) {
  const saved = storage.getItem(KEY);
  if (saved) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved)));
  const kp = Keypair.generate();
  storage.setItem(KEY, JSON.stringify(Array.from(kp.secretKey)));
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

module.exports = { loadOrCreateBurner, forgetBurner, burnerWallet };
