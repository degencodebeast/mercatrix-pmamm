"use strict";
// /api/rpc: JSON-RPC proxy so the browser never sees the RPC key. Plain (req, res) handler, no Vercel types.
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

// These headers are trusted only behind Vercel, which sets them itself and overwrites client values.
// Anywhere else a client can forge them. x-forwarded-for is the last resort, and then only its LAST entry
// (the hop our edge appended), never the first (client-controlled).
function clientIp(req) {
  const h = req.headers || {};
  const one = (v) => (Array.isArray(v) ? v[0] : v || "").trim();
  const vercel = one(h["x-vercel-forwarded-for"]).split(",")[0].trim();
  if (vercel) return vercel;
  const real = one(h["x-real-ip"]);
  if (real) return real;
  if (req.socket && req.socket.remoteAddress) return req.socket.remoteAddress;
  const xff = one(h["x-forwarded-for"]).split(",");
  return xff[xff.length - 1].trim() || "unknown";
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
    const onData = (c) => {
      size += c.length;
      if (size > MAX_BODY) { chunks.length = 0; req.removeListener("data", onData); req.pause(); resolve(null); return; }
      chunks.push(c);
    };
    req.on("data", onData);
    req.on("end", () => resolve(size > MAX_BODY ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// -> { verdict: "ok" | "bad" | "batch" | "forbidden", parsed, n }. Callers forward JSON.stringify(parsed),
// so the object that was checked is exactly what goes upstream (duplicate keys cannot differ).
function checkCalls(text) {
  let j;
  try { j = JSON.parse(text); } catch { return { verdict: "bad" }; }
  const calls = Array.isArray(j) ? j : [j];
  if (calls.length === 0) return { verdict: "bad" };
  if (calls.length > MAX_BATCH) return { verdict: "batch" };
  for (const c of calls) if (!c || typeof c !== "object" || typeof c.method !== "string") return { verdict: "bad" };
  for (const c of calls) if (!ALLOWED.has(c.method)) return { verdict: "forbidden" };
  return { verdict: "ok", parsed: j, n: calls.length };
}

async function post(fetchFn, url, headers, body, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { method: "POST", headers, body, signal: ac.signal, redirect: "error" });
    return { status: r.status, text: await r.text() };
  } catch { return { status: 0, text: "" }; } // network error or timeout: treated as retryable
  finally { clearTimeout(timer); }
}

// opts: { env, fetch, now, timeoutMs, max, windowMs }. Throws at creation unless RPC_URL is a devnet host.
function createRpcHandler(opts = {}) {
  const cfg = loadCfg(opts.env || process.env);
  const up = upstream(cfg);
  const fetchFn = opts.fetch || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 8000;
  const allow = createLimiter({ max: opts.max || 120, windowMs: opts.windowMs || 60000, now: opts.now });
  const pub = { url: FALLBACK_URL, headers: { "content-type": "application/json" } };

  return async function handler(req, res) {
    try {
      const ip = clientIp(req);
      if (!allow(ip)) return fail(res, "rate"); // every request costs 1; a batch pays the rest below
      if (req.method !== "POST") return fail(res, "method");
      const text = await readBody(req);
      if (text === null) return fail(res, "large");
      const { verdict, parsed, n } = checkCalls(text);
      if (verdict !== "ok") return fail(res, verdict);
      if (n > 1 && !allow(ip, n - 1)) return fail(res, "rate");
      const body = JSON.stringify(parsed);

      let r = up ? await post(fetchFn, up.url, up.headers, body, timeoutMs) : null;
      let fellBack = !up;
      if (!r || r.status === 0 || RETRY_STATUS(r.status)) {
        fellBack = true;
        r = await post(fetchFn, pub.url, pub.headers, body, timeoutMs);
      }
      if (r.status !== 200 || (cfg.key && r.text.includes(cfg.key))) return fail(res, "upstream");
      send(res, 200, r.text, fellBack ? { "x-rpc-fallback": "1" } : {});
    } catch { fail(res, "upstream"); }
  };
}

module.exports = { createRpcHandler, ALLOWED };
