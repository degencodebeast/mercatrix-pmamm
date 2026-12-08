"use strict";
// Loads a Solana keypair file into a chain signer. The secret key stays in memory and is never printed.
const fs = require("fs");
const { Keypair } = require("@solana/web3.js");
const { keypairSigner } = require("../chain.cjs");

function loadKeypairSigner(file) {
  return keypairSigner(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")))));
}

module.exports = { loadKeypairSigner };
