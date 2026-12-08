"use strict";
// Deploy guard: the page must never ship an RPC key or host (OrbitFlare, Helius). Pure scan over file contents.
// Patterns: the exact license key (if known), anything shaped like an OrbitFlare license, the OrbitFlare host.
const LICENSE_SHAPE = /ORBIT-[A-Z0-9]{4,}-\d{4,}-\d{4,}/;
const HOST = /orbitflare\.com/i;
const HELIUS_HOST = /helius-rpc\.com|helius\.xyz/i;

function scanText(text, key, heliusKey) {
  const hits = [];
  if (key && key.length >= 8 && text.includes(key)) hits.push("license key");
  if (heliusKey && heliusKey.length >= 8 && text.includes(heliusKey)) hits.push("helius key");
  if (HELIUS_HOST.test(text)) hits.push("helius host");
  if (LICENSE_SHAPE.test(text)) hits.push("license-shaped string");
  if (HOST.test(text)) hits.push("orbitflare host");
  return hits;
}

// files: [{ path, text }]. Returns [{ path, hits }] for files with any hit. Never returns the matched text.
function scanFiles(files, key, heliusKey) {
  return files.map((f) => ({ path: f.path, hits: scanText(f.text, key, heliusKey) })).filter((r) => r.hits.length > 0);
}

module.exports = { scanText, scanFiles };
