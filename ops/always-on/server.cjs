"use strict";

// Status server for the always-on keeper. A pure handler plus a thin server,
// so tests need no timing. The Vercel page reads /status from another origin.

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const BASE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
};

// Fresh means: the last finished run (or, before any run, the start of the
// supervisor) is within 2 * intervalMs of now.
function staleness(status, nowMs, intervalMs) {
  const refIso =
    status.lastRunAt === null || status.lastRunAt === undefined ? status.startedAt : status.lastRunAt;
  const refMs = Date.parse(refIso);
  const ageMs = nowMs - refMs;
  const fresh = Number.isFinite(ageMs) && ageMs <= 2 * intervalMs;
  const staleMinutes = Number.isFinite(ageMs) ? Math.max(0, Math.floor(ageMs / 60_000)) : 0;
  return { fresh, staleMinutes };
}

function handle(req, ctx) {
  const method = req.method;
  const path = String(req.path || "").split("?")[0];
  if (method !== "GET") {
    return {
      code: 405,
      headers: { ...BASE_HEADERS, Allow: "GET" },
      body: JSON.stringify({ error: "method not allowed" }),
    };
  }
  const { fresh, staleMinutes } = staleness(ctx.status, ctx.nowMs, ctx.intervalMs);
  if (path === "/health") {
    if (fresh) return { code: 200, headers: BASE_HEADERS, body: JSON.stringify({ ok: true }) };
    return {
      code: 503,
      headers: BASE_HEADERS,
      body: JSON.stringify({ ok: false, reason: `no run for ${staleMinutes} min` }),
    };
  }
  if (path === "/status") {
    return { code: 200, headers: BASE_HEADERS, body: JSON.stringify({ ...ctx.status, stale: !fresh }) };
  }
  if (path === "/record") {
    const raw = ctx.readRecord ? ctx.readRecord() : null;
    if (raw === null || raw === undefined) {
      return { code: 404, headers: BASE_HEADERS, body: JSON.stringify({ error: "no record yet" }) };
    }
    return { code: 200, headers: BASE_HEADERS, body: raw };
  }
  return { code: 404, headers: BASE_HEADERS, body: JSON.stringify({ error: "not found" }) };
}

function listen(options) {
  const opts = options || {};
  const getStatus = opts.getStatus;
  const now = opts.now || Date.now;
  const intervalMs = opts.intervalMs;
  const recordFile = opts.stateDir ? path.join(opts.stateDir, "record.json") : null;
  const readRecord = () => {
    if (!recordFile) return null;
    try {
      return fs.readFileSync(recordFile, "utf8");
    } catch {
      return null;
    }
  };
  const server = http.createServer((req, res) => {
    const out = handle(
      { method: req.method, path: req.url },
      { status: getStatus(), nowMs: now(), intervalMs, readRecord }
    );
    res.writeHead(out.code, out.headers);
    res.end(out.body);
  });
  server.listen(opts.port === undefined ? 8080 : opts.port);
  return server;
}

module.exports = { handle, listen };
