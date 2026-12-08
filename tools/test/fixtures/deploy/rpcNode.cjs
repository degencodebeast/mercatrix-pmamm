"use strict";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

function makeNode(opts = {}) {
  const o = {
    genesis: DEVNET_GENESIS,
    slot: 283461234,
    blockhash: "FakeBlockhashFakeBlockhashFakeBlockhash1234",
    vote: { result: [{ signature: "fakesig" }] },
    ...opts,
  };
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: (init.method || "GET").toUpperCase(), headers: init.headers || {}, body: init.body });
    let j = null;
    try { j = JSON.parse(String(init.body)); } catch { j = null; }
    if (!j || typeof j.method !== "string") return new Response(JSON.stringify({ error: "bad request" }), { status: 400 });
    if (j.method === "getGenesisHash") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: o.genesis }), { status: 200 });
    if (j.method === "getSlot") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: o.slot }), { status: 200 });
    if (j.method === "getLatestBlockhash") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { blockhash: o.blockhash } } }), { status: 200 });
    }
    if (j.method === "getSignaturesForAddress") {
      const body = o.vote && o.vote.error
        ? { jsonrpc: "2.0", id: 1, error: o.vote.error }
        : { jsonrpc: "2.0", id: 1, result: o.vote.result };
      return new Response(JSON.stringify(body), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "rpc method not allowed" }), { status: 403 });
  };
  return { fetch, calls };
}

module.exports = { makeNode, DEVNET_GENESIS };
