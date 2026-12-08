# README draft: Mercatrix on pm-AMM

**Mercatrix: launch tools for pm-AMM markets.** Open at a fair price, hold on bad data, settle by a public rule anyone can recheck. It also flags live devnet pools priced far from fair.

Draft for the builder. Every number carries its source in brackets. The lead line and the live URL are placeholders. The A6 devnet run is not finished, so its numbers are placeholders too.

<LEAD LINE: builder picks>

Mercatrix is a bookmaker for short BTC price markets on pm-AMM, on devnet. It prices a market from two exchanges, saves a hashed forecast, opens the market at that price, holds on bad data, and settles from prices anyone can check, and the creator signs the settlement. [PRODUCT_FRAME.md "One sentence"]

On pm-AMM, the market's creator decides the outcome. Mercatrix makes that decision checkable: the forecast is saved before the market opens, settlement uses public exchange prices by a fixed rule, and every step is shown, so anyone can recheck the result. [BUILD_PLAN.md A4, B6; PRODUCT_FRAME.md P0 step 8]

## What it does

Three tabs.

Tab 2, Mispriced markets. The tab is labeled "Live mispriced devnet pools (manual creator settlement)". [BUILD_PLAN.md B5 copy rules] A Vercel function reads every open pm-AMM strike market on devnet and prices each one with the fair model. The page lists markets whose pool sits further from fair than the band u plus the 2% fee. [ARCHITECTURE_PLAN.md section 14] It polls a 60 s cache every 15 s. [ARCHITECTURE_PLAN.md section 12; PRODUCT_FRAME.md P0 step 0] Each row shows the pool price, the fair price, the gap and a suggested size capped at 10 mUSDC. [ARCHITECTURE_PLAN.md section 14] One tap trades a row with a devnet burner wallet. A sponsor function sends each new burner 0.05 devnet SOL for fees. [ARCHITECTURE_PLAN.md section 5b]

Tab 1, Launch your market. The page creates a devnet burner key in the browser. You set strike, minutes, deposit and limits, then Start, Dry run or Stop. You are the market's creator. The default market runs about 7 minutes and settles from public 1-minute candle closes. The page says "resolved by you, the creator". [BUILD_PLAN.md B6]

Tab 3, Evidence. Three pools on one BTC path, 200 mUSDC each, about 60 minutes: Mercatrix with keeping on, a naive one-source script, and a pool only seeded at fair. A scripted trader acts before the keeper in each step. One scripted fault makes one spot source read 0.5% high for a minute. [PRODUCT_FRAME.md P0 steps 4, 6, 6a] The tab is titled "Why keeping is off by default, and what the hold stops when it is on." [BUILD_PLAN.md B5 copy rules]

## How to try it

Go to <VERCEL URL>. The page opens on "Launch your market". Everything runs on devnet. [PRODUCT_FRAME.md "Excluded from P0"] Launch your own market there and watch it settle. Or open "Mispriced markets" and tap Trade on a flagged market to trade it with a fresh burner wallet.

## How it works

The fair price F is N(d2), the model's chance that BTC ends above the strike at expiry. Its inputs are the mean of Coinbase and Kraken spot and a realized volatility, an EWMA of 1-minute returns. [PRODUCT_FRAME.md P0 step 2] The uncertainty band u is a volatility band plus a term that grows with data age. [PRODUCT_FRAME.md P0 step 2]
On the Mac keeper, a fresh Deribit implied vol may only widen u, never move F. [PRODUCT_FRAME.md P0 step 2]

Before the market is created, the tool saves the forecast record with its SHA-256 hash. The record never changes. [PRODUCT_FRAME.md P0 step 3]

Keeping the pool after launch is optional and off by default. [PRODUCT_FRAME.md builder decision 3] When on, it re-prices only past a gap bigger than u plus the fee, only after the outside spot moved since the last re-price, at most once a minute, and never in the last 10 minutes. [PRODUCT_FRAME.md P0 step 5]

Settlement uses the mean of the 60-second spot averages from Coinbase and Kraken before endTs, with at least 8 samples per source. Each average must sit inside that exchange's public 1-minute candle, and the candle URL is saved. If the two averages differ by more than 0.2%, the tool retries once after a minute, then holds without resolving. The market creator signs the resolution. [PRODUCT_FRAME.md P0 step 8] This is settlement with a saved price record. The signature and the candle URLs let anyone re-check it.

This follows the same idea as Kalshi's BTC markets, which settle on a simple average of the CF Benchmarks Bitcoin index over the 60 seconds before close and wait when data is missing. Kalshi's index combines many exchanges; Mercatrix uses two. The browser launch flow uses Coinbase and Kraken 1-minute closes instead of 60-second averages. [Kalshi BTC contract terms https://assets.kalshi.com/contract_terms/BTC.pdf]

## What we measured

- BACKTEST: on 720 one-hour BTC events from 30 days of Coinbase 1-minute candles, EWMA launch prices scored 0.1272 Brier. A 50% launch scored 0.2500. A flat 50% volatility scored 0.1347. [BACKTEST_CALIBRATION.md "Results"]
- SIMULATION: with one spot source reading 0.5% high for a minute, Mercatrix lost about 45 ± 11 mUSDC less per run than a one-source script that kept the same pool, because it held on the disagreeing sources. [SIM_DANGEROUS_CLAIM.md "Fair rerun"]
- SIMULATION: against a faster trader who knows the true price, keeping lost about 22 ± 15 mUSDC per run more than seeding at fair and leaving the pool alone. [SIM_DANGEROUS_CLAIM.md "Fair rerun"] That result is why keeping is off by default.
- SIMULATION: keeping is off by default. In the simulation it helped only with mostly uninformed flow far above real devnet flow, and with an optimistic volatility input. With real devnet flow the effect is near zero. These runs do not show that keeping pays on real pm-AMM flow. [SIM_DANGEROUS_CLAIM.md "Results that do not flatter us", "What this changes for the pitch"]
- SIMULATION: a pool seeded at fair lost about 26 ± 3 mUSDC per run. A pool seeded at 50% lost about 101 ± 4.9. [SIM_DANGEROUS_CLAIM.md "Results", "Fair rerun"] Fair seeding is not new. A mainnet SOL ladder already seeds near a model price. [PROBE_1C.md "Mainnet"]
- DEVNET: the pm-AMM devnet program holds 13,460 markets. 6,550 of them, 49%, were seeded at exactly 50%. 1,428 expired without resolution, a median of 80 hours past their end. Open pools sat idle a median of 21 hours. [PROBE_1C.md "Devnet"]
- DEVNET: the pool math matches the chain. 5 mUSDC into a 50 mUSDC pool at 23% gave 33.25% in the simulator and 33.27% on devnet. [SIM_DANGEROUS_CLAIM.md "Set-up"] One full market cycle used 0.0293 SOL. [PROBE_1C.md "Write path"]
- DEVNET, the three-pool evidence run: Mercatrix <A6 RESULT> mUSDC. Naive script <A6 RESULT> mUSDC. Seeded only <A6 RESULT> mUSDC. The run is not finished at this draft; these placeholders take its numbers. [BUILD_PLAN.md A6]

## Limits

Devnet only. No mainnet and no real money. [PRODUCT_FRAME.md "Excluded from P0"]

Mercatrix settles the markets it created. Other markets on the scanner resolve only when their own creators act, and 1,428 devnet markets show what happens when they do not. [PROBE_1C.md "Devnet"]

The backtest covers BTC markets at 7-, 30- and 60-minute horizons.
SOL and ETH rows carry the same model with no test behind them, and the scanner marks only BTC markets with 7 to 60 minutes left as tested. [BACKTEST_CALIBRATION.md "Set-up"; ARCHITECTURE_PLAN.md section 14] <!-- claims-ok -->

No creator or trader was interviewed. The demand signal is an inference from public devnet data. [PRODUCT_FRAME.md "Unproved assumptions" #1]

The trader and the fault in the evidence run are our scripts. They show what the guards do, not real loss sizes. [PRODUCT_FRAME.md "Unproved assumptions" #2]

Settlement is not an oracle. The creator signs it, and the page says so. [PRODUCT_FRAME.md P0 step 8]

## Next

pm-AMM lets any wallet add liquidity to a market. Proven on devnet: a second wallet added 5 mUSDC to a market it did not create, withdrew it as YES and NO tokens, and redeemed them back to mUSDC (deposit https://solscan.io/tx/3MDeH9nZwrSQFNhKnG71N8VyyCmGxHie1KWZ4BAhprtWM65N82rupsrDe2nFFCrNJcB9Tx6t8pUGELnGZVt5FD5e?cluster=devnet). Next: let a third party join a pool and run the Mercatrix keeper on it, once pm-AMM shares fees with all LPs or the risks are clearly priced. [docs/THIRD_PARTY_LP.md]

## Run it locally

Once per checkout:

    cd keeper && npm ci

Drive the page the way a judge does, with no network:

    node .claude/skills/verify/drive.cjs fixture

Drive it against devnet, read-only:

    node .claude/skills/verify/drive.cjs devnet --env keeper/.env

The commands and checks live in the verify skill. [.claude/skills/verify/SKILL.md]

## Credits

RPC: OrbitFlare devnet, free until 10 Dec, then Helius. [ARCHITECTURE_PLAN.md section 4 "RPC decision", section 11 "Key timeline"]
