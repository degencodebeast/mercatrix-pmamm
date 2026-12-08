"use strict";
// /api/rpc: JSON-RPC proxy so the browser never sees the RPC key. Plain (req, res) handler, no Vercel types.
const { scanText } = require("../secretscan.cjs");
const { createLimiter } = require("./_lib/limit.cjs");
const { FALLBACK_URL, loadCfg, upstream } = require("./_lib/upstream.cjs");

const ALLOWED = new Set([
  "getAccountInfo", "getMultipleAccounts", "getLatestBlockhash", "getBalance", "getTokenAccountBalance",
  "getSignatureStatuses", "getSignaturesForAddress", "simulateTransaction", "sendTransaction", "getSlot",
  "getMinimumBalanceForRentExemption",
]);
const MAX_BATCH = 10;
const MAX_BODY = 64 * 1024;
const RETRY_STATUS = (s) => s === 401 || s === 403 || s === 429 || s >= 500;

// Fixed strings only. Nothing from the upstream (it can hold the URL or key) ever reaches a response.
const ERR = {
  rate: [429, "rate limit"],
  method: [405, "method not allowed"],
  large: [413, "request too large"],
  bad: [400, "bad request"],
  batch: [400, "batch too large"],
  forbidden: [403, "rpc method not allowed"],
  upstream: [502, "rpc unavailable"],
};

function send(res, status, body, extra = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(body);
}
const fail = (res, kind) => send(res, ERR[kind][0], JSON.stringify({ error: ERR[kind][1] }), kind === "method" ? { allow: "POST" } : {});

function clientIp(req) {
  const xff = req.headers && req.headers["x-forwarded-for"];
  const first = (Array.isArray(xff) ? xff[0] : xff || "").split(",")[0].trim();
  return first || (req.socket && req.socket.remoteAddress) || "unknown";
}

// Resolves to the body text, or null when it is over the cap.
function readBody(req) {
  if (req.body !== undefined && req.body !== null) { // already parsed by a host
    const t = typeof req.body === "string" ? req.body : Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
    return Promise.resolve(Buffer.byteLength(t) > MAX_BODY ? null : t);
  }
  const declared = Number(req.headers && req.headers["content-length"]);
  if (declared > MAX_BODY) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { chunks.length = 0; resolve(null); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(size > MAX_BODY ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// "ok" | "bad" | "batch" | "forbidden"
function checkCalls(text) {
  let j;
  try { j = JSON.parse(text); } catch { return "bad"; }
  const calls = Array.isArray(j) ? j : [j];
  if (calls.length === 0) return "bad";
  if (calls.length > MAX_BATCH) return "batch";
  for (const c of calls) if (!c || typeof c !== "object" || typeof c.method !== "string") return "bad";
  for (const c of calls) if (!ALLOWED.has(c.method)) return "forbidden";
  return "ok";
}

async function post(fetchFn, url, headers, body, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { method: "POST", headers, body, signal: ac.signal });
    return { status: r.status, text: await r.text() };
  } catch { return { status: 0, text: "" }; } // network error or timeout: treated as retryable
  finally { clearTimeout(timer); }
}

// opts: { env, fetch, now, timeoutMs, max, windowMs }. Throws at creation if RPC_URL is mainnet.
function createRpcHandler(opts = {}) {
  const cfg = loadCfg(opts.env || process.env);
  const up = upstream(cfg);
  const fetchFn = opts.fetch || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 8000;
  const allow = createLimiter({ max: opts.max || 120, windowMs: opts.windowMs || 60000, now: opts.now });
  const pub = { url: FALLBACK_URL, headers: { "content-type": "application/json" } };

  return async function handler(req, res) {
    try {
      if (!allow(clientIp(req))) return fail(res, "rate");
      if (req.method !== "POST") return fail(res, "method");
      const text = await readBody(req);
      if (text === null) return fail(res, "large");
      const verdict = checkCalls(text);
      if (verdict !== "ok") return fail(res, verdict);

      let r = up ? await post(fetchFn, up.url, up.headers, text, timeoutMs) : null;
      let fellBack = !up;
      if (!r || r.status === 0 || RETRY_STATUS(r.status)) {
        fellBack = true;
        r = await post(fetchFn, pub.url, pub.headers, text, timeoutMs);
      }
      if (r.status !== 200 || scanText(r.text, cfg.key, cfg.key).length > 0) return fail(res, "upstream");
      send(res, 200, r.text, fellBack ? { "x-rpc-fallback": "1" } : {});
    } catch { fail(res, "upstream"); }
  };
}

module.exports = { createRpcHandler, ALLOWED };
