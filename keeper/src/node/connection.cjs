"use strict";
// Devnet Connection from env (RPC_URL plus HELIUS_API_KEY or ORBITFLARE_LICENSE_KEY, mapped by host). The key goes
// in a header (OrbitFlare) or the URL (Helius); callers may log `host` only.
const { Connection } = require("@solana/web3.js");
const { FALLBACK_URL, loadCfg, upstream } = require("../server/_lib/upstream.cjs");

function connectionFromEnv(env) {
  const url = (env.RPC_URL || "").trim();
  const key = (env.RPC_KEY || (/helius/i.test(url) ? env.HELIUS_API_KEY : env.ORBITFLARE_LICENSE_KEY) || "").trim();
  const up = upstream(loadCfg({ RPC_URL: url, RPC_KEY: key }));
  if (!up) return { connection: new Connection(FALLBACK_URL, "confirmed"), host: new URL(FALLBACK_URL).host };
  const { "content-type": _, ...httpHeaders } = up.headers;
  return { connection: new Connection(up.url, { commitment: "confirmed", httpHeaders }), host: new URL(up.url).host };
}

module.exports = { connectionFromEnv };
