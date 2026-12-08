"use strict";
// Deploy guard: the page must never ship an RPC key or host (OrbitFlare, Helius). Pure scan over file contents.
// Patterns: the exact license key (if known), anything shaped like an OrbitFlare license, the OrbitFlare host.
const LICENSE_SHAPE = /ORBIT-[A-Z0-9]{4,}-\d{4,}-\d{4,}/;
const HOST = /orbitflare\.com/i;
const HELIUS_HOST = /helius-rpc\.com|helius\.xyz/i;
// Helius keys are UUID-shaped; any api-key / api_key query value is treated as a key.
const UUID_SHAPE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const API_KEY_QUERY = /[?&]api[-_]key=[^&\s"']{8,}/i;

// A Solana keypair file: 64 integers 0-255 in a JSON array.
const ARRAY_SHAPE = /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g;
const isKeypairShaped = (text) => (text.match(ARRAY_SHAPE) || []).some((m) => m.match(/\d+/g).every((n) => Number(n) <= 255));

// secrets: exact strings (each known keypair in base58 and array form). A shape rule cannot work here:
// a 64-byte transaction signature has the same base58 shape as a 64-byte secret key.
function scanText(text, key, heliusKey, secrets = []) {
  const hits = [];
  if (key && key.length >= 8 && text.includes(key)) hits.push("license key");
  if (heliusKey && heliusKey.length >= 8 && text.includes(heliusKey)) hits.push("helius key");
  if (HELIUS_HOST.test(text)) hits.push("helius host");
  if (UUID_SHAPE.test(text)) hits.push("uuid-shaped string (possible Helius key)");
  if (API_KEY_QUERY.test(text)) hits.push("api-key query value");
  if (LICENSE_SHAPE.test(text)) hits.push("license-shaped string");
  if (HOST.test(text)) hits.push("orbitflare host");
  if (isKeypairShaped(text)) hits.push("keypair-shaped array");
  if (secrets.some((x) => x && x.length >= 32 && text.includes(x))) hits.push("known secret key");
  return hits;
}

// files: [{ path, text }]. Returns [{ path, hits }] for files with any hit. Never returns the matched text.
function scanFiles(files, key, heliusKey, secrets = []) {
  return files.map((f) => ({ path: f.path, hits: scanText(f.text, key, heliusKey, secrets) })).filter((r) => r.hits.length > 0);
}

module.exports = { scanText, scanFiles };
