"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { PublicKey, SystemProgram } = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const { createSponsorHandler, DRIP, FEE, FLOOR, ATA_RENT, MUSDC_DROP } = require("../src/server/sponsor.cjs");
const { b58encode, b58decode, ataAddress, MUSDC_MINT } = require("../src/server/_lib/solana.cjs");
const { scanText } = require("../src/secretscan.cjs");
const { build } = require("../scripts/build-dashboard.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function newKey() {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const seed = Buffer.from(jwk.d, "base64url");
  const pub = Buffer.from(jwk.x, "base64url");
  return { secret: JSON.stringify([...seed, ...pub]), pub, address: b58encode(pub), seedB58: b58encode(seed) };
}
const SP = newKey();
const KEY = "k3y-0123456789-abcdef-SECRET";
const UP = "https://devnet.example-provider.test/path";
const ENV = { RPC_URL: UP, RPC_KEY: KEY, SPONSOR_SECRET_KEY: SP.secret };
const NOW = 1_800_000_000_000;
const SOL = 1_000_000_000;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
process.env.VERCEL = "1";
const seen = [];
const recentSigs = (n, age) => Array.from({ length: n }, (_, i) => ({ signature: `s${i}`, blockTime: NOW / 1000 - age, err: null }));

const MINT = new PublicKey(MUSDC_MINT);
const ataOf = (owner) => spl.getAssociatedTokenAddressSync(MINT, new PublicKey(owner), true).toBase58();
const USDC = 1_000_000;

function decodeTx(tx) {
  let o = 0;
  assert.equal(tx[o++], 1);
  const sig = tx.subarray(o, o + 64); o += 64;
  const msg = tx.subarray(o);
  const header = [tx[o], tx[o + 1], tx[o + 2]]; o += 3;
  const nKeys = tx[o++];
  const keys = [];
  for (let i = 0; i < nKeys; i++) { keys.push(new PublicKey(tx.subarray(o, o + 32))); o += 32; }
  o += 32;
  const nIx = tx[o++];
  const ixs = [];
  for (let i = 0; i < nIx; i++) {
    const programIdx = tx[o++];
    const nAcc = tx[o++];
    const accs = [...tx.subarray(o, o + nAcc)]; o += nAcc;
    const len = tx[o++];
    const data = Buffer.from(tx.subarray(o, o + len)); o += len;
    ixs.push({ programIdx, accs, data });
  }
  assert.equal(o, tx.length);
  const [nSig, nRoRoSigned, nRoUnsigned] = header;
  const meta = (i) => ({ isSigner: i < nSig, isWritable: i < nSig - nRoRoSigned || (i >= nSig && i < keys.length - nRoUnsigned) });
  const resolved = ixs.map((x) => ({ programId: keys[x.programIdx], keys: x.accs.map((a) => ({ pubkey: keys[a], ...meta(a) })), data: x.data }));
  return { sig, msg, header, keys, ixs: resolved };
}
const sameIx = (got, want) => {
  assert.equal(got.programId.toBase58(), want.programId.toBase58());
  // Writability is per message, so a key the builder marks writable must be writable here; the reverse can differ.
  assert.deepEqual(got.keys.map((k) => [k.pubkey.toBase58(), k.isSigner]), want.keys.map((k) => [k.pubkey.toBase58(), k.isSigner]));
  want.keys.forEach((k, i) => { if (k.isWritable) assert.ok(got.keys[i].isWritable, `key ${i} must be writable`); });
  assert.equal(got.data.toString("hex"), Buffer.from(want.data).toString("hex"));
};

function chain({ sponsorBal = 1.5 * SOL, sponsorSigs = [], sponsorTok = 200 * USDC } = {}) {
  const st = { bal: { [SP.address]: sponsorBal }, tok: { [ataOf(SP.address)]: sponsorTok }, sigs: { [SP.address]: [...sponsorSigs] }, sent: [], urls: [], genesis: DEVNET_GENESIS };
  const f = async (url, init) => {
    st.urls.push(String(url));
    const { method, params, id } = JSON.parse(init.body);
    let result;
    if (method === "getBalance") result = { value: st.bal[params[0]] || 0 };
    else if (method === "getTokenAccountBalance") {
      if (!(params[0] in st.tok)) return { status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "could not find account" } }) };
      result = { value: { amount: String(st.tok[params[0]]), decimals: 6 } };
    } else if (method === "getSignaturesForAddress") result = (st.sigs[params[0]] || []).slice(0, params[1].limit);
    else if (method === "getGenesisHash") result = st.genesis;
    else if (method === "getLatestBlockhash") result = { value: { blockhash: b58encode(Buffer.alloc(32, 7)) } };
    else if (method === "getSignatureStatuses") result = { value: [{ confirmationStatus: "confirmed" }] };
    else if (method === "sendTransaction") {
      const d = decodeTx(Buffer.from(params[0], "base64"));
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), SP.pub]);
      assert.ok(crypto.verify(null, d.msg, crypto.createPublicKey({ key: spki, format: "der", type: "spki" }), d.sig));
      assert.ok(d.ixs.length === 3 || d.ixs.length === 2);
      const topup = d.ixs.length === 2;
      const to = (topup ? d.ixs[0].keys[2] : d.ixs[0].keys[1]).pubkey.toBase58();
      const name = b58encode(d.sig);
      st.sent.push({ to, name, tx: d });
      if (!topup) st.bal[to] = 50_000_000;
      st.tok[ataOf(to)] = (st.tok[ataOf(to)] || 0) + MUSDC_DROP;
      st.tok[ataOf(SP.address)] -= MUSDC_DROP;
      st.bal[SP.address] -= (topup ? 5_000 : 50_005_000) + 2_039_280;
      st.sigs[to] = [{ signature: name, blockTime: NOW / 1000, err: null }];
      st.sigs[ataOf(to)] = [{ signature: name, blockTime: NOW / 1000, err: null }, ...(st.sigs[ataOf(to)] || [])];
      st.sigs[SP.address].unshift({ signature: name, blockTime: NOW / 1000, err: null });
      result = name;
    } else return { status: 500, text: async () => "" };
    return { status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id, result }) };
  };
  f.st = st;
  return f;
}
function mkReq(body, { method = "POST", ip = "1.2.3.4" } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const req = Readable.from([Buffer.from(text)]);
  req.method = method;
  req.headers = { "x-real-ip": ip };
  return req;
}
function run(handler, req) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); },
      end(b) { const r = { status: this.statusCode, headers: this.headers, body: b }; seen.push(r); resolve(r); } };
    handler(req, res).catch(reject);
  });
}
const mk = (f, extra = {}) => createSponsorHandler({ env: ENV, fetch: f, now: () => NOW, pollMs: 1, max: 1000, ...extra });
const fresh = () => b58encode(crypto.randomBytes(32));
const drip = (h, pubkey, ip) => run(h, mkReq({ pubkey }, { ip }));

test.after(() => {
  assert.ok(seen.length > 10);
  const full58 = b58encode(Buffer.from(JSON.parse(SP.secret)));
  const needles = [KEY, UP, SP.secret, SP.seedB58, full58, "api.devnet", "devnet.example"];
  for (const r of seen) for (const part of [String(r.body), JSON.stringify(r.headers)]) {
    assert.deepEqual(scanText(part, KEY, KEY, [SP.secret, SP.seedB58, full58]), []);
    for (const n of needles) assert.equal(part.includes(n), false);
  }
});

test("first drip succeeds, returns the signature, sends to the burner only", async () => {
  const f = chain();
  const to = fresh();
  const r = await drip(mk(f), to);
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).signature, f.st.sent[0].name);
  assert.equal(f.st.sent.length, 1);
  assert.equal(f.st.sent[0].to, to);
  assert.equal(f.st.urls.every((u) => u.startsWith(UP)), true);
});

test("same pubkey again is refused with no second send", async () => {
  const f = chain();
  const h = mk(f);
  const to = fresh();
  await drip(h, to);
  const r = await drip(h, to);
  assert.equal(r.status, 409);
  assert.deepEqual(JSON.parse(r.body), { error: "already funded" });
  assert.equal(f.st.sent.length, 1);
});

test("an account with signatures but 0 lamports is refused", async () => {
  const f = chain();
  const to = fresh();
  f.st.sigs[to] = [{ signature: "x", blockTime: 1, err: null }];
  assert.equal((await drip(mk(f), to)).status, 409);
  assert.equal(f.st.sent.length, 0);
});

test("an account with lamports and no signatures is refused", async () => {
  const f = chain();
  const to = fresh();
  f.st.bal[to] = 1;
  assert.equal((await drip(mk(f), to)).status, 409);
  assert.equal(f.st.sent.length, 0);
});

test("the 21st drip in an hour is refused; old drips do not count", async () => {
  const recent = (n, age) => Array.from({ length: n }, (_, i) => ({ signature: `s${i}`, blockTime: NOW / 1000 - age, err: null }));
  const f = chain({ sponsorSigs: recent(20, 60) });
  assert.equal((await drip(mk(f), fresh())).status, 429);
  assert.equal(f.st.sent.length, 0);
  const g = chain({ sponsorSigs: [...recent(19, 60), ...recent(6, 4000)] });
  assert.equal((await drip(mk(g), fresh())).status, 200);
  const h = chain({ sponsorSigs: recent(25, 4000) });
  assert.equal((await drip(mk(h), fresh())).status, 200);
});

test("twenty drips pass and the next is refused", async () => {
  const f = chain({ sponsorBal: 5 * SOL });
  const h = mk(f);
  for (let i = 0; i < 20; i++) assert.equal((await drip(h, fresh())).status, 200, String(i));
  assert.equal((await drip(h, fresh())).status, 429);
  assert.equal(f.st.sent.length, 20);
});

test("low sponsor balance is refused at the exact floor", async () => {
  const low = chain({ sponsorBal: FLOOR + DRIP + FEE + ATA_RENT - 1 });
  const r = await drip(mk(low), fresh());
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "sponsor empty" });
  assert.equal(low.st.sent.length, 0);
  const edge = chain({ sponsorBal: FLOOR + DRIP + FEE + ATA_RENT });
  assert.equal((await drip(mk(edge), fresh())).status, 200);
});

test("invalid pubkeys get 400 and never reach the chain", async () => {
  const f = chain();
  const h = mk(f);
  const bad = ["", "abc", "0OIl", fresh() + "1", b58encode(crypto.randomBytes(31)), 5, null, ["x"], { a: 1 }];
  for (const p of bad) assert.equal((await run(h, mkReq({ pubkey: p }))).status, 400, JSON.stringify(p));
  for (const body of ["not json", "[]", "null", "{}", '{"pubkey":1}']) assert.equal((await run(h, mkReq(body))).status, 400, body);
  assert.equal(f.st.urls.length, 0);
});

test("GET is 405 with allow POST", async () => {
  const r = await run(mk(chain()), mkReq("", { method: "GET" }));
  assert.equal(r.status, 405);
  assert.equal(r.headers.allow, "POST");
});

test("per-IP limit applies", async () => {
  const f = chain({ sponsorBal: 5 * SOL });
  const h = mk(f, { max: 5 });
  for (let i = 0; i < 5; i++) assert.equal((await drip(h, fresh(), "9.9.9.9")).status, 200);
  assert.equal((await drip(h, fresh(), "9.9.9.9")).status, 429);
  assert.equal((await drip(h, fresh(), "8.8.8.8")).status, 200);
});

test("a mainnet or non-https RPC_URL is refused at start", () => {
  assert.throws(() => createSponsorHandler({ env: { ...ENV, RPC_URL: "https://mainnet.helius-rpc.com" } }), /mainnet is not allowed/);
  assert.throws(() => createSponsorHandler({ env: { ...ENV, RPC_URL: "http://devnet.example.test" } }), /https/);
  assert.throws(() => createSponsorHandler({ env: { ...ENV, RPC_URL: "https://api.mainnet-beta.solana.com" } }));
});

test("a missing, malformed or mismatched secret gives a fixed 503 and no send", async () => {
  const mismatch = JSON.stringify([...JSON.parse(SP.secret).slice(0, 32), ...Buffer.alloc(32, 1)]);
  for (const s of [undefined, "", "nope", "[1,2,3]", mismatch]) {
    const f = chain();
    const r = await drip(mk(f, { env: { ...ENV, SPONSOR_SECRET_KEY: s } }), fresh());
    assert.equal(r.status, 503);
    assert.deepEqual(JSON.parse(r.body), { error: "sponsor unavailable" });
    assert.equal(f.st.sent.length, 0);
  }
});

test("upstream failure gives a fixed 502; the public devnet fallback is tried after the provider", async () => {
  const urls = [];
  const f = async (url) => { urls.push(String(url)); return { status: 500, text: async () => `boom ${KEY}` }; };
  const r = await drip(mk(f), fresh());
  assert.equal(r.status, 502);
  assert.deepEqual(JSON.parse(r.body), { error: "rpc unavailable" });
  assert.deepEqual([...new Set(urls)], [UP, "https://api.devnet.solana.com"]);
});

test("the sponsor secret never appears in the generated function", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-"));
  const files = build(dir);
  const p = files.find((x) => x.endsWith("sponsor.js"));
  const text = fs.readFileSync(p, "utf8");
  assert.deepEqual(scanText(text, KEY, KEY), []);
  assert.equal(text.includes(SP.secret), false);
  assert.match(text, /module\.exports = toVercel\(createSponsorHandler/);
});

test("a provider JSON-RPC error (no history) falls back to the public devnet node", async () => {
  const inner = chain();
  const f = async (url, init) => {
    const { method, id } = JSON.parse(init.body);
    if (String(url).startsWith(UP) && method === "getSignaturesForAddress") {
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32011, message: `no history ${KEY}` } }) };
    }
    return inner(url, init);
  };
  const r = await drip(mk(f), fresh());
  assert.equal(r.status, 200);
  assert.equal(inner.st.sent.length, 1);
  assert.ok(inner.st.urls.includes("https://api.devnet.solana.com"));
});

test("10 concurrent drips with 19 used this hour send exactly one (cap)", async () => {
  const f = chain({ sponsorBal: 5 * SOL, sponsorSigs: recentSigs(19, 60) });
  const h = mk(f);
  const rs = await Promise.all(Array.from({ length: 10 }, () => drip(h, fresh())));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(rs.filter((r) => r.status === 429).length, 9);
  assert.equal(f.st.sent.length, 1);
});

test("10 concurrent drips with 0.2 SOL send exactly one (balance floor)", async () => {
  const f = chain({ sponsorBal: 0.2 * SOL });
  const h = mk(f);
  const rs = await Promise.all(Array.from({ length: 10 }, () => drip(h, fresh())));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(rs.filter((r) => r.status === 503).length, 9);
  assert.equal(f.st.sent.length, 1);
});

test("10 concurrent drips with 19 used and 0.2 SOL send exactly one", async () => {
  const f = chain({ sponsorBal: 0.2 * SOL, sponsorSigs: recentSigs(19, 60) });
  const h = mk(f);
  const rs = await Promise.all(Array.from({ length: 10 }, () => drip(h, fresh())));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(f.st.sent.length, 1);
});

test("a refused or failed drip frees its pending slot", async () => {
  const f = chain({ sponsorBal: 5 * SOL, sponsorSigs: recentSigs(19, 60) });
  let fail = true;
  const g = async (url, init) => {
    if (fail && JSON.parse(init.body).method === "getLatestBlockhash") return { status: 500, text: async () => "" };
    return f(url, init);
  };
  const h = mk(g);
  assert.equal((await drip(h, fresh())).status, 502);
  fail = false;
  assert.equal((await drip(h, fresh())).status, 200);
});

function withStatuses(f, statuses) {
  const calls = { n: 0 };
  const g = async (url, init) => {
    const { method, id } = JSON.parse(init.body);
    if (method === "getSignatureStatuses") {
      const s = statuses(calls.n++);
      if (s === "error") return { status: 500, text: async () => "" };
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id, result: { value: [s] } }) };
    }
    return f(url, init);
  };
  g.calls = calls;
  g.st = f.st;
  return g;
}

test("a status-poll failure after a successful send still returns 200 with the signature", async () => {
  const g = withStatuses(chain(), () => "error");
  const r = await drip(mk(g), fresh());
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).signature, g.st.sent[0].name);
});

test("polling continues past processed until confirmed", async () => {
  const g = withStatuses(chain(), (i) => ({ confirmationStatus: i < 2 ? "processed" : "confirmed" }));
  const r = await drip(mk(g), fresh());
  assert.equal(r.status, 200);
  assert.equal(g.calls.n, 3);
});

test("an immediate repeat is 409 even when the chain does not show the funds yet; the entry expires after 10 minutes", async () => {
  const f = chain();
  const stale = async (url, init) => {
    const { method } = JSON.parse(init.body);
    if (method === "sendTransaction") {
      const bal = { ...f.st.bal }, sigs = { ...f.st.sigs };
      const out = await f(url, init);
      f.st.bal = bal; f.st.sigs = sigs;
      return out;
    }
    return f(url, init);
  };
  stale.st = f.st;
  let t = NOW;
  const h = mk(stale, { now: () => t });
  const to = fresh();
  assert.equal((await drip(h, to)).status, 200);
  assert.equal((await drip(h, to)).status, 409);
  assert.equal(f.st.sent.length, 1);
  t += 11 * 60 * 1000;
  assert.equal((await drip(h, to)).status, 200);
  assert.equal(f.st.sent.length, 2);
});

test("a non-devnet genesis hash gives a fixed 503 and no send", async () => {
  const f = chain();
  f.st.genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  const r = await drip(mk(f), fresh());
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "wrong network" });
  assert.equal(f.st.sent.length, 0);
});

test("the genesis hash is checked once per instance and before any send", async () => {
  const f = chain({ sponsorBal: 5 * SOL });
  const h = mk(f);
  for (let i = 0; i < 3; i++) assert.equal((await drip(h, fresh())).status, 200);
  const methods = [];
  const g = async (url, init) => { methods.push(JSON.parse(init.body).method); return f(url, init); };
  const h2 = mk(g);
  await drip(h2, fresh());
  await drip(h2, fresh());
  assert.equal(methods.filter((m) => m === "getGenesisHash").length, 1);
  assert.ok(methods.indexOf("getGenesisHash") < methods.indexOf("sendTransaction"));
});

const jitter = (f) => {
  const g = async (url, init) => { await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 8))); return f(url, init); };
  g.st = f.st;
  return g;
};

test("100 concurrent drips send exactly the allowed number: balance floor and hourly cap hold under jitter", async () => {
  const X = DRIP + FEE + ATA_RENT;
  for (let round = 0; round < 3; round++) {
    const f = chain({ sponsorBal: FLOOR + 2 * X + 1 });
    const h = mk(jitter(f));
    const rs = await Promise.all(Array.from({ length: 100 }, () => drip(h, fresh())));
    assert.equal(rs.filter((r) => r.status === 200).length, 2);
    assert.equal(f.st.sent.length, 2);
    assert.ok(f.st.bal[SP.address] >= FLOOR);
  }
  for (let round = 0; round < 3; round++) {
    const f = chain({ sponsorBal: 50 * SOL });
    const h = mk(jitter(f));
    const rs = await Promise.all(Array.from({ length: 100 }, () => drip(h, fresh())));
    assert.equal(rs.filter((r) => r.status === 200).length, 20);
    assert.equal(f.st.sent.length, 20);
  }
});

const PUB = "https://api.devnet.solana.com";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
function upGenesis(f, answer) {
  const sends = [];
  const g = async (url, init) => {
    const { method, id } = JSON.parse(init.body);
    if (method === "sendTransaction") sends.push(String(url));
    if (method === "getGenesisHash" && String(url).startsWith(UP)) {
      if (answer === 403) return { status: 403, text: async () => "" };
      const body = answer === "error" ? { jsonrpc: "2.0", id, error: { code: -32601, message: "no" } } : { jsonrpc: "2.0", id, result: answer };
      return { status: 200, text: async () => JSON.stringify(body) };
    }
    return f(url, init);
  };
  g.st = f.st;
  g.sends = sends;
  return g;
}

for (const [label, answer] of [["403", 403], ["a JSON-RPC error", "error"]]) {
  test(`upstream genesis ${label} with public devnet OK: the send goes to the public node, never the upstream`, async () => {
    const g = upGenesis(chain(), answer);
    const r = await drip(mk(g), fresh());
    assert.equal(r.status, 200);
    assert.deepEqual(g.sends, [PUB]);
  });
}

test("upstream returns a non-devnet genesis hash: fixed 503 and no send anywhere", async () => {
  const g = upGenesis(chain(), MAINNET_GENESIS);
  const r = await drip(mk(g), fresh());
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "wrong network" });
  assert.deepEqual(g.sends, []);
});

test("sends the node does not show yet still count toward the floor and the hourly cap", async () => {
  const lagging = (f) => {
    const g = async (url, init) => {
      const A = ataOf(SP.address);
      const before = { bal: f.st.bal[SP.address], tok: f.st.tok[A], sigs: [...f.st.sigs[SP.address]] };
      const r = await f(url, init);
      if (JSON.parse(init.body).method === "sendTransaction") { f.st.bal[SP.address] = before.bal; f.st.tok[A] = before.tok; f.st.sigs[SP.address] = before.sigs; }
      return r;
    };
    g.st = f.st;
    return g;
  };
  const low = lagging(chain({ sponsorBal: FLOOR + 2 * (DRIP + FEE + ATA_RENT) + 1 }));
  const a = mk(low);
  const floor = [];
  for (let i = 0; i < 3; i++) floor.push((await drip(a, fresh(), `10.0.0.${i}`)).status);
  assert.deepEqual(floor, [200, 200, 503]);
  assert.equal(low.st.sent.length, 2);
  const busy = lagging(chain({ sponsorBal: 50 * SOL, sponsorSigs: recentSigs(18, 60) }));
  const b = mk(busy);
  const cap = [];
  for (let i = 0; i < 3; i++) cap.push((await drip(b, fresh(), `10.0.1.${i}`)).status);
  assert.deepEqual(cap, [200, 200, 429]);
  assert.equal(busy.st.sent.length, 2);
});

const MUSDC_MINT_ID = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";

test("the signed tx holds exactly three instructions, byte-equal to the system program and spl-token builders", async () => {
  const f = chain();
  const to = fresh();
  const r = await drip(mk(f), to);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { signature: f.st.sent[0].name, musdc: MUSDC_DROP / 1e6 });
  assert.equal(typeof JSON.parse(r.body).musdc, "number");
  const sponsor = new PublicKey(SP.address), burner = new PublicKey(to), mint = new PublicKey(MUSDC_MINT_ID);
  assert.equal(MUSDC_MINT, MUSDC_MINT_ID);
  const burnerAta = spl.getAssociatedTokenAddressSync(mint, burner, true), sponsorAta = spl.getAssociatedTokenAddressSync(mint, sponsor);
  const { ixs, header } = f.st.sent[0].tx;
  assert.deepEqual(header, [1, 0, 4]);
  const writable = f.st.sent[0].tx.keys.map((k, i) => [k.toBase58(), i < 4]);
  assert.deepEqual(writable.filter(([, w]) => w).map(([k]) => k), [sponsor, burner, burnerAta, sponsorAta].map((k) => k.toBase58()));
  assert.equal(ixs.length, 3);
  sameIx(ixs[0], SystemProgram.transfer({ fromPubkey: sponsor, toPubkey: burner, lamports: 50_000_000 }));
  sameIx(ixs[1], spl.createAssociatedTokenAccountIdempotentInstruction(sponsor, burnerAta, burner, mint));
  sameIx(ixs[2], spl.createTransferCheckedInstruction(sponsorAta, mint, burnerAta, sponsor, BigInt(MUSDC_DROP), 6));
  assert.equal(f.st.tok[burnerAta.toBase58()], MUSDC_DROP);
});

test("ataAddress equals the spl-token and web3.js derivations for many owners", () => {
  for (let i = 0; i < 40; i++) {
    const o = crypto.randomBytes(32);
    assert.equal(b58encode(ataAddress(o, b58decode(MUSDC_MINT_ID))), spl.getAssociatedTokenAddressSync(MINT, new PublicKey(o), true).toBase58());
  }
});

test("the ATA rent constant is the rent-exempt minimum for a 165 byte token account", () => {
  assert.equal(ATA_RENT, (128 + spl.ACCOUNT_SIZE) * 3480 * 2);
  assert.equal(MUSDC_DROP, 5_000_000);
});

test("a sponsor with less than one drip of mUSDC is refused with a fixed 503 and no send", async () => {
  const low = chain({ sponsorTok: MUSDC_DROP - 1 });
  const r = await drip(mk(low), fresh());
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.body), { error: "sponsor empty" });
  assert.equal(low.st.sent.length, 0);
  const edge = chain({ sponsorTok: MUSDC_DROP });
  assert.equal((await drip(mk(edge), fresh())).status, 200);
});

test("a sponsor with no mUSDC account is refused, not crashed", async () => {
  const f = chain();
  delete f.st.tok[ataOf(SP.address)];
  const r = await drip(mk(f), fresh());
  assert.ok([502, 503].includes(r.status));
  assert.equal(f.st.sent.length, 0);
});

test("100 concurrent drips keep the mUSDC floor and the SOL floor together", async () => {
  for (let round = 0; round < 3; round++) {
    const f = chain({ sponsorBal: 50 * SOL, sponsorTok: 3 * MUSDC_DROP + 1 });
    const h = mk(jitter(f));
    const rs = await Promise.all(Array.from({ length: 100 }, () => drip(h, fresh())));
    assert.equal(rs.filter((r) => r.status === 200).length, 3);
    assert.ok(f.st.tok[ataOf(SP.address)] >= 0);
  }
  const f = chain({ sponsorBal: FLOOR + 2 * (DRIP + FEE + ATA_RENT) + 1, sponsorTok: 50 * MUSDC_DROP });
  const h = mk(jitter(f));
  const rs = await Promise.all(Array.from({ length: 100 }, () => drip(h, fresh())));
  assert.equal(rs.filter((r) => r.status === 200).length, 2);
  assert.ok(f.st.bal[SP.address] >= FLOOR);
});

test("unseen sends count toward the mUSDC floor", async () => {
  const f = chain({ sponsorTok: 2 * MUSDC_DROP });
  const A = ataOf(SP.address);
  const g = async (url, init) => {
    const before = f.st.tok[A], bal = f.st.bal[SP.address], sigs = [...f.st.sigs[SP.address]];
    const r = await f(url, init);
    if (JSON.parse(init.body).method === "sendTransaction") { f.st.tok[A] = before; f.st.bal[SP.address] = bal; f.st.sigs[SP.address] = sigs; }
    return r;
  };
  g.st = f.st;
  const h = mk(g);
  const out = [];
  for (let i = 0; i < 3; i++) out.push((await drip(h, fresh(), `10.1.0.${i}`)).status);
  assert.deepEqual(out, [200, 200, 503]);
});

test("two concurrent drips for one pubkey on a chain that never shows the burner send exactly once", async () => {
  for (let round = 0; round < 20; round++) {
    const f = chain();
    const g = async (url, init) => {
      const r = await f(url, init);
      if (JSON.parse(init.body).method === "sendTransaction") for (const s of f.st.sent) { delete f.st.bal[s.to]; delete f.st.sigs[s.to]; }
      return r;
    };
    g.st = f.st;
    const h = mk(jitter(g));
    const to = fresh();
    const rs = await Promise.all([drip(h, to, "10.2.0.1"), drip(h, to, "10.2.0.2")]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
    assert.equal(f.st.sent.length, 1);
    assert.equal(f.st.bal[to], undefined);
  }
});

const topup = (h, pubkey, ip) => run(h, mkReq({ pubkey, musdcOnly: true }, { ip }));
const err = (r) => JSON.parse(r.body).error;

test("mUSDC top-up sends 5 mUSDC and no SOL to a wallet that already has SOL", async () => {
  const f = chain();
  const to = fresh();
  f.st.bal[to] = 30_000_000;
  const r = await topup(mk(f), to);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { signature: f.st.sent[0].name, musdc: 5 });
  const sent = f.st.sent[0].tx;
  assert.equal(sent.ixs.length, 2);
  assert.equal(sent.ixs.some((x) => x.programId.equals(SystemProgram.programId)), false);
  assert.equal(f.st.bal[to], 30_000_000);
  assert.equal(f.st.tok[ataOf(to)], MUSDC_DROP);
  assert.equal(f.st.bal[SP.address], 1.5 * SOL - 5_000 - ATA_RENT);
  const want = spl.createAssociatedTokenAccountIdempotentInstruction(new PublicKey(SP.address), new PublicKey(ataOf(to)), new PublicKey(to), MINT);
  sameIx(sent.ixs[0], want);
  const chk = spl.createTransferCheckedInstruction(new PublicKey(ataOf(SP.address)), MINT, new PublicKey(ataOf(to)), new PublicKey(SP.address), MUSDC_DROP, 6);
  sameIx(sent.ixs[1], chk);
});

test("a second top-up for the same wallet is refused", async () => {
  const f = chain();
  const h = mk(f);
  const to = fresh();
  assert.equal((await topup(h, to)).status, 200);
  const r = await topup(h, to);
  assert.equal(r.status, 409);
  assert.equal(f.st.sent.length, 1);
  assert.equal((await topup(mk(f), to)).status, 409);
  assert.equal(f.st.sent.length, 1);
});

test("a wallet that got the SOL drip is refused a top-up", async () => {
  const f = chain();
  const to = fresh();
  assert.equal((await drip(mk(f), to)).status, 200);
  f.st.tok[ataOf(to)] = 0;
  assert.equal((await topup(mk(f), to)).status, 409);
  assert.equal(f.st.sent.length, 1);
});

test("a wallet that holds 5 mUSDC or more is refused; 4.99 is topped up", async () => {
  const f = chain();
  const rich = fresh();
  f.st.tok[ataOf(rich)] = 5 * USDC;
  f.st.sigs[ataOf(rich)] = [{ signature: "other", blockTime: 1, err: null }];
  const r = await topup(mk(f), rich);
  assert.equal(r.status, 409);
  assert.equal(f.st.sent.length, 0);
  const poor = fresh();
  f.st.tok[ataOf(poor)] = 5 * USDC - 1;
  f.st.sigs[ataOf(poor)] = [{ signature: "other", blockTime: 1, err: null }];
  assert.equal((await topup(mk(f), poor)).status, 200);
  assert.equal(f.st.sent.length, 1);
});

test("a top-up with the sponsor below 5 mUSDC says sponsor empty", async () => {
  const f = chain({ sponsorTok: MUSDC_DROP - 1 });
  const r = await topup(mk(f), fresh());
  assert.equal(r.status, 503);
  assert.equal(err(r), "sponsor empty");
  assert.equal(f.st.sent.length, 0);
  const edge = chain({ sponsorTok: MUSDC_DROP });
  assert.equal((await topup(mk(edge), fresh())).status, 200);
});

test("top-ups share the per-IP limit and the hourly cap", async () => {
  const f = chain({ sponsorBal: 5 * SOL });
  const h = mk(f, { max: 3 });
  for (let i = 0; i < 3; i++) assert.equal((await topup(h, fresh(), "7.7.7.7")).status, 200);
  assert.equal((await topup(h, fresh(), "7.7.7.7")).status, 429);
  assert.equal((await topup(h, fresh(), "6.6.6.6")).status, 200);
  const capped = chain({ sponsorSigs: recentSigs(20, 60) });
  assert.equal((await topup(mk(capped), fresh())).status, 429);
});

test("a top-up needs a real pubkey and a boolean flag", async () => {
  const f = chain();
  assert.equal((await topup(mk(f), "nope")).status, 400);
  const r = await run(mk(f), mkReq({ pubkey: fresh(), musdcOnly: "yes" }));
  assert.equal(r.status, 400);
  assert.equal(f.st.sent.length, 0);
});

test("without the flag the drip still sends SOL and mUSDC", async () => {
  const f = chain();
  const to = fresh();
  assert.equal((await drip(mk(f), to)).status, 200);
  assert.equal(f.st.sent[0].tx.ixs.length, 3);
  assert.equal(f.st.bal[to], DRIP);
});

test("the SOL drip refusing a funded wallet reads nothing about the sponsor's own signatures", async () => {
  const f = chain();
  const to = fresh();
  f.st.bal[to] = 1;
  let own = 0;
  const spy = async (url, init) => {
    const b = JSON.parse(init.body);
    if (b.method === "getSignaturesForAddress" && b.params[0] === SP.address) own++;
    return f(url, init);
  };
  assert.equal((await drip(mk(spy), to)).status, 409);
  assert.equal(own, 0);
});
