"use strict";
// Market name -> {asset, strike}. Pure. Only "asset above strike" shapes parse: `>`, `>=`, `≥`, `above`
// ("SOL > $59 at 04:45 UTC", "BTC≥$43,389.34 · Dec 05 19:00 UTC · 15m", "Will SOL be above $73.65 at 19:16 UTC?").
// Below-strike shapes ("SOL<=74.50 by ...") are not parsed: the page lists YES-above markets only.
// The end time comes from the chain `endTs`, never from the name.
// A wrong parse shows a false mispricing, so anything not certain is refused: a name with a second asset token
// (ratio, compound), an asset next to "/", any below operator anywhere, or a strike like 57.000 (thousands or decimals?).

const ASSETS = new Set(["BTC", "SOL", "ETH"]);
const STRIKE_MAX = 1e7;
const NAME_RE = new RegExp(
  "(?<![A-Za-z0-9])\\$?(BTC|SOL|ETH)(?![A-Za-z0-9])" + // the asset as its own token
  "\\s*(?:be\\s+)?(?:>=|≥|>|above\\b)\\s*" +             // above, never below
  "\\$?(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)([kK])?" + // strike: 1,430  59.5184  100k
  "(?![\\d.,])" +
  "(?=\\s*$|\\s*[?@·|,]|\\s+(?:at|by|on|in)\\b)",         // then the end of the name or a time cue
  "u",
);

const ASSET_TOKEN_RE = /(?<![A-Za-z0-9])\$?(?:BTC|SOL|ETH)(?![A-Za-z0-9])/gu;
const BELOW_RE = /[<≤≦﹤⩽＜≯]|(?<![A-Za-z])(?:below|under|lower|less|down|falls?|drops?|not|never|unless|fails?|won'?t|isn'?t)(?![A-Za-z])/iu;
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
