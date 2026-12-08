"use strict";
const fs = require("fs");
const { Keypair } = require("@solana/web3.js");
const { keypairSigner } = require("../chain.cjs");

// Errors name the file only: JSON.parse and web3.js messages can quote the secret key bytes.
function loadKeypairSigner(file) {
  let bytes;
  try { bytes = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) {
    if (e.code) throw new Error(`key file ${file} could not be read (${e.code})`);
    throw new Error(`key file ${file} is not JSON`);
  }
  if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error(`key file ${file} is not a JSON array of 64 bytes`);
  }
  return keypairSigner(Keypair.fromSecretKey(Uint8Array.from(bytes)));
}

module.exports = { loadKeypairSigner };
