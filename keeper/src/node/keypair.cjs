"use strict";
const fs = require("fs");
const { Keypair } = require("@solana/web3.js");
const { keypairSigner } = require("../chain.cjs");

function loadKeypairSigner(file) {
  return keypairSigner(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")))));
}

module.exports = { loadKeypairSigner };
