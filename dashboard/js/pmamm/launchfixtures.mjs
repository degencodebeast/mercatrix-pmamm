import { runKind } from "./launchrun.mjs";

const SIG = (c) => c.repeat(88);
const PDA = "4kqTWoXz1111111111111111111111111111111WoXz";
const ADDR = "5hTrVz4cExampleAddress11111111111111111111";

// A 30-minute market with keeping on and a 3 mUSDC deposit, built from the 7-minute repricing or settled state.
function longRun(kind, nowMs) {
  const s = fixtureSnapshot(kind.replace("-30", ""), nowMs);
  const r = s.run;
  const MIN = 30;
  const end = kind === "settled-30" ? r.endTs : Math.floor(nowMs / 1000) + MIN * 60 - 60;
  const st = end * 1000 - MIN * 60_000;
  const hm = new Date(end * 1000).toISOString().slice(11, 16);
  const form = { ...s.form, minutes: MIN, deposit: 3, keep: true, limits: { maxTrade: 1, maxLoss: 2, minEdge: 0.01 } };
  const smp = (r.samples || []).map((x, i, a) => ({ ...x, t: st + Math.round((i / Math.max(1, a.length - 1)) * (kind === "settled-30" ? MIN * 60_000 : Math.min(nowMs - st, MIN * 60_000))) }));
  const run = { ...r, form, deposit: 3, startMs: st, endTs: end, plannedEndMs: end * 1000, name: `BTC above 97,425 at ${hm}Z`, question: `BTC above $97,425 at ${hm} UTC?`, samples: smp, controls: { ...r.controls, limits: { maxTrade: 1e6, maxLoss: 2e6, minEdge: 0.01 } } };
  run.secondsLeft = Math.max(0, end - Math.floor(nowMs / 1000));
  return { ...s, form, run };
}

export function fixtureSnapshot(kind, nowMs) {
  if (kind.endsWith("-30")) return longRun(kind, nowMs);
  const endTs = Math.floor(nowMs / 1000) + 420;
  const spots = [{ source: "coinbase", price: 97392.1, atMs: nowMs - 2000 }, { source: "kraken", price: 97398.7, atMs: nowMs - 1000 }];
  const fair = { F: 0.42, u: 0.033, sigma: 0.412, spots, atMs: nowMs, ok: true, reason: null };
  const wallet = { status: "ready", address: ADDR, lamports: 50_000_000, usdc: 5_000_000, error: null };
  const form = { strike: 97425, minutes: 7, deposit: 4, keep: false, limits: { maxTrade: 1, maxLoss: 2, minEdge: 0.01 } };
  const preview = { ok: true, ...fair, mid: 97395.4, endMs: endTs * 1000 };
  const base = {
    v: 1, runId: "3f9a01c2", phase: "running", mode: "live", keep: false, form, startMs: nowMs - 60_000, plannedEndMs: endTs * 1000, endTs, strike: 97425, deposit: 4,
    name: "BTC above 97,425 at 14:07Z", seedBps: 4200, question: "BTC above $97,425 at 14:07 UTC?", fair: { ...fair, F: 0.44 }, sigmaAtOpen: 0.4,
    controls: { mode: "live", limits: { maxTrade: 1e6, maxLoss: 2e6, minEdge: 0.01 }, status: "Running", statusReason: "Running.", since: nowMs },
    actions: [], trades: [], pda: PDA, createSignature: SIG("a"), poolPrice: 0.42, holdings: { usdc: 0, yes: 0, no: 0 }, settlement: null, resolveSignature: null, claimSignatures: null,
    creatorResult: null, liveResult: -0.6, error: null, fails: 0,
    samples: [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60].map((k, i) => ({ t: nowMs - 60_000 + k * 1000, f: 0.42 + [0, 0.002, 0.004, 0.003, 0.007, 0.01, 0.006, 0.009, 0.013, 0.011, 0.016, 0.019, 0.02][i], p: 0.42 })),
    lastAction: { at: new Date(nowMs).toISOString(), kind: "Launch", reason: "Launched at the fair price, 42.0%, with 4 mUSDC. Re-pricing is off, so the price moves only with trades. Settles at 14:07 UTC.", signature: SIG("a") },
  };
  const live = (o) => ({ ...base, ...o });
  const closes = { coinbase: { close: 97431.8, low: 97420, high: 97440, url: "https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60", startMs: nowMs }, kraken: { close: 97434.6, low: 97420, high: 97440, url: "https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1", startMs: nowMs } };
  const stateOf = {
    setup: () => ({ wallet: { status: "none", address: null, lamports: null, usdc: null, error: null }, run: null }),
    "setup-notice": () => ({ wallet: { status: "none", address: null, lamports: null, usdc: null, error: null }, notice: "A market is already running in this browser", run: null }),
    wallet: () => ({ wallet, run: null }),
    "sponsor-error": () => ({ wallet: { status: "error", address: ADDR, lamports: 0, usdc: 0, error: "sponsor" }, run: null }),
    launched: () => ({ wallet, run: live({}) }),
    repricing: () => ({ wallet, run: live({ keep: true, form: { ...form, keep: true }, poolPrice: 0.459, trades: [{ at: new Date(nowMs).toISOString(), side: "YES", direction: "usdcToYes", usdcIn: 0.4, priceBefore: 0.42, priceAfter: 0.459, signature: SIG("b") }], lastAction: { at: new Date(nowMs).toISOString(), kind: "Trade", reason: "Re-price: the gap was 4.1 pts, above your 1.0-pt min edge, so it moved the pool from 42.0% to 45.9%.", signature: SIG("b") } }) }),
    hold: () => ({ wallet, run: live({ keep: true, form: { ...form, keep: true }, controls: { ...base.controls, status: "Holding", statusReason: "Holding: Stale price: kraken is 14 s old." }, lastAction: { at: new Date(nowMs).toISOString(), kind: "Hold", reason: "Hold: Kraken price is 14 s old (limit 10 s). No re-pricing until it is fresh.", signature: null } }) }),
    dryrun: () => ({ wallet: { ...wallet, status: "none" }, run: live({ phase: "dry", mode: "dry-run", keep: true, pda: null, createSignature: null, controls: { ...base.controls, mode: "dry-run" }, lastAction: { at: new Date(nowMs).toISOString(), kind: "Dry run: Skip", reason: "6.0 minutes left (no re-price in the last 10 minutes).", signature: null } }) }),
    stopped: () => ({ wallet, run: live({ keep: true, form: { ...form, keep: true }, controls: { ...base.controls, status: "Stopped by creator", statusReason: "Stopped by creator." }, lastAction: { at: new Date(nowMs).toISOString(), kind: "Skip", reason: "Re-pricing stopped by you. The market stays open. Settlement still runs.", signature: null } }) }),
    losslimit: () => ({ wallet, run: live({ keep: true, form: { ...form, keep: true }, controls: { ...base.controls, status: "Loss limit reached", statusReason: "Loss limit reached." }, lastAction: { at: new Date(nowMs).toISOString(), kind: "Skip", reason: "Loss limit reached: the creator is down 2.1 mUSDC, limit 2. Re-pricing stopped automatically.", signature: null } }) }),
    settled: () => { const end = (Math.floor(nowMs / 1000) - 30) * 1000, st = end - 420_000; return { wallet, run: live({ phase: "done", keep: true, poolPrice: 0.51, startMs: st, endTs: end / 1000, samples: Array.from({ length: 15 }, (_, i) => ({ t: st + i * 30_000, f: 0.42 + (i / 14) ** 2 * 0.17, p: 0.42 })), trades: [{ at: new Date(st + 300_000).toISOString(), side: "YES", direction: "usdcToYes", usdcIn: 0.7, priceBefore: 0.459, priceAfter: 0.51, signature: SIG("f") }, { at: new Date(st + 150_000).toISOString(), side: "YES", direction: "usdcToYes", usdcIn: 0.4, priceBefore: 0.42, priceAfter: 0.459, signature: SIG("b") }], fair: { ...fair, F: 0.59 }, settlement: { status: "resolved", outcome: "YES", mean: 97433.2, diff: 0.00003, closes, startMs: end - 60_000, atMs: end + 9000, attempts: 1 }, resolveSignature: SIG("c"), claimSignatures: [SIG("d"), SIG("e")], creatorResult: -0.31 }) }; },
    "settled-held": () => ({ wallet, run: live({ phase: "held", endTs: Math.floor(nowMs / 1000) - 120, settlement: { status: "held", outcome: null, closes: { ...closes, kraken: { ...closes.kraken, close: 97640.1 } }, startMs: nowMs - 180_000, attempts: 2, heldReason: "Held: sources disagree. The 1-minute closes were $97,431.80 on Coinbase and $97,640.10 on Kraken, 0.21% apart. The limit is 0.2%, so the market is not resolved." } }) }),
    settling: () => ({ wallet, run: live({ phase: "settling", endTs: Math.floor(nowMs / 1000) - 10, settlement: { status: "pending", attempts: 0, nextTryMs: nowMs + 5000, closes: null } }) }),
    failed: () => ({ wallet, run: live({ phase: "failed", pda: null, createSignature: null, error: "sol" }) }),
  }[kind]();
  const out = { wallet: stateOf.wallet, form, preview, run: null, nowMs, minutesFloor: 7, maxDeposit: 4, ...stateOf };
  if (out.run) { out.run = { ...out.run, kind: runKind(out.run), secondsLeft: Math.max(0, out.run.endTs - Math.floor(nowMs / 1000)) }; if (out.run.keep) out.form = { ...form, keep: true }; }
  return out;
}

export const FIXTURE_KINDS = ["setup", "setup-notice", "wallet", "sponsor-error", "launched", "repricing", "repricing-30", "settled-30", "hold", "dryrun", "stopped", "losslimit", "settling", "settled", "settled-held", "failed"];
