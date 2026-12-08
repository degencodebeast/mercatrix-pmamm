# Mercatrix

**Launch tools for short-term crypto prediction markets on Solana's pm-AMM.** Open at a fair price from Coinbase and Kraken, refuse to act on bad data, and settle by a public rule anyone can check.

[Live app](https://mercatrix-solana-devnet.vercel.app) · [Demo video](https://vimeo.com/1253716443) · [Always-on keeper (live JSON)](https://mercatrix-solana.169.58.102.224.sslip.io/record) · [Run it yourself](#run-it-yourself)

Everything runs on Solana devnet with free test tokens. No real money moves.

![The Launch tab: get free test funds, set a BTC target, see the fair price, launch](docs/img/launch.png)

## For judges (2 minutes)

1. **Watch the demo:** [https://vimeo.com/1253716443](https://vimeo.com/1253716443)
2. **Launch and settle a live market (no wallet install):** Open [mercatrix-solana-devnet.vercel.app](https://mercatrix-solana-devnet.vercel.app), click **Get free devnet test funds** (0.05 devnet SOL and 5 test mUSDC), pick a BTC target and 7, 30, or 60 minutes, then click **Launch** or **Dry run**. Click **Trade this market** to send a swap from a second test wallet, then watch the tab settle at close with public Coinbase and Kraken candle links.
3. **Inspect live devnet pools and evidence:** Open **Mispriced markets** for one-tap test trades on open devnet pools priced far from fair, or open **Evidence** to see the always-on server and the three-pool bad-data test.
4. **Verify from your terminal (no keys):**

```sh
node tools/recheck-settlement.cjs --asset BTC --strike 46290 --end 2026-12-08T18:11:00Z
node tools/traction/traction.cjs
```

## The problem

On pm-AMM, whoever launches a market has to fund the pool, pick the starting odds, and settle the outcome by hand. That creates three common problems:

- **Wrong opening odds.** Of 13,460 markets on the pm-AMM devnet program, 6,550 (49%) opened at exactly 50%, a coin flip. When those odds are wrong, traders buy the cheap side and the creator takes the loss.
- **Bad price data.** A bot that follows one price feed trades on any glitch.
- **Missing or unchecked settlement.** The creator decides the result alone. 1,428 expired devnet markets were never resolved, a median of 80 hours past their end time.

## How Mercatrix solves it

![Devnet run: while one exchange fed a bad price (shaded), Mercatrix held 55 times and made no trades](docs/img/evidence-bad-price.png)

*Devnet evidence run. In the shaded window one exchange fed a bad price; Mercatrix held 55 times and made no trades.*

![Settlement card: Coinbase and Kraken 1-minute closes, a candle link for each, and the 0.2% rule](docs/img/settlement.png)

*Settlement card (rendered from the page's recorded test data): both exchanges' 1-minute closes, a link to each candle, and the 0.2% rule.*

```mermaid
flowchart LR
  CB["Coinbase API"] --> FAIR["Fair Price + 0.2% Guard"]
  KR["Kraken API"] --> FAIR
  FAIR -->|"SHA-256 commit (CLI and server)"| LAUNCH["Web App or Node CLI"]
  LAUNCH -->|"keyless proxy"| RPC["/api/rpc (Helius)"]
  LAUNCH -->|"test SOL + mUSDC"| SP["/api/sponsor"]
  RPC --> PM["Solana Devnet pm-AMM"]
  PM --> SCAN["/api/scan (Mispriced Markets)"]
  AO["Always-On Server"] --> PM
  CB -->|"1-min candle"| SETTLE["Creator-Signed Settlement (<= 0.2% diff)"]
  KR -->|"1-min candle"| SETTLE
  SETTLE --> PM
```

The web app has three tabs and a **Take the tour** walkthrough:

- **Launch your market.** Creates a temporary devnet keypair in your browser and sends a one-time airdrop of 0.05 devnet SOL and 5 test mUSDC (zero setup). You pick a BTC strike and 7, 30, or 60 minutes. Mercatrix calculates the opening probability from Coinbase and Kraken spot prices plus recent 1-minute volatility, launches the pool at that fair price, lets a second test wallet trade it, and settles at close with clickable exchange candle links.
- **Mispriced markets.** A server function scans open pm-AMM strike markets on devnet and flags pools priced further from fair than the uncertainty band plus the 2% fee. **TESTED** marks BTC markets with 7 to 60 minutes left, the horizons the backtest covers. Other rows say "Model price, not backtested". One tap buys the cheap side with test money and cancels if the pool moves more than 1% past the quote. Mercatrix does not settle other creators' markets.
- **Evidence.** Shows the backtest, the 300-run simulation, the three-pool devnet fault test, and the live **Always-on keeper** block reading a server that creates and settles BTC markets on devnet on a fixed schedule by itself.

### Pricing, guards, and settlement rules

- **Fair price model.** Mercatrix calculates the chance BTC ends above the strike using a standard Gaussian probability formula, `N(d2)`, matching the pm-AMM curve shape. Inputs are the mean of Coinbase and Kraken spot prices and exponentially weighted recent volatility of 1-minute returns. An uncertainty band grows with volatility and data age.
- **Hashed forecast commit.** Before creating a market, the keeper (the command line and the always-on server) writes the forecast record with its SHA-256 hash so it cannot be changed later. Markets launched from the browser do not save a hash.
- **Bad-data hold.** Launch waits if price data is older than 10 seconds or if Coinbase and Kraken disagree by more than 0.2%. Re-pricing the pool after launch ("keeping") is optional and off by default because simulation showed fast informed traders beat it. When keeping is on, it trades only when the gap exceeds the band plus fee, outside spot moved, at least 60 seconds passed, and more than 10 minutes remain.
- **Checkable settlement (not an oracle).** The browser flow checks Coinbase and Kraken 1-minute closes at expiry; the CLI keeper checks 60-second spot averages (8+ samples each) verified inside each exchange's public 1-minute candle and saves both candle URLs. If the exchanges disagree by more than 0.2%, Mercatrix retries once after a minute and then holds without resolving. When they agree, the creator's own wallet signs the resolve transaction on Solana devnet. This follows the same public-average principle as Kalshi's BTC markets ([contract terms](https://assets.kalshi.com/contract_terms/BTC.pdf)), using two exchanges.

## What we measured

### Opening-price backtest (BTC, 30-day window)

Brier score measures mean squared error of the opening probability against the real outcome (lower is better; a flat 50% open scores 0.25):

| Market length | BTC events | Fair price Brier score | 50% open Brier score |
|---|---|---|---|
| 7 minutes | 6,179 | 0.1245 | 0.25 |
| 30 minutes | 1,441 | 0.1227 | 0.25 |
| 60 minutes | 720 | 0.1272 | 0.25 |

Source: [docs/probes/BACKTEST_HORIZONS.md](docs/probes/BACKTEST_HORIZONS.md) and [docs/probes/backtest-horizons-results.json](docs/probes/backtest-horizons-results.json). Measured over one 30-day window of Coinbase 1-minute candles (nearby events overlap, so standard errors are narrow).

### Simulation results (200 mUSDC pool, 300 paths)

- **Fair open vs 50% open:** Opening at 50% lost 101 mUSDC per run; opening at fair price cut that loss to 28.5 mUSDC (same simulation table).
- **Bad-data hold under a 0.5% single-source fault:** Mercatrix lost 45 ± 11 mUSDC less per run than a naive one-source script because it held while sources disagreed.
- **Keeping off by default:** Against a faster informed trader, active keeping lost 22 ± 15 mUSDC more per run than seeding at fair and leaving the pool alone.
- **Chain math check:** Swapping 5 mUSDC into a 50 mUSDC pool at 23% moved the price to 33.25% in simulation and 33.27% on Solana devnet.

Source: [SIM_DANGEROUS_CLAIM.md](dashboard/tests/fixtures/pmamm/sources/SIM_DANGEROUS_CLAIM.md).

### Three-pool devnet fault run

Three 120 mUSDC BTC pools ran on one strike for 45 minutes on devnet with a scripted trader acting first and a scripted 0.5% Coinbase fault for 5 minutes (10:03:20 to 10:08:20 UTC). All three pools settled NO.

| Pool | Creator result after settlement | Trades | Bad-price window |
|---|---|---|---|
| Seeded only (no keeper) | lost 24.3 mUSDC | 10 | never re-priced |
| Mercatrix (fair + hold) | lost 22.6 mUSDC | 21 | 55 holds, 0 trades |
| Naive script (one feed, no hold) | lost 18.2 mUSDC | 50 | 17 swaps on bad price |

Honest result: the naive script lost slightly less test money on this single devnet path. One path tests the hold mechanism, not the average creator loss (which the 300-run simulation measures). Every trade matches the chain: the three creator totals sum to -65.1 mUSDC, matching the wallet change to 0 raw units across 93 devnet transactions.

<details>
<summary>Audit notes (Run 1, Amendment 1, and raw sources)</summary>

- Run 1 is invalid and excluded: the naive script hit its 50 mUSDC cap before the fault window and the process stopped on a network error, leaving a 22-minute gap ([dashboard/data/run1.json](dashboard/data/run1.json)).
- Amendment 1 proposed extra fault-window budget for the naive script, was not applied, and run 2 stayed on the pre-registered 50 mUSDC cap.
- Raw files: [dashboard/data/last-run.json](dashboard/data/last-run.json) and [A6_RUN2_PREREGISTRATION.md](dashboard/tests/fixtures/pmamm/sources/A6_RUN2_PREREGISTRATION.md). The 55 hold lines come from the local run log named on the Evidence tab.

</details>

## Why Solana and the pm-AMM

The pm-AMM program runs on Solana. Transactions confirm in about a second for a fraction of a cent (one full market cycle used 0.0293 devnet SOL, mostly account rent), letting one web app launch, trade, and settle a 7-minute market end to end.

pm-AMM prices YES with a Gaussian curve of its reserves (`P = Phi((y - x) / L)`) and scales liquidity with `sqrt(T - t)` toward expiry (Moallemi and Robinson, paradigm.xyz/2024/11/pm-amm). Unlike an order book, pm-AMM always quotes with no active market maker. Unlike constant-product and LMSR pools, it spreads arbitrage loss evenly across prices near 0 and 1, where short-term BTC markets finish. Unlike parimutuel pools, it gives a live price before close so our scanner can compare pools to fair value. One deposit opens a market anywhere from 1% to 99%, letting Mercatrix open at the fair price.

### On-chain activity (Solana devnet, 8 Dec 2026)

Counted read-only from devnet with `node tools/traction/traction.cjs` (as of 18:09 UTC; the always-on server continues launching markets on a fixed schedule):

| Measure | Count |
|---|---|
| pm-AMM markets created by Mercatrix | 29 (keeper 15, browser launches 8, local test keeper 5, always-on server 1+) |
| Markets resolved by Mercatrix | 24 |
| Swaps into Mercatrix markets | 198, across 7 wallets |
| Volume and fees on those swaps | 364.2 mUSDC volume, 7.28 mUSDC fees |
| Wallets funded by the test-token airdrop | 27 |

Honest note: these are real devnet transactions from our own testing and demos, not outside users yet. Third-party liquidity also works on devnet: a second wallet deposited 5 mUSDC into another creator's market, withdrew YES and NO tokens, and redeemed them back to mUSDC ([docs/THIRD_PARTY_LP.md](docs/THIRD_PARTY_LP.md)).

## Built during this hackathon

All Solana pm-AMM work below was built during this hackathon:

- `keeper/`: Node keeper CLI and engine (create at fair price, optional keeping, bad-data hold, candle-checked settlement).
- Fair price model (`N(d2)` + EWMA volatility + uncertainty band) and 7-, 30-, and 60-minute BTC calibration backtests.
- Browser launch, second-burner trade, and settlement flow (`dashboard/js/pmamm/`), plus the guided tour.
- Server-side devnet scanner (`dashboard/api/scan.js`), RPC proxy (`dashboard/api/rpc.js`), and test-token airdrop (`dashboard/api/sponsor.js`).
- Three-pool devnet evidence run, `tools/recheck-settlement.cjs`, `tools/traction/traction.cjs`, and third-party LP probe (`tools/lp-probe`).
- Always-on devnet keeper (`ops/always-on`).

Legacy code note: the Python agent in `src/`, `policy/`, and `tests/`, and the Hedera board pages in `dashboard/`, are an earlier Hedera Prism project ([PRISM_README.md](PRISM_README.md)). The Solana pm-AMM app does not use them.

## Run it yourself

Requires Node 20+ and a Solana devnet keypair. This dry run sends nothing (drop `--dry-run` to launch on devnet):

```sh
git clone https://github.com/degencodebeast/mercatrix-pmamm
cd mercatrix-pmamm/keeper && npm ci
node src/cli.cjs create --asset BTC --strike 48000 --minutes 60 --deposit 200 --keypair <your-devnet-keypair.json> --dry-run
```

Run tests:

```sh
cd keeper && npm test
```

Run the always-on server yourself: [ops/always-on/README.md](ops/always-on/README.md).

## Open-source components and infrastructure

- pm-AMM program and `@pm-amm/sdk` (by the pm-AMM team; called unchanged)
- `@solana/web3.js`, `@solana/spl-token`, `@anchor-lang/core`
- `esbuild` (browser keeper bundle) and `playwright` (browser verification)
- Helius devnet RPC for the live site (OrbitFlare during the build), plus public Coinbase and Kraken price APIs

## Limits

- Devnet and free test money only; no mainnet and no real funds.
- The backtest covers BTC at 7, 30 and 60 minutes. SOL and ETH use the same model with no test behind it.
- A pm-AMM pool cannot be paused; Mercatrix only controls its own launches and trades.
- Settlement is signed by the creator's wallet, not an oracle. Saved prices and candle links make the result checkable.
- Keeping after launch stays off by default because simulation showed fast informed traders beat it.
- In the single devnet evidence run, the naive script lost slightly less test money than Mercatrix; the 300-run simulation measures average loss under a feed fault.
- No outside users or creator interviews yet; on-chain counts are our own testing and demos.
