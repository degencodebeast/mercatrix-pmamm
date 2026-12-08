"use strict";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>pm-AMM</title></head>'
  + '<body><div id="app"></div><script type="module" src="/js/pmamm/main.mjs"></script></body></html>';

function row(over = {}) {
  return {
    pda: "pmAMMfakePDAfakePDAfakePDAfakePDAfakePD", name: "BTC up or down - demo", asset: "BTC",
    strike: 42000.5, endTs: 1762587600, poolPrice: 0.51, fair: 0.49, u: 0.02, gap: 0.02,
    side: "yes", suggestedUsdc: 5, priceAfter: 42010, tested: true, tradable: true, ...over,
  };
}

const res = (text, status, headers = {}) => new Response(text, { status, headers });
const errorBody = (msg) => JSON.stringify({ error: msg });

function makeSite(opts = {}) {
  const o = {
    pageStatus: 200, pageBody: PAGE, pageCt: "text/html; charset=utf-8", pageHeaders: {},
    scanStatus: 200, scanRows: [row()], scanDropKeys: [], scanCache: "hit",
    scanPostStatus: 405, scanPostAllow: "GET",
    genesis: DEVNET_GENESIS, slotResult: 283461234,
    forbiddenStatus: 403, airdropStatus: 403,
    batchStatus: 400,
    rpcGetStatus: 405,
    sponsorGetStatus: 405, sponsorGetBody: errorBody("method not allowed"),
    rate429AtPost: 126,
    ...opts,
  };
  const calls = [];
  let posts = 0;

  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || "GET").toUpperCase();
    calls.push({ method, path: u.pathname });

    if (u.pathname === "/pmamm" && method === "GET") {
      return res(o.pageBody, o.pageStatus, { "content-type": o.pageCt, ...o.pageHeaders });
    }
    if (u.pathname === "/api/scan" && method === "GET") {
      const fixed = { schema: 1, scannedAt: 1762584000000, feed: { assets: {} }, counts: { markets: o.scanRows.length } };
      const body = {};
      for (const k of ["schema", "scannedAt", "feed", "counts", "rows"]) {
        if (o.scanDropKeys.includes(k)) continue;
        body[k] = k === "rows" ? o.scanRows : fixed[k];
      }
      return res(JSON.stringify(body), o.scanStatus, { "content-type": "application/json", "x-scan-cache": o.scanCache });
    }
    if (u.pathname === "/api/scan" && method === "POST") {
      const headers = o.scanPostStatus === 405 ? { allow: o.scanPostAllow } : {};
      return res(errorBody("method not allowed"), o.scanPostStatus, headers);
    }
    if (u.pathname === "/api/rpc" && method !== "POST") {
      const headers = o.rpcGetStatus === 405 ? { allow: "POST" } : {};
      return res(errorBody("method not allowed"), o.rpcGetStatus, headers);
    }
    if (u.pathname === "/api/rpc") {
      posts += 1;
      if (o.rate429AtPost !== null && posts >= o.rate429AtPost) return res(errorBody("rate limit"), 429);
      let j = null;
      try { j = JSON.parse(String(init.body)); } catch { return res(errorBody("bad request"), 400); }
      if (Array.isArray(j)) {
        if (j.length > 10) {
          return o.batchStatus === 400
            ? res(errorBody("batch too large"), 400)
            : res(JSON.stringify({ jsonrpc: "2.0", id: 1, result: j.map(() => 1) }), 200);
        }
        return res(JSON.stringify(j.map((c) => ({ jsonrpc: "2.0", id: c.id, result: 1 }))), 200);
      }
      if (!j || typeof j.method !== "string") return res(errorBody("bad request"), 400);
      if (j.method === "getGenesisHash") return res(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: o.genesis }), 200);
      if (j.method === "getSlot") return res(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: o.slotResult }), 200);
      if (j.method === "getProgramAccounts") {
        return o.forbiddenStatus === 403
          ? res(errorBody("rpc method not allowed"), 403)
          : res(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: [] }), 200);
      }
      if (j.method === "requestAirdrop") {
        return o.airdropStatus === 403
          ? res(errorBody("rpc method not allowed"), 403)
          : res(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: "sig" }), 200);
      }
      return res(errorBody("rpc method not allowed"), 403);
    }
    if (u.pathname === "/api/sponsor") {
      if (method === "POST") return res(errorBody("method not allowed"), 405, { allow: "POST" });
      if (o.sponsorGetStatus === 405) return res(errorBody("method not allowed"), 405, { allow: "POST" });
      if (o.sponsorGetStatus === 200) return res(o.sponsorGetBody, 200, { "content-type": "application/json" });
      return res("upstream error", o.sponsorGetStatus);
    }
    return res("not found", 404);
  };
  return { fetch, calls };
}

module.exports = { makeSite, row, PAGE, DEVNET_GENESIS };
