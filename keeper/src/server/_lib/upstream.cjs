"use strict";
const FALLBACK_URL = "https://api.devnet.solana.com";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

function loadCfg(env) {
  const raw = (env.RPC_URL || "").trim();
  if (raw) {
    let parsed;
    try { parsed = new URL(raw); } catch { throw new Error("rpc: RPC_URL is not a valid URL"); }
    if (parsed.protocol !== "https:") throw new Error("rpc: RPC_URL must be https");
    const labels = parsed.hostname.split(".");
    if (labels.some((l) => /mainnet/i.test(l)) || !/(^|[.-])devnet([.-]|$)/i.test(parsed.hostname)) throw new Error("rpc: RPC_URL refused (host must be devnet; mainnet is not allowed)");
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

const leaksKey = (text, key) => Boolean(key) && (text.includes(key) || text.includes(encodeURIComponent(key)));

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

// Asks each target for its genesis hash. isDevnet() resolves true when the first target that answers is devnet, false when it is
// another chain, and throws when no target answers. isDevnet.verified(target) resolves true only when that target itself
// returned the devnet hash. Only a devnet answer is cached, per target; errors and wrong chains are asked again.
function createDevnetCheck(fetchFn, targets, timeoutMs) {
  const good = new Set();
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash", params: [] });
  async function probe(t) {
    if (good.has(t.url)) return "devnet";
    const r = await post(fetchFn, t.url, t.headers, body, timeoutMs);
    if (r.status !== 200) return "unknown";
    let hash;
    try { hash = JSON.parse(r.text).result; } catch { return "unknown"; }
    if (typeof hash !== "string") return "unknown";
    if (hash !== DEVNET_GENESIS) return "other";
    good.add(t.url);
    return "devnet";
  }
  async function isDevnet() {
    for (const t of targets) {
      if (!t) continue;
      const v = await probe(t);
      if (v !== "unknown") return v === "devnet";
    }
    throw new Error("genesis unavailable");
  }
  isDevnet.verified = async (t) => Boolean(t) && (await probe(t)) === "devnet";
  return isDevnet;
}

module.exports = { DEVNET_GENESIS, createDevnetCheck, FALLBACK_URL, loadCfg, upstream, post, RETRY_STATUS, leaksKey };
