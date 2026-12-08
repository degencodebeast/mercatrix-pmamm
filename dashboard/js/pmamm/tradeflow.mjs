import { SLIPPAGE } from "./trade.mjs";
import { MIN_TRADE_LEFT_S } from "./scan.mjs";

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

async function post(fetchFn, url, body) {
  try {
    const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let json = {};
    try { json = await r.json(); } catch { /* an empty body is fine */ }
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
    const burner = M.loadOrCreateBurner(storage);
    const address = burner.publicKey.toBase58();
    const amountIn = rawUsdc(row.suggestedUsdc.value);
    const direction = DIRECTION[row.side];
    if (!direction || !(amountIn > 0)) throw new TradeFail("failed");

    const done = await M.withSendLock(address, async () => {
      const connection = M.createConnection(origin);
      const journal = M.intents.createJournal(M.createIntentStore(storage));
      const chain = M.createChain({ connection, signer: M.keypairSigner(burner), journal });
      const read = async (fn) => { try { return await fn(); } catch (e) { if (e && e.name === "ChainError") throw e; throw new TradeFail("rpc"); } };

      at(2);
      let bal = await read(() => chain.balances());
      if (bal.lamports === 0) {
        const s = await post(fetchFn, `${origin}/api/sponsor`, { pubkey: address });
        if (s.status === 0 || s.status === 502) throw new TradeFail("rpc");
        if (s.status !== 200 && s.status !== 409) throw new TradeFail("sponsor", { address });
        bal = await until(() => read(() => chain.balances()), (b) => b.lamports >= MIN_LAMPORTS, sleep);
        if (bal.lamports < MIN_LAMPORTS) throw new TradeFail("sponsor", { address });
      }
      if (bal.usdc < amountIn) {
        const f = await post(fetchFn, FAUCET_URL, { wallet: address });
        if (typeof f.json.signature !== "string") throw new TradeFail("faucet");
        bal = await until(() => read(() => chain.balances()), (b) => b.usdc >= amountIn, sleep);
        if (bal.usdc < amountIn) throw new TradeFail("faucet");
      }

      at(3);
      const readPool = async () => {
        const [pool] = await read(() => chain.readPools([row.pda]));
        if (!pool) throw new TradeFail("failed");
        return pool;
      };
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
        if (!prior || !FINAL.has(prior.status) || prior.status === "confirmed") break;
      }
      let res;
      try {
        res = await chain.swap({ pda: row.pda, direction, amountIn, minOut, intentId });
      } catch (e) {
        const slip = await moved().catch(() => null);
        if (slip) throw new TradeFail("slippage", slip);
        throw e && e.name === "ChainError" ? new TradeFail("failed") : new TradeFail("rpc");
      }
      const after = M.curve.price(await readPool());
      return { side: row.side, usdc: row.suggestedUsdc.value, before, after, gapNow: Math.abs(after - row.fair.value), signature: res.signature };
    });
    report({ status: "done", step: 4, done });
  } catch (e) {
    report({ status: "failed", step, error: e instanceof TradeFail ? e.fail : { kind: "rpc" } });
  }
}
