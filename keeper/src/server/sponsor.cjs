"use strict";
const { createLimiter } = require("./_lib/limit.cjs");
const { FALLBACK_URL, createDevnetCheck, loadCfg, upstream, post } = require("./_lib/upstream.cjs");
const { send, clientIp, readBody } = require("./_lib/http.cjs");
const { b58decode, b58encode, parsePubkey, loadSecret, ataAddress, dripTx, MUSDC_MINT } = require("./_lib/solana.cjs");

const DRIP = 50_000_000;
const FEE = 5000;
const MUSDC_DROP = 5_000_000;
const MUSDC_DECIMALS = 6;
// Rent-exempt minimum for a 165 byte token account: (128 + 165) * 3480 * 2.
const ATA_RENT = 2_039_280;
const FLOOR = 100_000_000;
const MAX_PER_HOUR = 20;
const HOUR_S = 3600;
const LOOKBACK = 25;
const FUNDED_TTL_MS = 10 * 60 * 1000;
const POLLS = 8;

const ERR = {
  rate: [429, "rate limit"],
  method: [405, "method not allowed"],
  large: [413, "request too large"],
  bad: [400, "bad request"],
  funded: [409, "already funded"],
  cap: [429, "hourly limit reached"],
  network: [503, "wrong network"],
  empty: [503, "sponsor empty"],
  unavailable: [503, "sponsor unavailable"],
  upstream: [502, "rpc unavailable"],
};
const fail = (res, kind) => send(res, ERR[kind][0], JSON.stringify({ error: ERR[kind][1] }), kind === "method" ? { allow: "POST" } : {});

class Refuse extends Error { constructor(kind) { super(kind); this.kind = kind; } }

function createSponsorHandler(opts = {}) {
  const env = opts.env || process.env;
  const cfg = loadCfg(env);
  const up = upstream(cfg);
  const signer = loadSecret(env.SPONSOR_SECRET_KEY || "");
  const fetchFn = opts.fetch || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 8000;
  const pollMs = opts.pollMs ?? 800;
  const now = opts.now || Date.now;
  const allow = createLimiter({ max: opts.max || 5, windowMs: opts.windowMs || 60000, now });
  const pub = { url: FALLBACK_URL, headers: { "content-type": "application/json" } };
  const isDevnet = createDevnetCheck(fetchFn, [up, pub], timeoutMs);
  const inflight = new Set();
  const funded = new Map();
  const sent = new Map();
  let lock = Promise.resolve();
  let nextId = 1;

  // A provider may answer 200 with a JSON-RPC error (some nodes keep no transaction history), so fall back on that too.
  async function once(target, body) {
    const r = await post(fetchFn, target.url, target.headers, body, timeoutMs);
    if (r.status !== 200) return null;
    try {
      const j = JSON.parse(r.text);
      return j && !j.error && j.result !== undefined ? j : null;
    } catch { return null; }
  }
  async function call(method, params) {
    const body = JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params });
    const sending = method === "sendTransaction";
    let j = null;
    for (const t of [up, pub]) {
      if (!t || (sending && !(await isDevnet.verified(t)))) continue;
      if ((j = await once(t, body))) break;
    }
    if (!j) throw new Refuse("upstream");
    return j.result;
  }
  const C = { commitment: "confirmed" };
  const balance = async (addr) => (await call("getBalance", [addr, C])).value;
  const sponsorAta = b58encode(ataAddress(signer ? signer.pub : Buffer.alloc(32), b58decode(MUSDC_MINT)));
  const musdc = async () => BigInt((await call("getTokenAccountBalance", [sponsorAta, C])).value.amount);
  const sigs = (addr, limit) => call("getSignaturesForAddress", [addr, { ...C, limit }]);

  function recentlyFunded(addr) {
    const t = now();
    for (const [k, exp] of funded) if (exp <= t) funded.delete(k);
    return funded.has(addr);
  }

  async function confirm(signature) {
    try {
      for (let i = 0; i < POLLS; i++) {
        const st = (await call("getSignatureStatuses", [[signature]])).value[0];
        if (st && (st.err || st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
        await new Promise((r) => setTimeout(r, pollMs));
      }
    } catch {}
  }

  function exclusive(fn) {
    const run = lock.then(fn, fn);
    lock = run.then(() => {}, () => {});
    return run;
  }

  async function drip(addr, to, musdcOnly) {
    if (recentlyFunded(addr)) throw new Refuse("funded");
    let devnet;
    try { devnet = await isDevnet(); } catch { throw new Refuse("upstream"); }
    if (!devnet) throw new Refuse("network");
    return exclusive(() => locked(addr, to, musdcOnly));
  }

  async function locked(addr, to, musdcOnly) {
    if (recentlyFunded(addr)) throw new Refuse("funded");
    const lamports = musdcOnly ? 0 : DRIP;
    let recentOwn = null;
    if (musdcOnly) {
      // Once per wallet: a sponsor signature on the wallet's token account is a prior send. Holding 5 mUSDC means no need.
      const ata = b58encode(ataAddress(to, b58decode(MUSDC_MINT)));
      const [onAta, mine] = await Promise.all([sigs(ata, LOOKBACK), sigs(signer.address, LOOKBACK)]);
      recentOwn = mine;
      const ours = new Set(mine.map((s) => s.signature));
      if (onAta.some((s) => ours.has(s.signature))) throw new Refuse("funded");
      if (onAta.length > 0 && BigInt((await call("getTokenAccountBalance", [ata, C])).value.amount) >= BigInt(MUSDC_DROP)) throw new Refuse("funded");
    } else {
      const [bal, own] = await Promise.all([balance(addr), sigs(addr, 1)]);
      if (bal > 0 || own.length > 0) throw new Refuse("funded");
    }
    const [sponsorBal, sponsorMusdc, recent] = await Promise.all([balance(signer.address), musdc(), recentOwn || sigs(signer.address, LOOKBACK)]);
    const since = Math.floor(now() / 1000) - HOUR_S;
    for (const [k, atS] of sent) if (atS < since) sent.delete(k);
    const onChain = new Set(recent.map((s) => s.signature));
    const unseen = [...sent.keys()].filter((k) => !onChain.has(k)).length;
    const used = recent.filter((s) => s.blockTime == null || s.blockTime >= since).length + unseen;
    if (used >= MAX_PER_HOUR) throw new Refuse("cap");
    if (sponsorBal - (unseen + 1) * (lamports + FEE + ATA_RENT) < FLOOR) throw new Refuse("empty");
    if (sponsorMusdc < BigInt(unseen + 1) * BigInt(MUSDC_DROP)) throw new Refuse("empty");
    const hash = b58decode((await call("getLatestBlockhash", [C])).value.blockhash);
    if (!hash || hash.length !== 32) throw new Refuse("upstream");
    const tx = dripTx(signer, to, { lamports, units: MUSDC_DROP, decimals: MUSDC_DECIMALS, mint: MUSDC_MINT }, hash).toString("base64");
    const signature = await call("sendTransaction", [tx, { encoding: "base64", preflightCommitment: "confirmed" }]);
    if (typeof signature !== "string") throw new Refuse("upstream");
    funded.set(addr, now() + FUNDED_TTL_MS);
    sent.set(signature, Math.floor(now() / 1000));
    await confirm(signature);
    return signature;
  }

  return async function handler(req, res) {
    try {
      if (!allow(clientIp(req))) return fail(res, "rate");
      if (req.method !== "POST") return fail(res, "method");
      const text = await readBody(req);
      if (text === null) return fail(res, "large");
      let j;
      try { j = JSON.parse(text); } catch { return fail(res, "bad"); }
      const to = j && typeof j === "object" && !Array.isArray(j) ? parsePubkey(j.pubkey) : null;
      if (!to) return fail(res, "bad");
      if (!signer) return fail(res, "unavailable");
      if (j.musdcOnly !== undefined && typeof j.musdcOnly !== "boolean") return fail(res, "bad");
      const addr = b58encode(to);
      if (inflight.has(addr)) return fail(res, "funded");
      inflight.add(addr);
      try {
        const sig = await drip(addr, to, j.musdcOnly === true);
        send(res, 200, JSON.stringify({ signature: sig, musdc: MUSDC_DROP / 10 ** MUSDC_DECIMALS }));
      } finally { inflight.delete(addr); }
    } catch (e) { fail(res, e instanceof Refuse ? e.kind : "upstream"); }
  };
}

module.exports = { createSponsorHandler, DRIP, FEE, FLOOR, MAX_PER_HOUR, ATA_RENT, MUSDC_DROP };
