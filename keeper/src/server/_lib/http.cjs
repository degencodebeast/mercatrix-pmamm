"use strict";
const MAX_BODY = 64 * 1024;

function send(res, status, body, extra = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(body);
}

// Behind Vercel the platform sets these headers itself and overwrites client values; anywhere else a client can forge them.
function clientIp(req) {
  const h = req.headers || {};
  const one = (v) => (Array.isArray(v) ? v[0] : v || "").trim();
  if (process.env.VERCEL) {
    const vercel = one(h["x-vercel-forwarded-for"]).split(",")[0].trim();
    if (vercel) return vercel;
    const real = one(h["x-real-ip"]);
    if (real) return real;
  }
  if (req.socket && req.socket.remoteAddress) return req.socket.remoteAddress;
  const xff = one(h["x-forwarded-for"]).split(",");
  return xff[xff.length - 1].trim() || "unknown";
}

function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    const t = typeof req.body === "string" ? req.body : Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
    return Promise.resolve(Buffer.byteLength(t) > MAX_BODY ? null : t);
  }
  const declared = Number(req.headers && req.headers["content-length"]);
  if (declared > MAX_BODY) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const onData = (c) => {
      size += c.length;
      if (size > MAX_BODY) { chunks.length = 0; req.removeListener("data", onData); req.pause(); resolve(null); return; }
      chunks.push(c);
    };
    req.on("data", onData);
    req.on("end", () => resolve(size > MAX_BODY ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

module.exports = { send, clientIp, readBody };
