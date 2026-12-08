#!/usr/bin/env node
"use strict";
// Run before any page deploy: node --env-file=keeper/.env keeper/scripts/check-no-secrets.cjs
// Fails (exit 1) if a shipped file holds the OrbitFlare key, a license-shaped string or the OrbitFlare host.
// Prints file paths and pattern names only, never the matched text.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { scanFiles } = require("../src/secretscan.cjs");
const { b58encode } = require("../src/server/_lib/solana.cjs");

const repo = path.resolve(__dirname, "..", "..");
const dash = path.join(repo, "dashboard");
const keeper = path.join(repo, "keeper");
const files = [];
const add = (p) => { if (fs.existsSync(p) && fs.statSync(p).isFile()) files.push({ path: path.relative(repo, p), text: fs.readFileSync(p, "utf8") }); };
const walk = (dir, keep) => { if (!fs.existsSync(dir)) return; for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
  if (e.name === "node_modules" || e.name.startsWith(".")) continue;
  if (path.relative(repo, path.join(dir, e.name)) === path.join("dashboard", "tests")) continue; // not shipped: F1 adds it to .vercelignore
  const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, keep); else if (keep(e.name)) add(p); } };

add(path.join(dash, "config.js"));
add(path.join(dash, "data", "last-run.json"));
walk(dash, (n) => /\.(js|mjs|json|html|css)$/.test(n));          // everything the page ships, bundles included
walk(path.join(keeper, "runs"), (n) => /\.(json|log|txt)$/.test(n)); // run state, run logs, cached data

const seen = new Set(), unique = files.filter((f) => (seen.has(f.path) ? false : seen.add(f.path)));
// The devnet keypairs on this Mac, as exact strings: base58 and the JSON array text. Held in memory only.
const secrets = [];
for (const name of ["pmamm-sponsor-devnet.json", "pmamm-devnet.json"]) {
  const p = path.join(os.homedir(), ".config", "solana", name);
  if (!fs.existsSync(p)) continue;
  let bytes;
  try { bytes = JSON.parse(fs.readFileSync(p, "utf8")); } catch { bytes = null; }
  if (!Array.isArray(bytes) || !bytes.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) { console.log(`FAIL ${name}: unreadable keypair file`); process.exit(1); }
  secrets.push(b58encode(Buffer.from(bytes)), JSON.stringify(bytes), bytes.join(", "));
}
const bad = scanFiles(unique, process.env.ORBITFLARE_LICENSE_KEY || "", process.env.HELIUS_API_KEY || "", secrets);
if (!process.env.ORBITFLARE_LICENSE_KEY) console.log("note: ORBITFLARE_LICENSE_KEY not set; scanning for shape and host only");
if (bad.length) { for (const b of bad) console.log(`FAIL ${b.path}: ${b.hits.join(", ")}`); process.exit(1); }
console.log(`ok: ${unique.length} files scanned, ${secrets.length / 3} devnet keypairs checked, no OrbitFlare or Helius key, license-shaped string or RPC host`);
