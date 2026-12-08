"use strict";
const ASSETS = new Set(["BTC", "SOL", "ETH"]);
const STRIKE_MAX = 1e7;
const NAME_RE = new RegExp(
  "(?<![A-Za-z0-9])\\$?(BTC|SOL|ETH)(?![A-Za-z0-9])" +
  "\\s*(?:be\\s+)?(?:>=|≥|>|above\\b)\\s*" +
  "\\$?(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)([kK])?" +
  "(?![\\d.,])" +
  "(?=\\s*$|\\s*[?@·|,]|\\s+(?:at|by|on|in)\\b)",
  "u",
);

const ASSET_TOKEN_RE = /(?<![A-Za-z0-9])\$?(?:BTC|SOL|ETH)(?![A-Za-z0-9])/gu;
const BELOW_RE = /[<≤≦﹤⩽＜≯≱]|(?<![A-Za-z])(?:below|under|lower|less|down|falls?|drops?|not|no|never|unless|fails?|won['’]?t|isn['’]?t|doesn['’]?t)(?![A-Za-z])/iu;
const PAIR_RE = /\/\s*\$?(?:BTC|SOL|ETH)(?![A-Za-z0-9])|(?<![A-Za-z0-9])\$?(?:BTC|SOL|ETH)\s*\//u;
const AMBIGUOUS_STRIKE_RE = /^\d{1,3}\.\d{3}$/;

function parseName(name) {
  if (typeof name !== "string") return null;
  if ((name.match(ASSET_TOKEN_RE) || []).length !== 1 || BELOW_RE.test(name) || PAIR_RE.test(name)) return null;
  const m = NAME_RE.exec(name);
  if (!m || !ASSETS.has(m[1])) return null;
  if (AMBIGUOUS_STRIKE_RE.test(m[2])) return null;
  const strike = Number(m[2].replace(/,/g, "")) * (m[3] ? 1000 : 1);
  if (!(strike > 0) || strike > STRIKE_MAX) return null;
  return { asset: m[1], strike };
}

module.exports = { ASSETS, parseName };
