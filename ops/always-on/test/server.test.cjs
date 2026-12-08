"use strict";

const { test } = require("node:test");
const assert = require("node:assert");

const { handle, listen } = require("../server.cjs");

const NOW = 1_700_000_000_000;
const INTERVAL = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

const BASE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
};

function ctx(status, nowMs = NOW, intervalMs = INTERVAL) {
  return { status, nowMs, intervalMs };
}

test("GET /health is 200 ok when lastRunAt is within 2 * intervalMs", () => {
  const status = { startedAt: iso(NOW - 7_200_000), lastRunAt: iso(NOW - 60_000) };
  const res = handle({ method: "GET", path: "/health" }, ctx(status));
  assert.equal(res.code, 200);
  assert.deepEqual(res.headers, BASE_HEADERS);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
});

test("GET /health is 200 ok before the first run when startedAt is within 2 * intervalMs", () => {
  const status = { startedAt: iso(NOW - 60_000), lastRunAt: null };
  const res = handle({ method: "GET", path: "/health" }, ctx(status));
  assert.equal(res.code, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
});

test("GET /health is 503 with a reason when the last run is too old", () => {
  const status = { startedAt: iso(NOW - 600_000), lastRunAt: iso(NOW - 300_000) };
  const res = handle({ method: "GET", path: "/health" }, ctx(status, NOW, 60_000));
  assert.equal(res.code, 503);
  assert.deepEqual(res.headers, BASE_HEADERS);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: "no run for 5 min" });
});

test("GET /health is 503 when no run has finished and startedAt is too old", () => {
  const status = { startedAt: iso(NOW - 300_000), lastRunAt: null };
  const res = handle({ method: "GET", path: "/health" }, ctx(status, NOW, 60_000));
  assert.equal(res.code, 503);
  assert.deepEqual(JSON.parse(res.body), { ok: false, reason: "no run for 5 min" });
});

test("GET /status returns the status JSON plus a fresh stale flag", () => {
  const status = { startedAt: iso(NOW - 60_000), lastRunAt: iso(NOW - 60_000), totals: { held: 0 } };
  const res = handle({ method: "GET", path: "/status" }, ctx(status));
  assert.equal(res.code, 200);
  assert.deepEqual(res.headers, BASE_HEADERS);
  assert.deepEqual(JSON.parse(res.body), { ...status, stale: false });
});

test("GET /status keeps a 200 and sets stale true when the record is too old", () => {
  const status = { startedAt: iso(NOW - 600_000), lastRunAt: iso(NOW - 300_000), totals: { held: 0 } };
  const res = handle({ method: "GET", path: "/status" }, ctx(status, NOW, 60_000));
  assert.equal(res.code, 200);
  assert.equal(JSON.parse(res.body).stale, true);
});

test("other paths get 404", () => {
  for (const path of ["/nope", "/", "/status.json", "/health/extra"]) {
    const res = handle({ method: "GET", path }, ctx({ startedAt: iso(NOW), lastRunAt: null }));
    assert.equal(res.code, 404, path);
    assert.deepEqual(res.headers, BASE_HEADERS);
  }
});

test("other methods get 405 with Allow: GET", () => {
  for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
    const res = handle({ method, path: "/health" }, ctx({ startedAt: iso(NOW), lastRunAt: null }));
    assert.equal(res.code, 405, method);
    assert.equal(res.headers.Allow, "GET");
    assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
  }
});

test("listen serves /status, /health and /nope over real HTTP on port 0", async () => {
  const getStatus = () => ({
    startedAt: iso(NOW - 60_000),
    lastRunAt: iso(NOW - 60_000),
    runs: 1,
    totals: { marketsCreated: 1, settledOnTime: 1, held: 0 },
  });
  const server = listen({ port: 0, getStatus, now: () => NOW, intervalMs: INTERVAL });
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const statusRes = await fetch(`${base}/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get("access-control-allow-origin"), "*");
    assert.equal(statusRes.headers.get("cache-control"), "no-store");
    assert.equal(statusRes.headers.get("content-type"), "application/json");
    const statusBody = await statusRes.json();
    assert.equal(statusBody.stale, false);
    assert.equal(statusBody.runs, 1);
    assert.deepEqual(statusBody.totals, { marketsCreated: 1, settledOnTime: 1, held: 0 });

    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    const nopeRes = await fetch(`${base}/nope`);
    assert.equal(nopeRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("GET /record serves record.json as written, with the /status headers", () => {
  const body = JSON.stringify({ schema: "x", totals: { created: 2, settledOnTime: 1, held: 1 }, markets: [] });
  const res = handle({ method: "GET", path: "/record?x=1" }, { ...ctx({ startedAt: iso(NOW) }), readRecord: () => body });
  assert.equal(res.code, 200);
  assert.deepEqual(res.headers, BASE_HEADERS);
  assert.equal(res.body, body);
});

test("GET /record is 404 JSON when no record exists", () => {
  const res = handle({ method: "GET", path: "/record" }, { ...ctx({ startedAt: iso(NOW) }), readRecord: () => null });
  assert.equal(res.code, 404);
  assert.deepEqual(JSON.parse(res.body), { error: "no record yet" });
  assert.deepEqual(res.headers, BASE_HEADERS);
});

test("POST /record is 405", () => {
  const res = handle({ method: "POST", path: "/record" }, { ...ctx({ startedAt: iso(NOW) }), readRecord: () => "{}" });
  assert.equal(res.code, 405);
});

test("listen serves STATE_DIR/record.json over HTTP", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-rec-"));
  const server = listen({ port: 0, getStatus: () => ({ startedAt: iso(NOW) }), intervalMs: INTERVAL, stateDir: dir });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/record`)).status, 404);
    fs.writeFileSync(path.join(dir, "record.json"), '{"totals":{"created":1}}');
    const res = await fetch(`${base}/record`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await res.json(), { totals: { created: 1 } });
  } finally {
    server.close();
  }
});
