import { SLIPPAGE, sentUsdc } from "./trade.mjs";
import { MIN_TRADE_LEFT_S } from "./scan.mjs";
import { fundMusdc } from "./topup.mjs";

export const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
const MIN_LAMPORTS = 20_000_000;
const POLLS = 30;
const POLL_MS = 1000;
const BUCKET_MS = 60_000;
const FINAL = new Set(["confirmed", "failed", "expired"]);
const DIRECTION = { YES: "usdcToYes", NO: "usdcToNo" };

class TradeFail extends Error {
  constructor(kind, extra = {}) { super(kind); this.fail = { kind, ...extra }; }
}

const rawUsdc = (mUsdc) => Math.round(mUsdc * 1e6);
const MIN_TRADE_RAW = 1_000_000;
const UNRESOLVED = new Set(["signed", "sent"]);

async function post(fetchFn, url, body) {
  try {
    const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let json = {};
    try { json = await r.json(); } catch {}
    return { status: r.status, json };
  } catch { return { status: 0, json: {} }; }
}

async function until(read, ok, sleep) {
  let last;
  for (let i = 0; i < POLLS; i++) {
    last = await read();
    if (ok(last)) return last;
    await sleep(POLL_MS);
  }
  return last;
}

export async function runTrade({ row, nowMs, report, deps }) {
  const { loadBundle, storage, fetchFn, origin, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = deps;
  let step = 1;
  const at = (n) => { step = n; report({ status: "running", step: n }); };
  try {
    at(1);
    if (Math.floor(nowMs / 1000) > row.endTs - MIN_TRADE_LEFT_S) throw new TradeFail("failed");
    let M;
    try { M = await loadBundle(); } catch { throw new TradeFail("rpc"); }
    const burner = M.loadOrCreateBurner(storage, deps.burnerKey);
    const address = burner.publicKey.toBase58();
    let amountIn = rawUsdc(sentUsdc(row));
    const direction = DIRECTION[row.side];
    if (!direction || !(amountIn > 0)) throw new TradeFail("failed");

    const done = await M.withSendLock(address, async () => {
      const connection = M.createConnection(origin);
      const journal = M.intents.createJournal(M.createIntentStore(storage));
      const chain = M.createChain({ connection, signer: M.keypairSigner(burner), journal });
      const read = async (fn) => { try { return await fn(); } catch (e) { if (e && e.name === "ChainError") throw e; throw new TradeFail("rpc"); } };

      at(2);
      let bal = await read(() => chain.balances());
      const readPool = async () => {
        const [pool] = await read(() => chain.readPools([row.pda]));
        if (!pool) throw new TradeFail("failed");
        return pool;
      };
      const settled = (before, amount, signature) => {
        const after = readPool().then((p) => M.curve.price(p), () => null);
        return after.then((a) => ({ side: row.side, usdc: amount / 1e6, before, after: a, gapNow: a === null ? null : Math.abs(a - row.fair.value), signature }));
      };

      const pending = journal.entries().filter((r) => UNRESOLVED.has(r.status) && r.burner === address && r.pda === row.pda && r.direction === direction);
      for (const prior of pending) {
        at(3);
        const before = await readPool().then((p) => M.curve.price(p), () => null);
        try {
          const res = await chain.swap({ pda: row.pda, direction, amountIn: prior.amountIn, intentId: prior.id });
          return await settled(before, prior.amountIn, res.signature);
        } catch (e) {
          if (!(e && e.name === "ChainError" && (e.status === "failed" || e.status === "expired"))) throw new TradeFail("unknown", { signature: (e && e.signature) || prior.signature });
        }
      }

      let sponsorRaw = 0;
      if (bal.lamports === 0) {
        const s = await post(fetchFn, `${origin}/api/sponsor`, { pubkey: address });
        if (s.status === 0 || s.status === 502) throw new TradeFail("rpc");
        if (s.status !== 200 && s.status !== 409) throw new TradeFail("sponsor", { address });
        sponsorRaw = s.status === 200 && s.json.musdc > 0 ? rawUsdc(s.json.musdc) : 0;
        bal = await until(() => read(() => chain.balances()), (b) => b.lamports >= MIN_LAMPORTS, sleep);
        if (bal.lamports < MIN_LAMPORTS) throw new TradeFail("sponsor", { address });
        if (sponsorRaw) bal = await until(() => read(() => chain.balances()), (b) => b.usdc >= Math.min(amountIn, sponsorRaw), sleep);
      }
      let topup = false;
      let shortKind = "faucet";
      if (bal.usdc < amountIn && !sponsorRaw) {
        const f = await fundMusdc({ fetchFn, origin, address, faucetUrl: FAUCET_URL });
        if (f.via) bal = await until(() => read(() => chain.balances()), (b) => b.usdc >= amountIn, sleep);
        else shortKind = f.reason === "rpc" ? "rpc" : f.reason === "refused" ? "topup" : f.reason === "busy" ? "busy" : "faucet";
        topup = f.via === "sponsor" && bal.usdc >= MIN_TRADE_RAW;
      }
      if (bal.usdc < MIN_TRADE_RAW) throw new TradeFail(shortKind);
      amountIn = Math.min(amountIn, bal.usdc);

      at(3);
      const quote = (pool, nowS) => M.curve.quoteSwap(pool, direction, amountIn, nowS);
      const clickS = Math.floor(nowMs / 1000);
      const pool0 = await readPool();
      const before = M.curve.price(pool0);
      const quoted = quote(pool0, clickS).out;
      if (!(quoted > 0)) throw new TradeFail("failed");
      const minOut = Math.floor(quoted * (1 - SLIPPAGE));
      const moved = async () => {
        const now = await readPool();
        return quote(now, clickS).out < minOut ? { poolNow: M.curve.price(now), quote: before } : null;
      };
      const slipped = await moved();
      if (slipped) throw new TradeFail("slippage", slipped);

      const bucket = Math.floor(nowMs / BUCKET_MS);
      let intentId;
      for (let attempt = 0; attempt < 100; attempt++) {
        intentId = await M.intents.intentId(address, row.pda, bucket * 100 + attempt, row.side, amountIn);
        const prior = journal.get(intentId);
        if (!prior || !FINAL.has(prior.status)) break;
      }
      let res;
      try {
        res = await chain.swap({ pda: row.pda, direction, amountIn, minOut, intentId });
      } catch (e) {
        if (e && e.name === "ChainError" && UNRESOLVED.has(e.status)) throw new TradeFail("unknown", { signature: e.signature });
        const rec = journal.get(intentId);
        if (rec && UNRESOLVED.has(rec.status)) throw new TradeFail("unknown", { signature: rec.signature });
        const slip = await moved().catch(() => null);
        if (slip) throw new TradeFail("slippage", slip);
        throw e && e.name === "ChainError" ? new TradeFail("failed") : new TradeFail("rpc");
      }
      return { ...(await settled(before, amountIn, res.signature)), ...(topup ? { topup: true } : {}) };
    });
    report({ status: "done", step: 4, done });
  } catch (e) {
    report({ status: "failed", step, error: e instanceof TradeFail ? e.fail : { kind: "rpc" } });
  }
}
