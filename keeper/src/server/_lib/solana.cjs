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

const MUSDC_MINT = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
const TOKEN_PROGRAM = b58decode("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
function powmod(b, e, m) {
  let r = 1n;
  b %= m;
  for (; e > 0n; e >>= 1n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; }
  return r;
}
// A 32-byte string is a curve point when x^2 = (y^2 - 1) / (d y^2 + 1) has a square root mod p.
function onCurve(b) {
  const y = BigInt("0x" + Buffer.from(b).reverse().toString("hex")) & ((1n << 255n) - 1n);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const num = (y2 - 1n + P) % P;
  const den = (D * y2 + 1n) % P;
  const x2 = (num * powmod(den, P - 2n, P)) % P;
  return x2 === 0n || powmod(x2, (P - 1n) / 2n, P) === 1n;
}
function findPda(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash("sha256").update(Buffer.concat([...seeds, Buffer.from([bump]), programId, Buffer.from("ProgramDerivedAddress")])).digest();
    if (!onCurve(h)) return h;
  }
  throw new Error("no program address");
}
const ataAddress = (owner, mint) => findPda([owner, TOKEN_PROGRAM, mint], ATA_PROGRAM);

// With lamports 0 the System transfer is left out, so the transaction moves only mUSDC.
// Legacy transaction with one signer and three instructions: a System transfer of lamports, a create-idempotent
// of the burner's token account, and a transferChecked of units from the sponsor's token account to it.
// Accounts: 0 sponsor (signer, writable), 1 burner, 2 burner ata, 3 sponsor ata (1-3 writable), 4 mint, 5 system, 6 token, 7 ata program.
function dripTx(signer, to, { lamports, units, decimals, mint }, blockhash) {
  const mintKey = b58decode(mint);
  const toAta = ataAddress(to, mintKey);
  const fromAta = ataAddress(signer.pub, mintKey);
  const transfer = Buffer.alloc(12);
  transfer.writeUInt32LE(2, 0);
  transfer.writeBigUInt64LE(BigInt(lamports), 4);
  const checked = Buffer.alloc(10);
  checked[0] = 12;
  checked.writeBigUInt64LE(BigInt(units), 1);
  checked[9] = decimals;
  const ix = (prog, accs, data) => Buffer.concat([Buffer.from([prog, accs.length, ...accs, data.length]), data]);
  const message = Buffer.concat([
    Buffer.from([1, 0, 4, 8]), signer.pub, to, toAta, fromAta, mintKey, SYSTEM_PROGRAM, TOKEN_PROGRAM, ATA_PROGRAM, blockhash,
    Buffer.from([lamports > 0 ? 3 : 2]),
    ...(lamports > 0 ? [ix(5, [0, 1], transfer)] : []),
    ix(7, [0, 2, 1, 4, 5, 6], Buffer.from([1])),
    ix(6, [3, 4, 2, 0], checked),
  ]);
  return Buffer.concat([Buffer.from([1]), signer.sign(message), message]);
}

module.exports = { b58decode, b58encode, parsePubkey, loadSecret, ataAddress, dripTx, MUSDC_MINT };
