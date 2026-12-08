"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Keypair } = require("@solana/web3.js");
const { openChains } = require("../src/node/host.cjs");

const connection = { rpcEndpoint: "https://api.devnet.solana.com" };
const keyFile = (dir, name) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, JSON.stringify([...Keypair.generate().secretKey]));
  return f;
};

test("traderKeyFile builds chains.trader on its own key and its own journal file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-"));
  const keeper = keyFile(dir, "keeper.json");
  const trader = keyFile(dir, "trader-key.json");
  const run = path.join(dir, "run");
  fs.mkdirSync(run);
  const opened = openChains({ connection, runDir: run, keyFile: keeper, traderKeyFile: trader });
  try {
    assert.ok(opened.chains.trader);
    assert.notEqual(opened.chains.trader.publicKey.toBase58(), opened.chain.publicKey.toBase58());
    assert.ok(fs.existsSync(path.join(run, "journal.jsonl.lock")));
    assert.ok(fs.existsSync(path.join(run, "trader.jsonl.lock")));
  } finally { opened.close(); }
});

test("without traderKeyFile there is no trader chain", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-"));
  const opened = openChains({ connection, runDir: dir, keyFile: keyFile(dir, "k.json") });
  try { assert.equal(opened.chains, undefined); } finally { opened.close(); }
});

test("the wallet audit retries a rate-limited history call and gives up on other errors", async () => {
  const { walletAudit } = require("../src/node/walletdelta.cjs");
  const owner = "11111111111111111111111111111111";
  let calls = 0;
  const connection = { getTransaction: async () => { if (++calls < 3) throw new Error("429 Too Many Requests"); return { meta: { preTokenBalances: [], postTokenBalances: [] } }; } };
  const audit = walletAudit(owner, [connection], { waitMs: 0, pauseMs: 0, sleep: async () => {} });
  assert.deepEqual(await audit.changes(["sigA"]), { sigA: 0 });
  assert.equal(calls, 3);
  const broken = walletAudit(owner, [{ getTransaction: async () => { throw new Error("boom"); } }], { waitMs: 0, pauseMs: 0, sleep: async () => {} });
  await assert.rejects(broken.changes(["sigB"]), /boom/);
});

const quiet = { waitMs: 0, pauseMs: 0, tries: 2, sleep: async () => {} };
const answering = (calls, name) => ({ getTransaction: async () => { calls.push(name); return { meta: { preTokenBalances: [], postTokenBalances: [] } }; } });

test("the wallet audit asks Helius first and public devnet only when Helius fails", async () => {
  const { walletAudit } = require("../src/node/walletdelta.cjs");
  const owner = "11111111111111111111111111111111";
  const calls = [];
  await walletAudit(owner, [answering(calls, "helius"), answering(calls, "public")], quiet).changes(["a"]);
  assert.deepEqual(calls, ["helius"]);
  calls.length = 0;
  const failing = { getTransaction: async () => { calls.push("helius"); throw new Error("429 Too Many Requests"); } };
  assert.deepEqual(await walletAudit(owner, [failing, answering(calls, "public")], quiet).changes(["b"]), { b: 0 });
  assert.deepEqual(calls, ["helius", "helius", "public"]);
});

test("historyFromEnv puts Helius first when HELIUS_API_KEY is set and public devnet last", () => {
  const { historyFromEnv } = require("../src/node/connection.cjs");
  const withKey = historyFromEnv({ HELIUS_API_KEY: "k-test" });
  assert.deepEqual(withKey.ordered.map((c) => new URL(c.rpcEndpoint).host), ["devnet.helius-rpc.com", "api.devnet.solana.com"]);
  assert.equal(withKey.ordered.at(-1), withKey.publicDevnet);
  const without = historyFromEnv({});
  assert.equal(without.helius, null);
  assert.deepEqual(without.ordered.map((c) => new URL(c.rpcEndpoint).host), ["api.devnet.solana.com"]);
});

test("openChains sends history reads to the Helius connection, not the main RPC", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-"));
  const asked = [];
  const stub = (name, host) => ({ rpcEndpoint: `https://${host}/`, getSignaturesForAddress: async () => { asked.push(name); return []; } });
  const history = { helius: stub("helius", "devnet.helius-rpc.com"), publicDevnet: stub("public", "api.devnet.solana.com") };
  const opened = openChains({ connection: stub("main", "devnet.rpc.orbitflare.com"), history, runDir: dir, keyFile: keyFile(dir, "k.json") });
  try {
    assert.deepEqual(await opened.chain.recentSignatures("11111111111111111111111111111111", 0), []);
    assert.deepEqual(asked, ["helius"]);
  } finally { opened.close(); }
});
