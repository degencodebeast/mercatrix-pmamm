"use strict";
const FALLBACK_URL = "https://api.devnet.solana.com";

// Same host rule as loadCfg in upstream.cjs, without the env keys, so the browser bundle can carry it.
function isDevnetHttps(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:") return false;
  return !u.hostname.split(".").some((l) => /mainnet/i.test(l)) && /(^|[.-])devnet([.-]|$)/i.test(u.hostname);
}

module.exports = { FALLBACK_URL, isDevnetHttps };
