"use strict";
// Builds the upstream request on the server. The key lives only here and in the process env.
const FALLBACK_URL = "https://api.devnet.solana.com";

// Throws a fixed message. Never put the URL in an error: logs and responses must not carry it.
function loadCfg(env) {
  const raw = (env.RPC_URL || "").trim();
  if (/mainnet/i.test(raw)) throw new Error("rpc: mainnet RPC_URL refused (devnet only)");
  let parsed = null;
  if (raw) {
    try { parsed = new URL(raw); } catch { throw new Error("rpc: RPC_URL is not a valid URL"); }
    if (parsed.protocol !== "https:") throw new Error("rpc: RPC_URL must be https");
  }
  return { url: raw, key: (env.RPC_KEY || "").trim() };
}

// -> { url, headers } or null when no RPC_URL is set (caller then uses the public RPC only).
function upstream(cfg) {
  if (!cfg.url) return null;
  const u = new URL(cfg.url);
  const headers = { "content-type": "application/json" };
  if (cfg.key) {
    if (/helius/i.test(u.hostname)) u.searchParams.set("api-key", cfg.key);
    else headers["x-api-key"] = cfg.key;
  }
  return { url: u.toString(), headers };
}

module.exports = { FALLBACK_URL, loadCfg, upstream };
