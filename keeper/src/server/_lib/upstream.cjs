"use strict";
const FALLBACK_URL = "https://api.devnet.solana.com";

function loadCfg(env) {
  const raw = (env.RPC_URL || "").trim();
  if (raw) {
    let parsed;
    try { parsed = new URL(raw); } catch { throw new Error("rpc: RPC_URL is not a valid URL"); }
    if (parsed.protocol !== "https:") throw new Error("rpc: RPC_URL must be https");
    if (!/devnet/i.test(parsed.hostname)) throw new Error("rpc: RPC_URL refused (host must be devnet; mainnet is not allowed)");
  }
  return { url: raw, key: (env.RPC_KEY || "").trim() };
}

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

const RETRY_STATUS = (s) => s === 401 || s === 403 || s === 429 || s >= 500;

async function post(fetchFn, url, headers, body, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { method: "POST", headers, body, signal: ac.signal, redirect: "error" });
    return { status: r.status, text: await r.text() };
  } catch { return { status: 0, text: "" }; }
  finally { clearTimeout(timer); }
}

module.exports = { FALLBACK_URL, loadCfg, upstream, post, RETRY_STATUS };
