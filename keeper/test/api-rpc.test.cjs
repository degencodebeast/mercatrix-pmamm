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
const UP = "https://rpc.example-provider.test/path";
const ENV = { RPC_URL: UP, RPC_KEY: KEY };
const seen = []; // every response, for the secret scan
const rpc = (method, params = [], id = 1) => ({ jsonrpc: "2.0", id, method, params });

function mkReq(body, { method = "POST", ip = "1.2.3.4", headers = {} } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const req = Readable.from(text === undefined ? [] : [Buffer.from(text)]);
  req.method = method;
  req.headers = { "x-forwarded-for": `${ip}, 10.0.0.1`, ...headers };
  return req;
}
function run(handler, req) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); },
      end(b) { const r = { status: this.statusCode, headers: this.headers, body: b }; seen.push(r); resolve(r); } };
    handler(req, res).catch(reject);
  });
}
// upstream stub: replies by URL host. calls[] records url + headers + body.
function stub(replies) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: init.body });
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
  for (const m of ALLOWED) assert.equal((await run(mk(stub([ok()])), mkReq(rpc(m)))).status, 200, m);
  assert.equal(ALLOWED.size, 11);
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
  assert.equal((await run(h, mkReq(rpc("getSlot"), { ip: "9.9.9.9" }))).status, 200); // other IP unaffected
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
