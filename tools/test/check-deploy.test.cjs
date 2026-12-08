"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { runChecks, runRpcChecks, render, UsageError } = require("../check-deploy.cjs");
const { makeSite, row, PAGE } = require("./fixtures/deploy/site.cjs");
const { makeNode } = require("./fixtures/deploy/rpcNode.cjs");

const BASE = "https://ok.example";
const NAMES = [
  "page", "scan-shape", "scan-method", "rpc-devnet", "rpc-allowed", "rpc-forbidden", "rpc-batch",
  "rpc-method", "sponsor-get", "no-key-leak", "rate-limit",
];

function noSponsorPost(site) {
  assert.ok(
    !site.calls.some((c) => c.method === "POST" && c.path === "/api/sponsor"),
    "the check sent a POST to /api/sponsor"
  );
}

test("healthy site: every check passes and ok is true", async () => {
  const site = makeSite();
  const r = await runChecks(BASE, { fetch: site.fetch, rate: true });
  assert.equal(r.base, BASE);
  assert.deepEqual(r.checks.map((c) => c.name), NAMES);
  assert.equal(r.ok, true);
  for (const c of r.checks) assert.equal(c.status, "PASS", `${c.name}: ${c.detail}`);
  noSponsorPost(site);
});

test("without --rate the rate check is SKIP and ok stays true", async () => {
  const site = makeSite();
  const r = await runChecks(BASE, { fetch: site.fetch });
  const rate = r.checks.find((c) => c.name === "rate-limit");
  assert.equal(rate.status, "SKIP");
  assert.equal(rate.detail, "pass --rate");
  assert.equal(r.ok, true);
  noSponsorPost(site);
});

test("empty rows is a WARN, not a FAIL", async () => {
  const site = makeSite({ scanRows: [] });
  const r = await runChecks(BASE, { fetch: site.fetch });
  const scan = r.checks.find((c) => c.name === "scan-shape");
  assert.equal(scan.status, "WARN");
  assert.ok(scan.detail.includes("0 rows"), scan.detail);
  assert.equal(r.ok, true);
});

const BROKEN = [
  ["page", { pageStatus: 404 }],
  ["page", { pageBody: "<html><body>no app here</body></html>" }],
  ["scan-shape", { scanRows: [row({ fair: undefined })] }],
  ["scan-shape", { scanDropKeys: ["counts"] }],
  ["scan-method", { scanPostStatus: 200 }],
  ["rpc-devnet", { genesis: "Wrong1Wrong1Wrong1Wrong1Wrong1Wrong1Wrong1Wrong" }],
  ["rpc-allowed", { slotResult: "not-a-number" }],
  ["rpc-forbidden", { forbiddenStatus: 200 }],
  ["rpc-forbidden", { airdropStatus: 200 }],
  ["rpc-batch", { batchStatus: 200 }],
  ["rpc-method", { rpcGetStatus: 200 }],
  ["sponsor-get", { sponsorGetStatus: 500 }],
  ["sponsor-get", { sponsorGetStatus: 200, sponsorGetBody: "not json" }],
  ["no-key-leak", { pageBody: PAGE + '<a href="https://up.example/?api_key=letmein">x</a>' }],
  ["no-key-leak", { pageHeaders: { "x-trace": "123e4567-e89b-12d3-a456-426614174000" } }],
  ["no-key-leak", { pageBody: PAGE + "see https://devnet.helius-rpc.com/?x=1" }],
];
BROKEN.forEach(([name, opts], i) => {
  test(`broken ${name} (${i}): only that check fails, the others still run`, async () => {
    const site = makeSite(opts);
    const r = await runChecks(BASE, { fetch: site.fetch });
    assert.equal(r.ok, false);
    const fails = r.checks.filter((c) => c.status === "FAIL");
    assert.deepEqual(fails.map((c) => c.name), [name], JSON.stringify(r.checks));
    assert.equal(r.checks.length, NAMES.length);
    noSponsorPost(site);
  });
});

test("rate: first 429 at call 121 passes", async () => {
  const site = makeSite({ rate429AtPost: 126 });
  const r = await runChecks(BASE, { fetch: site.fetch, rate: true });
  const c = r.checks.find((x) => x.name === "rate-limit");
  assert.equal(c.status, "PASS", c.detail);
  assert.ok(c.detail.includes("121"), c.detail);
  assert.equal(r.ok, true);
});

test("rate: first 429 at call 125 still passes", async () => {
  const site = makeSite({ rate429AtPost: 130 });
  const r = await runChecks(BASE, { fetch: site.fetch, rate: true });
  const c = r.checks.find((x) => x.name === "rate-limit");
  assert.equal(c.status, "PASS", c.detail);
});

test("rate: first 429 after call 125 fails", async () => {
  const site = makeSite({ rate429AtPost: 135 });
  const r = await runChecks(BASE, { fetch: site.fetch, rate: true });
  const c = r.checks.find((x) => x.name === "rate-limit");
  assert.equal(c.status, "FAIL", c.detail);
  assert.ok(c.detail.includes("130"), c.detail);
});

test("rate: no 429 in 130 calls fails", async () => {
  const site = makeSite({ rate429AtPost: null });
  const r = await runChecks(BASE, { fetch: site.fetch, rate: true });
  const c = r.checks.find((x) => x.name === "rate-limit");
  assert.equal(c.status, "FAIL", c.detail);
});

const CLI = path.join(__dirname, "..", "check-deploy.cjs");
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

test("cli with no url exits 2", () => {
  const r = cli([]);
  assert.equal(r.status, 2);
  assert.ok((r.stderr || "").includes("usage"), r.stderr);
});

test("cli with an ftp url exits 2", () => {
  const r = cli(["ftp://x"]);
  assert.equal(r.status, 2);
});

const RPC_URL = "https://devnet.example-provider.test/?api-key=url-query-secret-999";
const RPC_NAMES = ["genesis", "slot", "blockhash", "vote-history"];

test("rpc mode: a devnet node passes every check", async () => {
  const node = makeNode();
  const r = await runRpcChecks(RPC_URL, { fetch: node.fetch });
  assert.equal(r.base, "devnet.example-provider.test");
  assert.deepEqual(r.checks.map((c) => c.name), RPC_NAMES);
  for (const c of r.checks) assert.equal(c.status, "PASS", `${c.name}: ${c.detail}`);
  assert.equal(r.ok, true);
});

test("rpc mode: a wrong genesis hash fails only the genesis check", async () => {
  const node = makeNode({ genesis: "Wrong1Wrong1Wrong1Wrong1Wrong1Wrong1Wrong1Wrong" });
  const r = await runRpcChecks(RPC_URL, { fetch: node.fetch });
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks.filter((c) => c.status === "FAIL").map((c) => c.name), ["genesis"]);
});

test("rpc mode: error -32011 on the vote account is a WARN, ok stays true", async () => {
  const node = makeNode({ vote: { error: { code: -32011, message: "node has no tx history" } } });
  const r = await runRpcChecks(RPC_URL, { fetch: node.fetch });
  const c = r.checks.find((x) => x.name === "vote-history");
  assert.equal(c.status, "WARN");
  assert.ok(c.detail.includes("/api/rpc falls back"), c.detail);
  assert.equal(r.ok, true);
});

test("rpc mode: a mainnet host is refused before any call goes out", async () => {
  const node = makeNode();
  await assert.rejects(
    () => runRpcChecks("https://mainnet.helius-rpc.com/?api-key=x", { fetch: node.fetch }),
    UsageError
  );
  assert.equal(node.calls.length, 0);
});

test("rpc mode: a plain host with no devnet label is refused before any call goes out", async () => {
  const node = makeNode();
  await assert.rejects(() => runRpcChecks("https://rpc.example.com", { fetch: node.fetch }), UsageError);
  assert.equal(node.calls.length, 0);
});

test("rpc mode: devnet.helius-rpc.com is allowed", async () => {
  const node = makeNode();
  const r = await runRpcChecks("https://devnet.helius-rpc.com/?api-key=x", { fetch: node.fetch });
  assert.equal(r.base, "devnet.helius-rpc.com");
  assert.equal(r.ok, true);
});

test("rpc mode: key from the env goes out as x-api-key and never appears in the output", async () => {
  const KEY_ENV = "PKT3_FAKE_RPC_KEY";
  const KEY = "fake-key-zz-778899-do-not-print";
  process.env[KEY_ENV] = KEY;
  try {
    const node = makeNode();
    const r = await runRpcChecks(RPC_URL, { fetch: node.fetch, keyEnv: KEY_ENV });
    const dump = `${JSON.stringify(r)}\n${render(r)}`;
    assert.ok(!dump.includes(KEY), "the key leaked into the output");
    assert.ok(!dump.includes("url-query-secret-999"), "the url query string leaked into the output");
    assert.ok(node.calls.length >= 4);
    for (const c of node.calls) {
      assert.equal(c.method, "POST");
      assert.equal(c.headers["x-api-key"], KEY);
    }
  } finally {
    delete process.env[KEY_ENV];
  }
});

test("cli with a mainnet rpc url exits 2 and never echoes the url", () => {
  const r = cli(["--rpc", "https://mainnet.helius-rpc.com/?api-key=url-query-secret-999"]);
  assert.equal(r.status, 2);
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  assert.ok(!out.includes("url-query-secret-999"), out);
});
