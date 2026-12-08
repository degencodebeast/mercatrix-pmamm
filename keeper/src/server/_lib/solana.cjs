"use strict";
const crypto = require("node:crypto");

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SYSTEM_PROGRAM = Buffer.alloc(32);

function b58decode(s) {
  if (typeof s !== "string" || s.length === 0 || s.length > 100) return null;
  let n = 0n;
  for (const ch of s) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  return Buffer.concat([Buffer.alloc(zeros), body]);
}

function b58encode(buf) {
  let n = BigInt("0x0" + Buffer.from(buf).toString("hex"));
  let out = "";
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; out = "1" + out; }
  return out;
}

function parsePubkey(s) {
  const b = b58decode(s);
  return b && b.length === 32 ? b : null;
}

// JSON array of 64 integers 0-255 (seed then public key). Returns null for anything else.
function loadSecret(text) {
  let a;
  try { a = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(a) || a.length !== 64 || !a.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return null;
  const bytes = Buffer.from(a);
  const seed = bytes.subarray(0, 32);
  const pub = bytes.subarray(32);
  const key = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  const derived = crypto.createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32);
  if (!derived.equals(pub)) return null;
  return { pub: Buffer.from(pub), address: b58encode(pub), sign: (msg) => crypto.sign(null, msg, key) };
}

// Legacy System Program transfer: one signer, accounts [from, to, system program].
function transferTx(signer, to, lamports, blockhash) {
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2, 0);
  data.writeBigUInt64LE(BigInt(lamports), 4);
  const message = Buffer.concat([
    Buffer.from([1, 0, 1, 3]), signer.pub, to, SYSTEM_PROGRAM, blockhash,
    Buffer.from([1, 2, 2, 0, 1, data.length]), data,
  ]);
  return Buffer.concat([Buffer.from([1]), signer.sign(message), message]);
}

module.exports = { b58decode, b58encode, parsePubkey, loadSecret, transferTx };
