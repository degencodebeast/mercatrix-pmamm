"use strict";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SCAN_KEYS = ["schema", "scannedAt", "feed", "counts", "rows"];
const ROW_FIELDS = [
  "pda", "name", "asset", "strike", "endTs", "poolPrice", "fair", "u", "gap", "side",
  "suggestedUsdc", "priceAfter", "tested", "tradable",
];
const LEAK_PATTERNS = [
  ["api_key=", /api_key=/i],
  ["api-key=", /api-key=/i],
  ["a helius-rpc.com url with a query string", /helius-rpc\.com\/\?/i],
  ["a UUID-shaped key", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
];
const JSON_HEADERS = { "content-type": "application/json" };
const USAGE = [
  "usage: node tools/check-deploy.cjs <baseUrl> [--json] [--rate]",
  "       node tools/check-deploy.cjs --rpc <rpcUrl> [--key-env NAME] [--json]",
].join("\n");

class UsageError extends Error {}

async function one(fetchFn, url, init) {
  try {
    const r = await fetchFn(url, init);
    const text = await r.text();
    const headers = {};
    const h = r && r.headers;
    if (h && typeof h.forEach === "function") h.forEach((v, k) => { headers[String(k).toLowerCase()] = String(v); });
    else if (h && typeof h === "object") for (const [k, v] of Object.entries(h)) headers[String(k).toLowerCase()] = String(v);
    return { status: r.status, text, headers };
  } catch {
    return { status: 0, text: "", headers: {} };
  }
}

const jsonOf = (r) => { try { return JSON.parse(r.text); } catch { return null; } };
const rpcBody = (method, params) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params !== undefined ? { params } : {}) });

async function runChecks(base, opts = {}) {
  const fetchFn = opts.fetch || globalThis.fetch;
  const rate = Boolean(opts.rate);
  const root = String(base || "").replace(/\/+$/, "");
  const checks = [];
  const seen = [];
  const record = (name, status, detail) => checks.push({ name, status, detail });
  const watch = (name, r) => { seen.push({ name, status: r.status, text: r.text, headers: r.headers }); return r; };

  {
    const r = watch("page", await one(fetchFn, `${root}/pmamm`, { method: "GET" }));
    if (r.status !== 200) record("page", "FAIL", `status ${r.status}`);
    else if (!/html/i.test(r.headers["content-type"] || "")) record("page", "FAIL", "content-type is not html");
    else if (!r.text.includes('id="app"') || !r.text.includes("/js/pmamm/main.mjs"))
      record("page", "FAIL", 'missing id="app" or /js/pmamm/main.mjs');
    else record("page", "PASS", '200, html, has id="app" and /js/pmamm/main.mjs');
  }
  {
    const r = watch("scan-shape", await one(fetchFn, `${root}/api/scan`, { method: "GET" }));
    const cache = r.headers["x-scan-cache"] || "absent";
    if (r.status !== 200) record("scan-shape", "FAIL", `status ${r.status}`);
    else {
      const j = jsonOf(r);
      if (!j || typeof j !== "object" || Array.isArray(j)) record("scan-shape", "FAIL", "body is not a json object");
      else {
        const missingKey = SCAN_KEYS.find((k) => !(k in j));
        if (missingKey) record("scan-shape", "FAIL", `missing body key ${missingKey}`);
        else if (!Array.isArray(j.rows)) record("scan-shape", "FAIL", "rows is not an array");
        else {
          let bad = null;
          for (const [i, row] of j.rows.entries()) {
            const f = ROW_FIELDS.find((k) => !(k in row));
            if (f) { bad = `row ${i} missing field ${f}`; break; }
          }
          if (bad) record("scan-shape", "FAIL", bad);
          else if (j.rows.length === 0) record("scan-shape", "WARN", `0 rows, x-scan-cache ${cache}`);
          else record("scan-shape", "PASS", `${j.rows.length} rows, x-scan-cache ${cache}`);
        }
      }
    }
  }
  {
    const r = watch("scan-method", await one(fetchFn, `${root}/api/scan`, { method: "POST", headers: JSON_HEADERS, body: "{}" }));
    if (r.status === 405 && /get/i.test(r.headers.allow || "")) record("scan-method", "PASS", "405, allow GET");
    else record("scan-method", "FAIL", `POST returned status ${r.status}`);
  }
  {
    const r = watch("rpc-devnet", await one(fetchFn, `${root}/api/rpc`, { method: "POST", headers: JSON_HEADERS, body: rpcBody("getGenesisHash") }));
    const j = r.status === 200 ? jsonOf(r) : null;
    if (j && j.result === DEVNET_GENESIS) record("rpc-devnet", "PASS", "devnet genesis hash");
    else record("rpc-devnet", "FAIL", "getGenesisHash did not return the devnet hash");
  }
  {
    const r = watch("rpc-allowed", await one(fetchFn, `${root}/api/rpc`, { method: "POST", headers: JSON_HEADERS, body: rpcBody("getSlot", []) }));
    const j = r.status === 200 ? jsonOf(r) : null;
    if (j && typeof j.result === "number") record("rpc-allowed", "PASS", "getSlot returned a number");
    else record("rpc-allowed", "FAIL", "getSlot did not return a number");
  }
  {
    const gpa = watch("rpc-forbidden", await one(fetchFn, `${root}/api/rpc`, { method: "POST", headers: JSON_HEADERS, body: rpcBody("getProgramAccounts", []) }));
    const air = watch("rpc-forbidden", await one(fetchFn, `${root}/api/rpc`, { method: "POST", headers: JSON_HEADERS, body: rpcBody("requestAirdrop", []) }));
    if (gpa.status !== 403) record("rpc-forbidden", "FAIL", `getProgramAccounts returned status ${gpa.status}`);
    else if (air.status !== 403) record("rpc-forbidden", "FAIL", `requestAirdrop returned status ${air.status}`);
    else record("rpc-forbidden", "PASS", "getProgramAccounts and requestAirdrop both 403");
  }
  {
    const body = JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "getSlot" })));
    const r = watch("rpc-batch", await one(fetchFn, `${root}/api/rpc`, { method: "POST", headers: JSON_HEADERS, body }));
    if (r.status === 400 && r.text.includes("batch too large")) record("rpc-batch", "PASS", "11-call batch rejected with 400 batch too large");
    else record("rpc-batch", "FAIL", `an 11-call batch returned status ${r.status}`);
  }
  {
    const r = watch("rpc-method", await one(fetchFn, `${root}/api/rpc`, { method: "GET" }));
    if (r.status === 405) record("rpc-method", "PASS", "GET rejected with 405");
    else record("rpc-method", "FAIL", `GET returned status ${r.status}`);
  }
  {
    const r = watch("sponsor-get", await one(fetchFn, `${root}/api/sponsor`, { method: "GET" }));
    if (r.status === 405) record("sponsor-get", "PASS", "405, drips are POST only");
    else if (r.status === 200 && jsonOf(r) !== null) record("sponsor-get", "PASS", "200, json");
    else record("sponsor-get", "FAIL", `status ${r.status}`);
  }
  {
    let hit = null;
    outer: for (const s of seen) {
      const chunks = [s.text, ...Object.keys(s.headers), ...Object.values(s.headers)];
      for (const [label, re] of LEAK_PATTERNS) {
        if (chunks.some((c) => re.test(String(c)))) { hit = { name: s.name, label }; break outer; }
      }
    }
    if (hit) record("no-key-leak", "FAIL", `the '${hit.name}' response contains ${hit.label}`);
    else record("no-key-leak", "PASS", `no key patterns in ${seen.length} responses`);
  }
  if (!rate) record("rate-limit", "SKIP", "pass --rate");
  else {
    let first = 0;
    for (let i = 1; i <= 130 && !first; i++) {
      const r = await one(fetchFn, `${root}/api/rpc`, { method: "POST", headers: JSON_HEADERS, body: rpcBody("getSlot", []) });
      if (r.status === 429) first = i;
    }
    if (first === 0) record("rate-limit", "FAIL", "no 429 in 130 getSlot calls; the per-IP limit is not working");
    else if (first > 125) record("rate-limit", "FAIL", `first 429 at call ${first}, after call 125`);
    else record("rate-limit", "PASS", `first 429 at call ${first}`);
  }

  return { base: String(base), checks, ok: !checks.some((c) => c.status === "FAIL") };
}

function render(result) {
  return result.checks
    .map((c) => (c.status === "SKIP" ? `SKIP ${c.name} (${c.detail})` : `${c.status} ${c.name}: ${c.detail}`))
    .join("\n");
}

const VOTE_ADDR = "Vote111111111111111111111111111111111111111";

async function runRpcChecks(rawUrl, opts = {}) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new UsageError("not a valid url"); }
  if (!/^https?:$/.test(u.protocol)) throw new UsageError("url must be http(s)");
  const labels = u.hostname.toLowerCase().split(/[.-]/);
  if (!labels.some((l) => l.includes("devnet"))) throw new UsageError("refusing to run against a host with no devnet label");

  const fetchFn = opts.fetch || globalThis.fetch;
  let key = null;
  if (opts.key !== undefined && opts.key !== null) key = String(opts.key);
  else if (opts.keyEnv) {
    const v = process.env[opts.keyEnv];
    if (v) key = String(v);
  }
  const headers = { ...JSON_HEADERS };
  if (key) headers["x-api-key"] = key;
  const post = (method, params) => one(fetchFn, String(rawUrl), { method: "POST", headers, body: rpcBody(method, params) });

  const checks = [];
  const record = (name, status, detail) => checks.push({ name, status, detail });

  {
    const r = await post("getGenesisHash");
    const j = r.status === 200 ? jsonOf(r) : null;
    if (j && j.result === DEVNET_GENESIS) record("genesis", "PASS", "devnet genesis hash");
    else record("genesis", "FAIL", "getGenesisHash did not return the devnet hash");
  }
  {
    const r = await post("getSlot", []);
    const j = r.status === 200 ? jsonOf(r) : null;
    if (j && typeof j.result === "number") record("slot", "PASS", "getSlot returned a number");
    else record("slot", "FAIL", "getSlot did not return a number");
  }
  {
    const r = await post("getLatestBlockhash", []);
    const j = r.status === 200 ? jsonOf(r) : null;
    if (j && j.result && typeof j.result.value === "object" && typeof j.result.value.blockhash === "string" && j.result.value.blockhash.length > 0)
      record("blockhash", "PASS", "getLatestBlockhash returned a blockhash");
    else record("blockhash", "FAIL", "getLatestBlockhash did not return a blockhash");
  }
  {
    const r = await post("getSignaturesForAddress", [VOTE_ADDR, { limit: 1 }]);
    const j = r.status === 200 ? jsonOf(r) : null;
    if (j && Array.isArray(j.result)) record("vote-history", "PASS", "vote account history is available");
    else if (j && j.error && j.error.code === -32011)
      record("vote-history", "WARN", "no tx history on this node; /api/rpc falls back");
    else record("vote-history", "FAIL", "getSignaturesForAddress did not work");
  }

  return { base: u.hostname, checks, ok: !checks.some((c) => c.status === "FAIL") };
}

function parseArgs(argv) {
  const args = [...argv];
  const out = { mode: "site", url: null, json: false, rate: false, keyEnv: null };
  if (args[0] === "--rpc") {
    out.mode = "rpc";
    out.url = args.length > 1 ? args[1] : null;
    args.splice(0, 2);
  } else {
    out.url = args.length > 0 ? args[0] : null;
    args.splice(0, 1);
  }
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (t === "--json") out.json = true;
    else if (t === "--rate") out.rate = true;
    else if (t === "--key-env") {
      if (i + 1 >= args.length || !args[i + 1]) return { usage: true };
      out.keyEnv = args[i + 1];
      i += 1;
    } else return { usage: true };
  }
  if (!out.url) return { usage: true };
  if (out.mode === "site" && out.keyEnv) return { usage: true };
  if (out.mode === "rpc" && out.rate) return { usage: true };
  try { new URL(out.url); } catch { return { usage: true }; }
  if (!/^https?:$/.test(new URL(out.url).protocol)) return { usage: true };
  return out;
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.usage) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  if (parsed.mode === "site") {
    const result = await runChecks(parsed.url, { rate: parsed.rate });
    process.stdout.write(`${parsed.json ? JSON.stringify(result) : render(result)}\n`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  try {
    const result = await runRpcChecks(parsed.url, { keyEnv: parsed.keyEnv });
    const text = parsed.json ? JSON.stringify(result) : `host ${result.base}\n${render(result)}`;
    process.stdout.write(`${text}\n`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`${USAGE}\n${e.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`${e}\n`);
      process.exitCode = 1;
    }
  }
}

if (require.main === module) main();

module.exports = { runChecks, runRpcChecks, render, parseArgs, main, USAGE, UsageError, DEVNET_GENESIS };
