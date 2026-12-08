"use strict";
const { createLimiter } = require("./_lib/limit.cjs");
const { FALLBACK_URL, createDevnetCheck, loadCfg, upstream, post, RETRY_STATUS, leaksKey } = require("./_lib/upstream.cjs");
const { send, clientIp, readBody } = require("./_lib/http.cjs");

const ALLOWED = new Set([
  "getAccountInfo", "getMultipleAccounts", "getLatestBlockhash", "getBalance", "getTokenAccountBalance",
  "getSignatureStatuses", "getSignaturesForAddress", "simulateTransaction", "sendTransaction", "getSlot",
  "getMinimumBalanceForRentExemption", "getBlockHeight", "getTransaction", "getGenesisHash", "getTokenSupply",
]);
const MAX_BATCH = 10;

const ERR = {
  rate: [429, "rate limit"],
  method: [405, "method not allowed"],
  large: [413, "request too large"],
  bad: [400, "bad request"],
  batch: [400, "batch too large"],
  network: [503, "wrong network"],
  forbidden: [403, "rpc method not allowed"],
  upstream: [502, "rpc unavailable"],
};

const fail = (res, kind) => send(res, ERR[kind][0], JSON.stringify({ error: ERR[kind][1] }), kind === "method" ? { allow: "POST" } : {});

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

function createRpcHandler(opts = {}) {
  const cfg = loadCfg(opts.env || process.env);
  const up = upstream(cfg);
  const fetchFn = opts.fetch || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 8000;
  const allow = createLimiter({ max: opts.max || 120, windowMs: opts.windowMs || 60000, now: opts.now });
  const pub = { url: FALLBACK_URL, headers: { "content-type": "application/json" } };
  const isDevnet = createDevnetCheck(fetchFn, [up, pub], timeoutMs);

  return async function handler(req, res) {
    try {
      const ip = clientIp(req);
      if (!allow(ip)) return fail(res, "rate");
      if (req.method !== "POST") return fail(res, "method");
      const text = await readBody(req);
      if (text === null) return fail(res, "large");
      const { verdict, parsed, n } = checkCalls(text);
      if (verdict !== "ok") return fail(res, verdict);
      if (n > 1 && !allow(ip, n - 1)) return fail(res, "rate");
      const body = JSON.stringify(parsed);
      if ((Array.isArray(parsed) ? parsed : [parsed]).some((c) => c.method === "sendTransaction") && !(await isDevnet())) return fail(res, "network");

      const sending = (Array.isArray(parsed) ? parsed : [parsed]).some((c) => c.method === "sendTransaction");
      const useUp = up && (!sending || (await isDevnet.verified(up)));
      let r = useUp ? await post(fetchFn, up.url, up.headers, body, timeoutMs) : null;
      let fellBack = !useUp;
      const jsonRpcError = (x) => { try { return Boolean(JSON.parse(x.text).error); } catch { return false; } };
      if (!r || r.status === 0 || RETRY_STATUS(r.status) || (!Array.isArray(parsed) && r.status === 200 && jsonRpcError(r))) {
        fellBack = true;
        if (sending && !(await isDevnet.verified(pub))) return fail(res, "network");
        r = await post(fetchFn, pub.url, pub.headers, body, timeoutMs);
      }
      if (r.status !== 200 || leaksKey(r.text, cfg.key)) return fail(res, "upstream");
      send(res, 200, r.text, fellBack ? { "x-rpc-fallback": "1" } : {});
    } catch { fail(res, "upstream"); }
  };
}

module.exports = { createRpcHandler, ALLOWED };
