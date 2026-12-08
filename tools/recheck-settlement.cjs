"use strict";

const ASSETS = {
  BTC: { coinbase: "BTC-USD", kraken: "XBTUSD" },
  SOL: { coinbase: "SOL-USD", kraken: "SOLUSD" },
  ETH: { coinbase: "ETH-USD", kraken: "ETHUSD" },
};
const AGREE_LIMIT = 0.002;
const iso = (ms) => new Date(ms).toISOString();

async function fetchJson(fetchFn, url) {
  const res = await fetchFn(url, { headers: { "User-Agent": "mercatrix-recheck" } });
  if (!res.ok) throw new Error(`${url} responded HTTP ${res.status}`);
  return res.json();
}

function coinbaseClose(body, startS) {
  if (!Array.isArray(body)) return null;
  const row = body.find((r) => Array.isArray(r) && r[0] === startS);
  const close = row ? Number(row[4]) : NaN;
  return Number.isFinite(close) && close > 0 ? close : null;
}

function krakenClose(body, startS) {
  const result = body && typeof body === "object" ? body.result : null;
  if (!result || typeof result !== "object") return null;
  const key = Object.keys(result).find((k) => k !== "last");
  const rows = key ? result[key] : null;
  if (!Array.isArray(rows)) return null;
  const row = rows.find((r) => Array.isArray(r) && Number(r[0]) === startS);
  const close = row ? Number(row[4]) : NaN;
  return Number.isFinite(close) && close > 0 ? close : null;
}

async function recheck({ asset, strike, endMs, nowMs }, opts = {}) {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const pairs = ASSETS[String(asset ?? "").toUpperCase()];
  if (!pairs) throw new Error(`asset must be BTC, SOL or ETH (got ${JSON.stringify(asset)})`);
  if (!(Number.isFinite(strike) && strike > 0)) {
    throw new Error(`strike must be a positive number (got ${JSON.stringify(strike)})`);
  }
  if (!Number.isFinite(endMs) || endMs % 60_000 !== 0) {
    throw new Error(`end time must be on a whole minute (got ${Number.isFinite(endMs) ? iso(endMs) : endMs})`);
  }
  if (!Number.isFinite(nowMs)) throw new Error("nowMs is required");

  const startMs = endMs - 60_000;
  const startS = startMs / 1000;
  const cbUrl =
    `https://api.exchange.coinbase.com/products/${pairs.coinbase}/candles` +
    `?granularity=60&start=${iso(startMs)}&end=${iso(endMs)}`;
  const krUrl =
    `https://api.kraken.com/0/public/OHLC?pair=${pairs.kraken}&interval=1&since=${startS}`;

  const finalNow = nowMs >= endMs;
  const [cbClose, krClose] = await Promise.all([
    fetchJson(fetchFn, cbUrl).then((b) => (finalNow ? coinbaseClose(b, startS) : null)),
    fetchJson(fetchFn, krUrl).then((b) => (finalNow ? krakenClose(b, startS) : null)),
  ]);

  const base = {
    method: "candle-close",
    asset: String(asset).toUpperCase(),
    strike,
    endIso: iso(endMs),
    sources: [
      { source: "coinbase", close: cbClose, candleStartIso: iso(startMs), url: cbUrl },
      { source: "kraken", close: krClose, candleStartIso: iso(startMs), url: krUrl },
    ],
  };

  if (cbClose === null) {
    return { ...base, diffPct: null, mean: null, status: "held", outcome: null,
      heldReason: `No coinbase candle for the minute ending ${iso(endMs)}` };
  }
  if (krClose === null) {
    return { ...base, diffPct: null, mean: null, status: "held", outcome: null,
      heldReason: `No kraken candle for the minute ending ${iso(endMs)}` };
  }

  const diff = Math.abs(cbClose / krClose - 1);
  if (diff > AGREE_LIMIT) {
    return { ...base, diffPct: diff * 100, mean: null, status: "held", outcome: null,
      heldReason:
        `Sources disagree: coinbase ${cbClose.toFixed(2)} vs kraken ${krClose.toFixed(2)} ` +
        `(${(diff * 100).toFixed(2)}% > ${(AGREE_LIMIT * 100).toFixed(2)}%)` };
  }
  const mean = (cbClose + krClose) / 2;
  return { ...base, diffPct: diff * 100, mean, status: "resolved",
    outcome: mean >= strike ? "YES" : "NO", heldReason: null };
}

function parseArgs(argv) {
  const out = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      out.json = true;
    } else if ((a === "--asset" || a === "--strike" || a === "--end") && argv[i + 1] !== undefined) {
      out[a.slice(2)] = argv[++i];
    } else {
      throw new Error(`unknown or incomplete argument: ${a}`);
    }
  }
  return out;
}

function printHuman(r) {
  console.log(`recheck-settlement ${r.method} ${r.asset} strike ${r.strike} end ${r.endIso}`);
  for (const s of r.sources) {
    const close = s.close === null ? "no candle" : s.close.toFixed(2);
    console.log(`${s.source.padEnd(8)} close ${close}  candle ${s.candleStartIso}  ${s.url}`);
  }
  if (r.status === "held") {
    console.log(`held: ${r.heldReason}`);
    return;
  }
  console.log(`diff ${r.diffPct.toFixed(2)}% (limit ${(AGREE_LIMIT * 100).toFixed(2)}%)  mean ${r.mean.toFixed(2)}`);
  console.log(`outcome ${r.outcome}`);
}

async function main(argv) {
  try {
    const args = parseArgs(argv);
    if (args.end === undefined) {
      throw new Error("--end is required, for example --end 2026-12-08T14:07:00Z");
    }
    const endMs = Date.parse(args.end);
    if (Number.isNaN(endMs)) throw new Error(`--end is not a valid ISO time: ${args.end}`);
    const r = await recheck({ asset: args.asset, strike: Number(args.strike), endMs, nowMs: Date.now() });
    if (args.json) console.log(JSON.stringify(r));
    else printHuman(r);
    return 0;
  } catch (err) {
    process.stderr.write(`recheck-settlement: ${err.message}\n`);
    return 2;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = { recheck, main, ASSETS };
