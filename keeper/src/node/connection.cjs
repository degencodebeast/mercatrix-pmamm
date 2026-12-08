"use strict";
const { Connection } = require("@solana/web3.js");
const { FALLBACK_URL, loadCfg, upstream } = require("../server/_lib/upstream.cjs");

const HELIUS_DEVNET_URL = "https://devnet.helius-rpc.com/";

function connectionFromEnv(env) {
  const url = (env.RPC_URL || "").trim();
  const key = (env.RPC_KEY || (/helius/i.test(url) ? env.HELIUS_API_KEY : env.ORBITFLARE_LICENSE_KEY) || "").trim();
  const up = upstream(loadCfg({ RPC_URL: url, RPC_KEY: key }));
  if (!up) return { connection: new Connection(FALLBACK_URL, "confirmed"), host: new URL(FALLBACK_URL).host };
  const { "content-type": _, ...httpHeaders } = up.headers;
  return { connection: new Connection(up.url, { commitment: "confirmed", httpHeaders }), host: new URL(up.url).host };
}

// Read-only history calls: Helius (full devnet history) first when HELIUS_API_KEY is set, public devnet
// (rate-limited) last. OrbitFlare answers history with -32011.
function historyFromEnv(env) {
  const key = (env.HELIUS_API_KEY || "").trim();
  const helius = key ? new Connection(upstream({ url: HELIUS_DEVNET_URL, key }).url, "confirmed") : null;
  const publicDevnet = new Connection(FALLBACK_URL, "confirmed");
  return { helius, publicDevnet, ordered: [helius, publicDevnet].filter(Boolean) };
}

module.exports = { connectionFromEnv, historyFromEnv };
