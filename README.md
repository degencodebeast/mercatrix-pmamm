# Mercatrix on pm-AMM

**Mercatrix: launch tools for pm-AMM markets.** Open at a fair price, hold on bad data, settle by a public rule anyone can recheck. It also flags live devnet pools priced far from fair.

- Live site: https://mercatrix-solana-devnet.vercel.app
- Repository: https://github.com/degencodebeast/mercatrix-pmamm
- Always-on keeper record: https://mercatrix-solana.169.58.102.224.sslip.io/record

Everything runs on Solana devnet with test tokens. No real money moves.

## The problem

On pm-AMM, anyone can open a short BTC price market. The creator picks the opening price and decides the outcome. On devnet that goes wrong in two ways.

- About half the pools open at a coin flip. Of 13,460 markets on the pm-AMM devnet program, 6,550 (49%) opened at exactly 50%.
- Many markets never settle. 1,428 expired markets were never resolved, a median of 80 hours past their end time.

A pool that opens far from the real chance loses money to informed traders. A market that never settles locks everyone's tokens.

Mercatrix is a bookmaker for these markets. It prices a market from two exchanges and saves a hashed forecast. It opens the market at that price and holds when its data looks wrong. It then settles from exchange prices that anyone can check, and the creator signs the settlement.

## What it does

The site has three tabs. A **Take the tour** button walks you through each one.

### Launch your market

This tab opens by default. You launch your own BTC market from the browser.

- The page makes a burner wallet in your browser. A burner wallet is a throwaway key that lives only in that browser tab.
- **Get free devnet test funds** asks Mercatrix for an airdrop of 0.05 devnet SOL for fees and 5 mUSDC for your pool. mUSDC is pm-AMM's devnet test dollar. When pm-AMM's own test faucet is down, Mercatrix sends a one-time 5 mUSDC instead.
- You set a strike and pick a 7, 30 or 60 minute market. The page shows the fair price before you commit.
- **Launch** creates the market on devnet. **Dry run** runs the same steps and sends nothing.
- You can trade your own market from the tab.
- At the end, the tab settles the market from the 1-minute Coinbase and Kraken closes and links each candle. You are the creator, so you sign the result. The page says so.

Each of the three lengths is backtested on BTC. The table shows the Brier score, the mean squared error of the opening price against the real outcome. Lower is better, and a flat 50% price scores 0.25.

| Market length | BTC events | Brier score of the fair price | Brier score of a 50% price |
|---|---|---|---|
| 7 minutes | 6,179 | 0.1245 | 0.25 |
| 30 minutes | 1,441 | 0.1227 | 0.25 |
| 60 minutes | 720 | 0.1272 | 0.25 |

Source: [docs/probes/BACKTEST_HORIZONS.md](docs/probes/BACKTEST_HORIZONS.md) and [docs/probes/backtest-horizons-results.json](docs/probes/backtest-horizons-results.json). The data is one 30-day window of Coinbase 1-minute candles. Nearby events overlap, so the error bars are too narrow.

### Mispriced markets

A server function reads every open pm-AMM strike market on devnet and prices each one with the same fair model. The tab lists pools whose price sits further from fair than the uncertainty band plus the 2% pool fee.

- Each row shows the pool price, the fair price, the gap and a suggested trade size.
- A row marked TESTED is a BTC market with 7 to 60 minutes left. Those are the horizons the backtest covers. Other rows say "Model price, not backtested".
- **Trade** buys the cheap side in one tap with a burner wallet and airdropped test money. The trade cancels if the pool moves more than 1% past the quote.

Mercatrix does not settle these markets. Their own creators must do that.

### Evidence

This tab shows the backtest, a simulation and a three-pool run on devnet. It also has an always-on keeper block. That block reads the live record of a keeper that runs on a server every hour.

## The three-pool devnet run

Three BTC pools ran on one strike for 45 minutes on devnet, with 120 mUSDC each:

- **Mercatrix** opened at fair, with keeping on and the bad-data hold.
- **Naive script** opened at fair and re-priced from one exchange, with no hold.
- **Seeded only** opened at fair and nobody touched it.

A scripted trader traded before the keepers in each step. One scripted fault pushed the Coinbase price 0.5% too high for 5 minutes, from 10:03:20 to 10:08:20 UTC. All three pools settled NO.

| Pool | Creator result after settlement | Trades |
|---|---|---|
| Seeded only | lost 24.3 mUSDC | 10 |
| Mercatrix | lost 22.6 mUSDC | 21 |
| Naive script | lost 18.2 mUSDC | 50 |

In the bad-price window, Mercatrix held 55 times and made 0 trades. The naive script swapped 17 times on the bad price.

The naive pool ended ahead on money in this run. This run tests the hold, not which pool earns more. It does not show that the guard beats the naive script on devnet.

The three creator results sum to 65.1 mUSDC lost. The creator wallet changed by the same amount over 93 transactions.

Run 1 is invalid and excluded. The naive script spent its budget before the fault window, and the run process died on a network error. That left a 22-minute gap. Amendment 1 proposed more budget for the naive script inside the fault window. It was proposed and not applied, so run 2 kept the original 50 mUSDC cap.

Sources:

- [dashboard/data/last-run.json](dashboard/data/last-run.json) holds pool totals, trades and the settlement for run 2.
- [dashboard/data/run1.json](dashboard/data/run1.json) holds run 1.
- [dashboard/tests/fixtures/pmamm/sources/A6_RUN2_PREREGISTRATION.md](dashboard/tests/fixtures/pmamm/sources/A6_RUN2_PREREGISTRATION.md) is the rule set, written before run 2 started.
- The 55 holds come from the run log, which is not in git. The Evidence tab names it.

## How it works

The fair price is N(d2). That is the model's chance that BTC ends above the strike at the end time. Its inputs are the mean of the Coinbase and Kraken spot prices and the recent volatility of 1-minute returns, weighted toward recent minutes. An uncertainty band grows with volatility and with data age.

Before a market is created, Mercatrix saves the forecast record with its SHA-256 hash. The record never changes after that.

Keeping the pool after launch is optional and off by default. When it is on, the keeper re-prices only when these are all true:

- The gap to fair is bigger than the band plus the fee.
- The outside spot price moved since the last re-price.
- One minute or more passed since the last re-price.
- More than 10 minutes are left.

The keeper holds when a price is more than 10 seconds old or when the two exchanges disagree.

Settlement uses a fixed rule. The command-line keeper takes the 60-second Coinbase and Kraken averages before the end time, with 8 or more samples per exchange. Each average must sit inside that exchange's public 1-minute candle, and the candle URL is saved. If the two averages differ by more than 0.2%, the keeper tries again once after a minute and then holds. The browser flow uses the two 1-minute closes with the same 0.2% check. Kalshi's BTC markets use a similar idea with a 60-second index average ([contract terms](https://assets.kalshi.com/contract_terms/BTC.pdf)). Mercatrix uses two exchanges.

Anyone can recheck a browser market with no keys:

```sh
node tools/recheck-settlement.cjs --asset BTC --strike 97425 --end 2026-12-08T14:07:00Z
```

## What else we measured

- In the simulation, with one exchange reading 0.5% high for a minute, Mercatrix lost about 45 ± 11 mUSDC less per run than a one-source script on the same pool. It held while the sources disagreed.
- In the simulation, against a faster trader who knows the true price, keeping lost about 22 ± 15 mUSDC per run more than leaving a fair-seeded pool alone. This is why keeping is off by default.
- In the simulation, a pool seeded at 50% lost 101 mUSDC per run. A pool seeded at fair lost 28.5.
- On devnet, the pool math matches the chain. 5 mUSDC into a 50 mUSDC pool at 23% gave 33.25% in the simulator and 33.27% on devnet.

The simulation numbers come from [SIM_DANGEROUS_CLAIM.md](dashboard/tests/fixtures/pmamm/sources/SIM_DANGEROUS_CLAIM.md).

## Try it in 3 steps

1. Open https://mercatrix-solana-devnet.vercel.app.
2. Click **Get free devnet test funds**.
3. Set a strike, then click **Launch** or **Dry run**.

Leave the tab open until the market ends. The tab then settles the market and links the candles.

## Run it yourself

The keeper needs Node 20 or later and a devnet keypair. This command is the same one the site shows. It is a dry run and sends nothing:

```sh
git clone https://github.com/degencodebeast/mercatrix-pmamm && cd mercatrix-pmamm/keeper && npm ci && node src/cli.cjs create --asset BTC --strike 48000 --minutes 60 --deposit 200 --keypair <your devnet keypair> --dry-run
```

Remove `--dry-run` to launch on devnet.

To run the hourly keeper on your own server, follow [ops/always-on/README.md](ops/always-on/README.md).

To run the tests:

```sh
cd keeper && npm test
```

## Why the pm-AMM, and what we did on it

The pm-AMM prices YES with a normal curve of its reserves, `P = Phi((y - x) / L)`. It models the outcome price as a
Gaussian score, so the loss to arbitrage is the same share of pool value at every price, and the dynamic form
shrinks liquidity as `L0 * sqrt(T - t)` toward expiry (Moallemi and Robinson, "pm-AMM: A Uniform AMM for
Prediction Markets", paradigm.xyz/2024/11/pm-amm; `@pm-amm/sdk` llms.txt).

Why it fits a launch tool better than the alternatives:

- Constant-product and LMSR pools lose a large share of value to arbitrage near prices of 0 and 1 (same paper).
  Short "BTC above K" markets reach those prices near expiry.
- An order book quotes only while someone posts orders. A creator here makes one deposit and leaves.
- A parimutuel pool has no price until close. The scanner needs a live price to compare with a fair model.
  These last two points follow from how those designs work; the pm-AMM sources do not compare them.

What it makes possible for Mercatrix:

- One deposit opens a market at any price from 1% to 99% (predict-pm-amm.dev), so we open at the fair price. In
  our simulation, seeding at fair cut the creator's loss from 101 to 28.5 mUSDC per run.
- The pool always quotes, so the scanner can measure each pool's gap to fair.
- Our simulator matches the chain: 5 mUSDC into a 50 mUSDC pool at 23% gave 33.25% in simulation and 33.27% on
  devnet.
- Any wallet can add liquidity. A second wallet added 5 mUSDC to a market it did not create, withdrew and redeemed
  it on devnet (docs/THIRD_PARTY_LP.md).

One limit: only the market creator resolves, with no oracle or dispute step. That is why Mercatrix publishes its
settlement inputs and candle links. The 2% fee goes to the DAO and the creator only, so other LPs earn no fee.

On-chain activity on the pm-AMM devnet program, counted on 8 Dec 2026 at 18:09 UTC with
`node tools/traction/traction.cjs` (public devnet RPC, read-only):

| Measure | Count |
|---|---|
| pm-AMM markets created by Mercatrix | 29 (keeper 15, browser launches 8, local test keeper 5, always-on server 1) |
| Markets resolved by Mercatrix | 24 |
| Swaps into Mercatrix markets | 198, from 7 wallets |
| Volume and fees on those swaps | 364.2 mUSDC volume, 7.28 mUSDC fees |
| Wallets funded by the site's test-token airdrop | 27 |

These are real devnet transactions, almost all from 8 December. They are not outside traction. The 27 airdrop
wallets are mostly our own tests and checks, a wallet is not a person, and no outside wallet has traded a
Mercatrix market yet. Volume counts only swaps with a mUSDC leg.

## Built during this hackathon

All of the pm-AMM work below is new for this hackathon:

- The keeper in `keeper/`. It creates a pm-AMM market, seeds it at fair, keeps it if asked, and settles it.
- The fair price model and the backtest at 7, 30 and 60 minutes.
- The guards. They hold on stale or disagreeing prices, cap trade size and loss, and stop re-pricing in the last 10 minutes.
- Settlement from saved exchange prices, with links to each candle, and `tools/recheck-settlement.cjs`.
- The browser flow to launch, trade and settle a market from one tab.
- The mispriced-market scanner (`dashboard/api/scan.js`).
- The three-pool evidence run on devnet.
- The always-on keeper (`ops/always-on`). It creates one BTC market each hour and settles it on time.
- The test-token airdrop (`dashboard/api/sponsor.js`).
- The third-party liquidity probe (`tools/lp-probe`).
- The guided tour.

Third-party liquidity works on devnet. A second wallet added 5 mUSDC to a market it did not create. It withdrew the position as YES and NO tokens and redeemed them back to mUSDC. See [docs/THIRD_PARTY_LP.md](docs/THIRD_PARTY_LP.md).

The Python agent in `src/`, `policy/` and `tests/`, and the Hedera board pages in `dashboard/`, are an earlier Mercatrix for the Prism venue on Hedera. The pm-AMM product does not use them. Their README is [PRISM_README.md](PRISM_README.md).

## Why Solana

The pm-AMM program lives on Solana devnet, so the markets are there. Solana confirms a transaction in about 1 second, and a fee costs less than a cent. That lets one browser tab launch, trade and settle a market while you watch. One full market cycle on devnet used 0.0293 SOL, mostly account rent.

## Open-source components

- pm-AMM program and `@pm-amm/sdk`, by the pm-AMM team. Mercatrix calls them and does not change them.
- `@solana/web3.js` and `@solana/spl-token`, the Solana JavaScript libraries.
- `@anchor-lang/core`, the Anchor client library.
- `esbuild`, to bundle the keeper for the browser.
- `playwright`, to drive the site in tests.

Exchange prices come from the public Coinbase and Kraken APIs.

## Limits

- Devnet only. There is no mainnet and no real money.
- Mercatrix settles only the markets it created. Markets on the scanner resolve only when their own creators act.
- The backtest covers BTC at 7, 30 and 60 minutes. SOL and ETH use the same model with no test behind it.
- No creator or trader was interviewed. The demand signal is an inference from public devnet data.
- Keeping is off by default. The simulation shows it loses to fast informed traders.
- The naive script ended ahead of Mercatrix on money in run 2.
- The trader and the fault in the evidence run are our scripts. They show what the guards do, not real loss sizes.
- Settlement is signed by the creator. It is not an oracle. The saved prices and candle links let anyone recheck it.
- A pm-AMM pool cannot be paused. The SDK has no pause instruction. Mercatrix can only stop its own trades.
