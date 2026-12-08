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
  const audit = walletAudit(owner, connection, { waitMs: 0, pauseMs: 0, sleep: async () => {} });
  assert.deepEqual(await audit.changes(["sigA"]), { sigA: 0 });
  assert.equal(calls, 3);
  const broken = walletAudit(owner, { getTransaction: async () => { throw new Error("boom"); } }, { waitMs: 0, pauseMs: 0, sleep: async () => {} });
  await assert.rejects(broken.changes(["sigB"]), /boom/);
});
