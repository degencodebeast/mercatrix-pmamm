"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRpcHandler, ALLOWED } = require("../src/server/rpc.cjs");
const { scanText } = require("../src/secretscan.cjs");
const { build } = require("../scripts/build-dashboard.cjs");

const KEY = "k3y-0123456789-abcdef-SECRET";
const UP = "https://devnet.example-provider.test/path";
const ENV = { RPC_URL: UP, RPC_KEY: KEY };
process.env.VERCEL = "1";
const seen = [];
const rpc = (method, params = [], id = 1) => ({ jsonrpc: "2.0", id, method, params });

function mkReq(body, { method = "POST", ip = "1.2.3.4", headers = {} } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const req = Readable.from(text === undefined ? [] : [Buffer.from(text)]);
  req.method = method;
  req.headers = { ...(ip ? { "x-real-ip": ip } : {}), ...headers };
  return req;
}
function run(handler, req) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); },
      end(b) { const r = { status: this.statusCode, headers: this.headers, body: b }; seen.push(r); resolve(r); } };
    handler(req, res).catch(reject);
  });
}
function stub(replies) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: init.body, redirect: init.redirect });
    const r = replies[calls.length - 1] ?? replies[replies.length - 1];
    if (r === "hang") return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    return { status: r.status, text: async () => r.text };
  };
  f.calls = calls;
  return f;
}
const ok = (result = 5) => ({ status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 1, result }) });
const mk = (fetch, extra = {}) => createRpcHandler({ env: ENV, fetch, timeoutMs: 30, ...extra });

test.after(() => {
  assert.ok(seen.length > 15);
  for (const r of seen) {
    assert.deepEqual(scanText(String(r.body), KEY, KEY), []);
    assert.deepEqual(scanText(JSON.stringify(r.headers), KEY, KEY), []);
  }
});

test("allowed method passes, returns upstream JSON, key goes upstream as x-api-key only", async () => {
  const f = stub([ok(777)]);
  const r = await run(mk(f), mkReq(rpc("getSlot")));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).result, 777);
  assert.equal(r.headers["x-rpc-fallback"], undefined);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].headers["x-api-key"], KEY);
  assert.equal(f.calls[0].url, UP);
});

test("helius-style host gets ?api-key= and no header", async () => {
  const f = stub([ok()]);
  const h = createRpcHandler({ env: { RPC_URL: "https://devnet.helius-rpc.com", RPC_KEY: KEY }, fetch: f });
  await run(h, mkReq(rpc("getSlot")));
  assert.equal(new URL(f.calls[0].url).searchParams.get("api-key"), KEY);
  assert.equal(f.calls[0].headers["x-api-key"], undefined);
});

test("every allowlisted method passes", async () => {
  for (const m of ALLOWED) assert.equal((await run(mk(genesisAware(DEVNET_GENESIS)), mkReq(rpc(m)))).status, 200, m);
  assert.equal(ALLOWED.size, 15);
});

test("the read-only methods the chain adapter needs pass; getProgramAccounts still fails", async () => {
  for (const m of ["getBlockHeight", "getTransaction", "getGenesisHash", "getTokenSupply"]) {
    assert.equal((await run(mk(stub([ok()])), mkReq(rpc(m)))).status, 200, m);
  }
  assert.equal((await run(mk(stub([ok()])), mkReq(rpc("getProgramAccounts")))).status, 403);
});

for (const m of ["getProgramAccounts", "requestAirdrop", "madeUpMethod", "constructor", "__proto__"]) {
  test(`${m} gets 403 and never reaches upstream`, async () => {
    const f = stub([ok()]);
    const r = await run(mk(f), mkReq(rpc(m)));
    assert.equal(r.status, 403);
    assert.equal(f.calls.length, 0);
  });
}

test("one bad method inside a batch rejects the whole batch", async () => {
  const f = stub([ok()]);
  const r = await run(mk(f), mkReq([rpc("getSlot"), rpc("getProgramAccounts")]));
  assert.equal(r.status, 403);
  assert.equal(f.calls.length, 0);
});

test("batch of 10 passes, batch of 11 is rejected", async () => {
  const mkBatch = (n) => Array.from({ length: n }, (_, i) => rpc("getSlot", [], i));
  assert.equal((await run(mk(stub([ok()])), mkReq(mkBatch(10)))).status, 200);
  const f = stub([ok()]);
  assert.equal((await run(mk(f), mkReq(mkBatch(11)))).status, 400);
  assert.equal(f.calls.length, 0);
});

test("malformed bodies get 400", async () => {
  for (const b of ["not json", "[]", "null", "42", JSON.stringify({ id: 1 }), JSON.stringify({ method: 5 })])
    assert.equal((await run(mk(stub([ok()])), mkReq(b))).status, 400, b);
});

test("oversized body is rejected with 413 (stream and content-length)", async () => {
  const f = stub([ok()]);
  const big = JSON.stringify(rpc("getSlot", ["x".repeat(65 * 1024)]));
  assert.equal((await run(mk(f), mkReq(big))).status, 413);
  assert.equal((await run(mk(f), mkReq("{}", { headers: { "content-length": String(70 * 1024) } }))).status, 413);
  assert.equal(f.calls.length, 0);
  const small = JSON.stringify(rpc("getSlot", ["x".repeat(60 * 1024)]));
  assert.equal((await run(mk(f), mkReq(small))).status, 200);
});

test("pre-parsed body is also capped", async () => {
  const req = mkReq("");
  req.body = rpc("getSlot", ["x".repeat(65 * 1024)]);
  assert.equal((await run(mk(stub([ok()])), req)).status, 413);
});

test("GET and other verbs are rejected", async () => {
  const f = stub([ok()]);
  for (const method of ["GET", "PUT", "DELETE", "OPTIONS"]) assert.equal((await run(mk(f), mkReq("", { method }))).status, 405);
  assert.equal(f.calls.length, 0);
});

test("mainnet RPC_URL is refused at start, error text has no URL", () => {
  const url = "https://mainnet.example-provider.test/?api-key=" + KEY;
  assert.throws(() => createRpcHandler({ env: { RPC_URL: url, RPC_KEY: KEY } }), (e) => {
    assert.match(e.message, /mainnet/);
    assert.equal(e.message.includes("example-provider"), false);
    assert.equal(e.message.includes(KEY), false);
    return true;
  });
});

test("rate limit trips on call 121 within the window and resets after", async () => {
  let t = 1_000_000;
  const h = mk(stub([ok()]), { now: () => t });
  for (let i = 1; i <= 120; i++) assert.equal((await run(h, mkReq(rpc("getSlot")))).status, 200, `call ${i}`);
  assert.equal((await run(h, mkReq(rpc("getSlot")))).status, 429);
  assert.equal((await run(h, mkReq(rpc("getSlot"), { ip: "9.9.9.9" }))).status, 200);
  t += 59_000;
  assert.equal((await run(h, mkReq(rpc("getSlot")))).status, 429);
  t += 1_001;
  assert.equal((await run(h, mkReq(rpc("getSlot")))).status, 200);
});

test("fallback on upstream 429 sets x-rpc-fallback and uses the public devnet RPC without the key", async () => {
  const f = stub([{ status: 429, text: `slow down ${UP}?api-key=${KEY}` }, ok(42)]);
  const r = await run(mk(f), mkReq(rpc("getSlot")));
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-rpc-fallback"], "1");
  assert.equal(JSON.parse(r.body).result, 42);
  assert.equal(f.calls[1].url, "https://api.devnet.solana.com");
  assert.equal(JSON.stringify(f.calls[1]).includes(KEY), false);
});

test("fallback on 401, 403 and 500", async () => {
  for (const status of [401, 403, 500, 503])
    assert.equal((await run(mk(stub([{ status, text: "x" }, ok()])), mkReq(rpc("getSlot")))).headers["x-rpc-fallback"], "1", String(status));
});

test("fallback on timeout", async () => {
  const f = stub(["hang", ok(9)]);
  const r = await run(mk(f), mkReq(rpc("getSlot")));
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-rpc-fallback"], "1");
  assert.equal(f.calls.length, 2);
});

test("fallback on network error", async () => {
  let n = 0;
  const f = async () => { if (n++ === 0) throw new Error(`connect failed ${UP}?api-key=${KEY}`); return { status: 200, text: async () => JSON.stringify({ result: 1 }) }; };
  const r = await run(mk(f), mkReq(rpc("getSlot")));
  assert.equal(r.headers["x-rpc-fallback"], "1");
});

test("both upstreams fail: fixed 502, upstream text never returned", async () => {
  const r = await run(mk(stub([{ status: 429, text: `${KEY} ${UP}` }, { status: 500, text: `${KEY} ${UP}` }])), mkReq(rpc("getSlot")));
  assert.equal(r.status, 502);
  assert.deepEqual(JSON.parse(r.body), { error: "rpc unavailable" });
});

test("non-retryable upstream status (400) is not forwarded", async () => {
  const f = stub([{ status: 400, text: `bad ${UP}` }]);
  const r = await run(mk(f), mkReq(rpc("getSlot")));
  assert.equal(r.status, 502);
  assert.equal(f.calls.length, 1);
});

test("a 200 body that echoes the key is replaced, not forwarded", async () => {
  const r = await run(mk(stub([{ status: 200, text: JSON.stringify({ result: KEY }) }])), mkReq(rpc("getSlot")));
  assert.equal(r.status, 502);
  assert.equal(r.body.includes(KEY), false);
});

test("no RPC_URL: public devnet only, marked as fallback", async () => {
  const f = stub([ok()]);
  const r = await run(createRpcHandler({ env: {}, fetch: f }), mkReq(rpc("getSlot")));
  assert.equal(r.headers["x-rpc-fallback"], "1");
  assert.equal(f.calls[0].url, "https://api.devnet.solana.com");
});

test("committed dashboard/api/rpc.js equals a fresh build, and holds no key or host", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rpcbuild-"));
  const [fresh] = build(dir);
  const committed = fs.readFileSync(path.join(__dirname, "..", "..", "dashboard", "api", "rpc.js"), "utf8");
  assert.equal(fs.readFileSync(fresh, "utf8"), committed);
  assert.deepEqual(scanText(committed, KEY, KEY), []);
});

test("duplicate-key body: what is forwarded is what was checked (also text/plain)", async () => {
  const dup = '{"jsonrpc":"2.0","id":1,"method":"getProgramAccounts","method":"getSlot"}';
  for (const headers of [{}, { "content-type": "text/plain" }]) {
    const f = stub([ok()]);
    assert.equal((await run(mk(f), mkReq(dup, { headers }))).status, 200);
    assert.equal(JSON.parse(f.calls[0].body).method, "getSlot");
    assert.equal(f.calls[0].body.includes("getProgramAccounts"), false);
  }
  const rev = '{"method":"getSlot","method":"getProgramAccounts"}';
  const f = stub([ok()]);
  assert.equal((await run(mk(f), mkReq(rev))).status, 403);
  assert.equal(f.calls.length, 0);
});

test("RPC_URL host must name devnet (allow rule)", () => {
  for (const u of ["https://rpc.helius.xyz/?x=1", "https://solana-api.projectserum.com", "https://rpc.example-provider.test"])
    assert.throws(() => createRpcHandler({ env: { RPC_URL: u, RPC_KEY: KEY } }), (e) => !e.message.includes("helius") && !e.message.includes(KEY), u);
  for (const u of ["https://devnet.helius-rpc.com", "https://devnet.rpc.orbitflare.com", "https://api.devnet.solana.com"])
    assert.doesNotThrow(() => createRpcHandler({ env: { RPC_URL: u, RPC_KEY: KEY } }), u);
});

test("upstream fetch uses redirect:error; a redirect failure falls back without the key", async () => {
  const f = stub([ok()]);
  await run(mk(f), mkReq(rpc("getSlot")));
  assert.equal(f.calls[0].redirect, "error");
  const calls = [];
  const g = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, redirect: init.redirect });
    if (init.redirect !== "error") return { status: 302, text: async () => "" };
    if (calls.length === 1) throw new TypeError("redirect mode is set to error");
    return { status: 200, text: async () => JSON.stringify({ result: 3 }) };
  };
  const r = await run(mk(g), mkReq(rpc("getSlot")));
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-rpc-fallback"], "1");
  assert.equal(calls[1].redirect, "error");
  assert.equal(JSON.stringify(calls[1]).includes(KEY), false);
});

test("rate limit counts each call in a batch", async () => {
  const batch = Array.from({ length: 10 }, (_, i) => rpc("getSlot", [], i));
  const h = mk(stub([ok()]), { now: () => 5_000_000 });
  for (let i = 1; i <= 12; i++) assert.equal((await run(h, mkReq(batch))).status, 200, `batch ${i}`);
  assert.equal((await run(h, mkReq(batch))).status, 429);
  assert.equal((await run(h, mkReq(rpc("getSlot")))).status, 429);
});

test("client ip order on Vercel: x-vercel-forwarded-for, x-real-ip, socket, then last x-forwarded-for entry", async () => {
  await clientIpOrder();
});
async function clientIpOrder() {
  const h = mk(stub([ok()]), { max: 1, now: () => 7_000_000 });
  const go = (headers, sock) => { const r = mkReq(rpc("getSlot"), { ip: null, headers }); if (sock) r.socket = { remoteAddress: sock }; return run(h, r); };
  assert.equal((await go({ "x-vercel-forwarded-for": "1.1.1.1", "x-forwarded-for": "6.6.6.1" })).status, 200);
  assert.equal((await go({ "x-vercel-forwarded-for": "1.1.1.1", "x-forwarded-for": "6.6.6.2" })).status, 429);
  assert.equal((await go({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "6.6.6.3" })).status, 200);
  assert.equal((await go({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "6.6.6.4" })).status, 429);
  assert.equal((await go({ "x-forwarded-for": "6.6.6.5" }, "3.3.3.3")).status, 200);
  assert.equal((await go({ "x-forwarded-for": "6.6.6.6" }, "3.3.3.3")).status, 429);
  assert.equal((await go({ "x-forwarded-for": "7.0.0.1, 4.4.4.4" })).status, 200);
  assert.equal((await go({ "x-forwarded-for": "7.0.0.2, 4.4.4.4" })).status, 429);
}

test("off Vercel, x-vercel-forwarded-for and x-real-ip are ignored and the socket address is used", async () => {
  delete process.env.VERCEL;
  try {
    const h = mk(stub([ok()]), { max: 1, now: () => 8_000_000 });
    const go = (headers) => { const r = mkReq(rpc("getSlot"), { ip: null, headers }); r.socket = { remoteAddress: "3.3.3.3" }; return run(h, r); };
    assert.equal((await go({ "x-vercel-forwarded-for": "1.1.1.1", "x-real-ip": "2.2.2.2" })).status, 200);
    assert.equal((await go({ "x-vercel-forwarded-for": "1.1.1.9", "x-real-ip": "2.2.2.9" })).status, 429);
  } finally { process.env.VERCEL = "1"; }
});

test("a JSON-RPC error in a 200 reply to a single call falls back to the public devnet node; a batch does not", async () => {
  const err = { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message: `Transaction history is not available from this node ${KEY}` } }) };
  const f = stub([err, ok(11)]);
  const r = await run(mk(f), mkReq(rpc("getSignaturesForAddress", ["x"])));
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-rpc-fallback"], "1");
  assert.equal(JSON.parse(r.body).result, 11);
  assert.equal(f.calls[1].url, "https://api.devnet.solana.com");
  const g = stub([{ status: 200, text: JSON.stringify([{ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "x" } }]) }, ok(11)]);
  const b = await run(mk(g), mkReq([rpc("getSlot")]));
  assert.equal(b.headers["x-rpc-fallback"], undefined);
  assert.equal(g.calls.length, 1);
});

test("a 200 body that echoes the URL-encoded key is replaced", async () => {
  const k = "key with/odd+chars&more";
  const h = createRpcHandler({ env: { RPC_URL: UP, RPC_KEY: k }, fetch: stub([{ status: 200, text: JSON.stringify({ r: `u?a=${encodeURIComponent(k)}` }) }]) });
  const r = await run(h, mkReq(rpc("getSlot")));
  assert.equal(r.status, 502);
  assert.equal(r.body.includes(encodeURIComponent(k)), false);
});

test("devnet allow rule: a mainnet label is refused even beside a devnet label; plain devnet hosts pass", () => {
  for (const u of ["https://mainnet.devnet.evil.test", "https://mainnet-devnet.evil.test", "https://devnet.mainnet.evil.test", "https://devnet.mainnet-beta.evil.test", "https://notdevnet.example.test", "https://devnetx.example.test"])
    assert.throws(() => createRpcHandler({ env: { RPC_URL: u } }), /RPC_URL refused/, u);
  for (const u of ["https://devnet.example.test", "https://api.devnet.solana.com", "https://solana-devnet.g.alchemy.com", "https://foo.devnet-rpc.example.test"])
    assert.doesNotThrow(() => createRpcHandler({ env: { RPC_URL: u } }), u);
});


test("limiter at capacity evicts the oldest entry instead of clearing everyone", () => {
  const { createLimiter } = require("../src/server/_lib/limit.cjs");
  const allow = createLimiter({ max: 2, windowMs: 60000, now: () => 1000 });
  for (let i = 0; i < 20000; i++) allow(`ip${i}`);
  assert.equal(allow("ip19999"), true);
  assert.equal(allow("ip20000"), true);
  assert.equal(allow("ip19999"), false);
});

test("oversized stream stops being read and answers 413", async () => {
  let delivered = 0;
  async function* chunks() { for (let i = 0; i < 400; i++) { yield Buffer.alloc(1024, 97); await new Promise((r) => setImmediate(r)); } }
  const req = Readable.from(chunks());
  req.method = "POST";
  req.headers = { "x-forwarded-for": "8.8.8.8" };
  req.on("data", () => { delivered++; });
  const r = await run(mk(stub([ok()])), req);
  assert.equal(r.status, 413);
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(delivered < 100, `read ${delivered} chunks`);
});

test("a 200 body that only mentions a provider host is returned; one with the key is not", async () => {
  const mention = JSON.stringify({ result: { data: "see https://rpc.helius.xyz and mainnet.helius-rpc.com" } });
  const r = await run(mk(stub([{ status: 200, text: mention }])), mkReq(rpc("getAccountInfo")));
  assert.equal(r.status, 200);
  assert.equal(r.body, mention);
  seen.splice(seen.indexOf(r), 1);
  const bad = await run(mk(stub([{ status: 200, text: JSON.stringify({ r: `x${KEY}y` }) }])), mkReq(rpc("getSlot")));
  assert.equal(bad.status, 502);
  assert.deepEqual(JSON.parse(bad.body), { error: "rpc unavailable" });
});

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
function genesisAware(genesis, inner = ok(7)) {
  const calls = [];
  const f = async (url, init) => {
    const { method } = JSON.parse(init.body);
    calls.push(method);
    const r = method === "getGenesisHash" ? { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: genesis }) } : inner;
    return { status: r.status, text: async () => r.text };
  };
  f.calls = calls;
  return f;
}

test("sendTransaction on a non-devnet node is refused with a fixed 503 and is not forwarded", async () => {
  const f = genesisAware(MAINNET_GENESIS);
  const r = await run(mk(f), mkReq(rpc("sendTransaction", ["AAAA"])));
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "wrong network" });
  assert.equal(f.calls.includes("sendTransaction"), false);
});

test("sendTransaction on devnet passes; the check is cached; other methods skip it", async () => {
  const f = genesisAware(DEVNET_GENESIS);
  const h = mk(f);
  assert.equal((await run(h, mkReq(rpc("sendTransaction", ["AAAA"])))).status, 200);
  assert.equal((await run(h, mkReq([rpc("getSlot"), rpc("sendTransaction", ["AAAA"], 2)]))).status, 200);
  assert.equal(f.calls.filter((m) => m === "getGenesisHash").length, 1);
  const g = genesisAware(MAINNET_GENESIS);
  assert.equal((await run(mk(g), mkReq(rpc("getSlot")))).status, 200);
  assert.equal(g.calls.includes("getGenesisHash"), false);
});

test("upstream cannot answer genesis but the public node is devnet: sendTransaction goes to the public node only", async () => {
  const urls = [];
  const f = async (url, init) => {
    const { method } = JSON.parse(init.body);
    if (method === "sendTransaction") urls.push(String(url));
    if (String(url).startsWith(UP) && method === "getGenesisHash") return { status: 403, text: async () => "" };
    const text = method === "getGenesisHash" ? JSON.stringify({ jsonrpc: "2.0", id: 1, result: DEVNET_GENESIS }) : ok(7).text;
    return { status: 200, text: async () => text };
  };
  const r = await run(mk(f), mkReq(rpc("sendTransaction", ["AAAA"])));
  assert.equal(r.status, 200);
  assert.deepEqual(urls, ["https://api.devnet.solana.com"]);
});

function routed({ upGenesis, pubGenesis, upSend = ok(7) }) {
  const sends = [];
  const f = async (url, init) => {
    const { method } = JSON.parse(init.body);
    const isUp = String(url).startsWith(UP);
    if (method === "sendTransaction") sends.push(isUp ? "up" : "pub");
    const r = method === "getGenesisHash"
      ? { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: isUp ? upGenesis : pubGenesis }) }
      : isUp ? upSend : ok(7);
    return { status: r.status, text: async () => r.text };
  };
  f.sends = sends;
  return f;
}

test("upstream is devnet but fails the send with 5xx and the public node is not devnet: 503 and nothing sent to the public node", async () => {
  const f = routed({ upGenesis: DEVNET_GENESIS, pubGenesis: MAINNET_GENESIS, upSend: { status: 500, text: "" } });
  const r = await run(mk(f), mkReq(rpc("sendTransaction", ["AAAA"])));
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "wrong network" });
  assert.deepEqual(f.sends, ["up"]);
});

test("upstream reports a non-devnet genesis while the public node is devnet: 503 and no send anywhere", async () => {
  const f = routed({ upGenesis: MAINNET_GENESIS, pubGenesis: DEVNET_GENESIS });
  const r = await run(mk(f), mkReq(rpc("sendTransaction", ["AAAA"])));
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "wrong network" });
  assert.deepEqual(f.sends, []);
});
