"use strict";
// Deploy guard: the page must never ship the OrbitFlare key or host. Pure scan over file contents.
// Patterns: the exact license key (if known), anything shaped like an OrbitFlare license, the OrbitFlare host.
const LICENSE_SHAPE = /ORBIT-[A-Z0-9]{4,}-\d{4,}-\d{4,}/;
const HOST = /orbitflare\.com/i;

function scanText(text, key) {
  const hits = [];
  if (key && key.length >= 8 && text.includes(key)) hits.push("license key");
  if (LICENSE_SHAPE.test(text)) hits.push("license-shaped string");
  if (HOST.test(text)) hits.push("orbitflare host");
  return hits;
}

// files: [{ path, text }]. Returns [{ path, hits }] for files with any hit. Never returns the matched text.
function scanFiles(files, key) {
  return files.map((f) => ({ path: f.path, hits: scanText(f.text, key) })).filter((r) => r.hits.length > 0);
}

module.exports = { scanText, scanFiles };
