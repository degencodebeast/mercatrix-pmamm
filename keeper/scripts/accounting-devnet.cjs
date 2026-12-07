// Lane A step 1: creator value check on a 7-minute devnet market.
// Creator seeds a pool, makes one keeper swap; an outsider (a fresh devnet key funded by the faucet with
// role "player") makes one swap. After resolve and all claims, money must balance:
//   creator change + outsider change + protocol (DAO) fees = 0   (mUSDC)
// Logs every balance after every step to the output file. Prints public data only, never a secret key.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient } = require("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves, estimateSwapOutput } = require("@pm-amm/sdk/math");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
if (/mainnet/i.test(RPC)) throw new Error("devnet only");
const APP = "https://pm-amm-devnet.vercel.app";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const CREATOR_KEY = `${os.homedir()}/.config/solana/pmamm-devnet.json`;
const OUT = process.argv[2] || path.join(__dirname, "..", "runs", `accounting-${Date.now()}.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = { rpcHost: new URL(RPC).host, steps: [] };
const save = () => { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(log, null, 1)); };
const step = (name, data) => { const e = { t: new Date().toISOString(), name, ...data }; log.steps.push(e); console.log(JSON.stringify(e).slice(0, 400)); save(); };
const sigOf = (r) => (typeof r === "string" ? r : r?.signature ?? null);

async function tok(conn, mint, owner) {
  try { return Number((await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner, true))).value.uiAmount); } catch { return 0; }
}
async function balances(conn, client, market, owners) {
  const out = {};
  for (const [name, pk] of Object.entries(owners)) {
    out[name] = {
      sol: (await conn.getBalance(pk)) / LAMPORTS_PER_SOL,
      usdc: await tok(conn, USDC_MINT, pk),
      yes: market ? await tok(conn, client.yesMint(market), pk) : 0,
      no: market ? await tok(conn, client.noMint(market), pk) : 0,
    };
  }
  if (market) {
    const m = await client.fetchMarket(market);
    const supply = async (mint) => { try { return Number((await conn.getTokenSupply(mint)).value.uiAmount); } catch { return null; } };
    let vault = null; try { vault = Number((await conn.getTokenAccountBalance(m.vault)).value.uiAmount); } catch {}
    out.market = {
      reserveYes: i80f48ToNumber(m.reserveYes) / 1e6, reserveNo: i80f48ToNumber(m.reserveNo) / 1e6,
      totalLpShares: i80f48ToNumber(m.totalLpShares), resolved: m.resolved, winningSide: m.winningSide,
      vaultUsdc: vault, yesSupply: await supply(client.yesMint(market)), noSupply: await supply(client.noMint(market)),
    };
  }
  return out;
}
function state(m) {
  const now = Math.floor(Date.now() / 1000), endTs = m.endTs.toNumber(), lZero = i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const x = i80f48ToNumber(m.reserveYes) * (lEff / lLast), y = i80f48ToNumber(m.reserveNo) * (lEff / lLast);
  return { x, y, lEff, price: priceFromReserves(x, y, lEff) };
}
async function buy(client, market, side, usdcRaw) {
  const m = await client.fetchMarket(market);
  const s = state(m);
  const { output } = estimateSwapOutput(s.x, s.y, s.lEff, usdcRaw * 0.98, side);
  const r = await client.send.swap(market, side === "yes" ? "usdcToYes" : "usdcToNo", usdcRaw, Math.floor(output * 0.97));
  const sig = sigOf(r);
  if (!sig) throw new Error("swap returned no signature");
  return { sig, priceBefore: s.price, feeUsdc: (usdcRaw / 1e6) * 0.02 };
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(CREATOR_KEY, "utf8"))));
  const outsider = Keypair.generate(); // throwaway devnet key, held in memory only
  log.creator = creator.publicKey.toBase58();
  log.outsider = outsider.publicKey.toBase58();
  const owners = { creator: creator.publicKey, outsider: outsider.publicKey };

  // Faucet for the outsider with role "player" (tests whether a burner gets SOL).
  const res = await fetch(`${APP}/api/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: outsider.publicKey.toBase58(), role: "player" }) });
  const body = await res.json().catch(() => ({}));
  step("faucet-player", { status: res.status, sol: body.sol ?? null, signature: body.signature ?? null, error: body.error ?? null });
  if (body.signature) await conn.confirmTransaction(body.signature, "confirmed");
  await sleep(1500);
  step("before", { balances: await balances(conn, null, null, owners) });

  const cClient = PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(creator), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);
  const oClient = PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(outsider), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);

  const created = await cClient.send.createMarket({ name: `mercatrix acct ${new Date().toISOString().slice(0, 16)}`, durationSecs: 420, initialPriceBps: 3000, depositUsdc: 50 });
  if (!created.signature && !created.marketPda) throw new Error("createMarket returned nothing");
  const market = new PublicKey(created.marketPda);
  step("create", { marketPda: created.marketPda, marketId: String(created.marketId), signature: created.signature ?? null, balances: await balances(conn, cClient, market, owners) });

  const fees = [];
  const k = await buy(cClient, market, "no", 5_000_000);
  fees.push({ who: "creator", fee: k.feeUsdc });
  step("creator-swap-no-5", { ...k, balances: await balances(conn, cClient, market, owners) });

  const outsiderSol = (await conn.getBalance(outsider.publicKey)) / LAMPORTS_PER_SOL;
  if (outsiderSol >= 0.005) {
    const o = await buy(oClient, market, "yes", 5_000_000);
    fees.push({ who: "outsider", fee: o.feeUsdc });
    step("outsider-swap-yes-5", { ...o, balances: await balances(conn, cClient, market, owners) });
  } else {
    step("outsider-skipped", { reason: `outsider has ${outsiderSol} SOL; faucet role player gave no usable SOL` });
  }
  log.fees = fees;

  const m0 = await cClient.fetchMarket(market);
  const wait = m0.endTs.toNumber() * 1000 - Date.now() + 8000;
  step("waiting", { secs: Math.round(wait / 1000) });
  await sleep(Math.max(wait, 0));

  step("resolve", { signature: sigOf(await cClient.send.resolveMarket(market, "no")), balances: await balances(conn, cClient, market, owners) });
  for (const [name, c] of [["creator", cClient], ["outsider", oClient]]) {
    if (name === "creator") {
      try { step("creator-claimLpResiduals", { signature: sigOf(await c.send.claimLpResiduals(market)), balances: await balances(conn, cClient, market, owners) }); }
      catch (e) { step("creator-claimLpResiduals-error", { error: String(e.message).slice(0, 300) }); }
    }
    try { step(`${name}-claimWinnings`, { signature: sigOf(await c.send.claimWinnings(market)), balances: await balances(conn, cClient, market, owners) }); }
    catch (e) { step(`${name}-claimWinnings-error`, { error: String(e.message).slice(0, 300) }); }
  }
  const b0 = log.steps.find((s) => s.name === "before").balances;
  const b1 = log.steps[log.steps.length - 1].balances || (await balances(conn, cClient, market, owners));
  const d = (who) => +(b1[who].usdc - b0[who].usdc).toFixed(6);
  const dao = +(fees.reduce((a, f) => a + f.fee, 0) / 2).toFixed(6);
  log.result = { creatorDelta: d("creator"), outsiderDelta: d("outsider"), daoFees: dao, sum: +(d("creator") + d("outsider") + dao).toFixed(6), leftoverTokens: b1 };
  step("result", log.result);
}
main().catch((e) => { step("error", { error: String(e.message).slice(0, 500) }); process.exit(1); });
