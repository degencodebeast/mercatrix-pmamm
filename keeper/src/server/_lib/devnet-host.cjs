"use strict";
const FALLBACK_URL = "https://api.devnet.solana.com";

function isDevnetHttps(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:") return false;
  return !u.hostname.split(".").some((l) => /mainnet/i.test(l)) && /(^|[.-])devnet([.-]|$)/i.test(u.hostname);
}

module.exports = { FALLBACK_URL, isDevnetHttps };
