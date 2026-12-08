"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { runChecks } = require("../check-deploy.cjs");
const { makeSite, row, PAGE } = require("./fixtures/deploy/site.cjs");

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
