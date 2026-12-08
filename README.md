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
5. **Click the proof on-chain:** an always-on market, "BTC above $46,290 at 18:11 UTC?", [created](https://solscan.io/tx/2GE6y5vWsoHtbJdgLpkoXyumx3pQLGxQ6T1LvFkycVJLUgh6Mxv2dszYhXZvGjqxVTxhn6fndLxHTBBJDvVApxMc?cluster=devnet) at the fair price and [resolved YES on time](https://solscan.io/tx/7JBtYJyoz8c4eEBJiS62Cu7Cvst35tFD1K7rYbAvUXFeBCFpuwYFU4sDkqPx6NwbcSihNTGKHbxmUCZhvgu6Qcr?cluster=devnet) by the server, with no browser open.

**Real vs simulated.** Real, on Solana devnet with test tokens: every market, pool, trade, resolution and claim, the browser launches, the scanner's live reads, the airdrop, and the always-on server. Live: Coinbase and Kraken prices. Offline: the 30-day backtest and the 300-run simulation. Scripted: in the three-pool devnet run, the trader and the bad price were driven by our test script so the guard could be tested on purpose. The settlement picture below is rendered from the page's recorded test data.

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


The web app has three tabs and a **Take the tour** walkthrough:

- **Launch your market.** Creates a temporary devnet keypair in your browser and sends a one-time airdrop of 0.05 devnet SOL and 5 test mUSDC (zero setup). You pick a BTC strike and 7, 30, or 60 minutes. Mercatrix calculates the opening probability from Coinbase and Kraken spot prices plus recent 1-minute volatility, launches the pool at that fair price, lets a second test wallet trade it, and settles at close with clickable exchange candle links.
- **Mispriced markets.** A server function scans open pm-AMM strike markets on devnet and flags pools priced further from fair than the uncertainty band plus the 2% fee. **TESTED** marks BTC markets with 7 to 60 minutes left, the horizons the backtest covers. Other rows say "Model price, not backtested". One tap buys the cheap side with test money and cancels if the pool moves more than 1% past the quote. Mercatrix does not settle other creators' markets.
- **Evidence.** Shows the backtest, the 300-run simulation, the three-pool devnet fault test, and the live **Always-on keeper** block reading a server that creates and settles BTC markets on devnet on a fixed schedule by itself.

## How it works

```mermaid
flowchart LR
  P["Coinbase + Kraken prices"] --> F["Fair price<br/>chance BTC ends above target"]
  F --> C{"Fresh, and the two<br/>within 0.2%?"}
  C -- no --> W["Launch waits"]:::stop
  C -- yes --> L["Launch at the fair price<br/>(one devnet transaction)"]
  L --> T["Anyone trades the pool"]
  T --> E{"At the close: 1-minute closes<br/>within 0.2%?"}
  E -- no --> H["Hold, do not resolve"]:::stop
  E -- yes --> R["Creator's wallet signs YES or NO<br/>candle links shown"]
  R --> CL["Claim leftover funds"]
  classDef stop fill:#7a1f1f,color:#fff
```

Mercatrix never guesses. When the data is bad it waits, and when the exchanges disagree at the close it holds.

One market, from launch to settlement:

1. **Get funds.** The page makes a temporary wallet in your browser. Mercatrix airdrops 0.05 devnet SOL for fees and 5 test mUSDC for the deposit.
2. **Set the market.** You pick a BTC target price and a length of 7, 30 or 60 minutes.
3. **Price it.** Mercatrix reads BTC from Coinbase and Kraken, measures how much BTC has been moving, and works out the chance BTC ends above your target, with an uncertainty band.
4. **Check the data.** If the two exchanges differ by more than 0.2%, or a price is older than 10 seconds, Launch waits.
5. **Launch.** One devnet transaction creates the pm-AMM market and funds the pool at that chance, not at 50%.
6. **Trade.** Anyone can trade it. The page can trade from a second wallet, and the chart shows the pool against the fair price.
7. **Settle.** At the close, Mercatrix takes each exchange's 1-minute close. If they agree within 0.2%, your wallet signs YES or NO and the page links both candles. If they disagree, it holds instead of guessing.
8. **Claim.** Your leftover funds come back to your wallet.

The always-on server runs the same loop by itself on a fixed schedule and writes each market to a public record.

## Architecture

```mermaid
flowchart LR
  subgraph EX["Price data, off-chain"]
    CB["Coinbase"]
    KR["Kraken"]
  end
  subgraph BR["Browser, off-chain"]
    APP["Mercatrix page<br/>fair price, guards, settlement check<br/>(runs the keeper code)"]
    W["Temporary wallet<br/>(kept in the browser)"]
  end
  subgraph VC["Vercel functions, off-chain"]
    RPC["/api/rpc<br/>allow-listed proxy to Helius"]
    SP["/api/sponsor<br/>test-token airdrop"]
    SC["/api/scan<br/>prices every open market, 60 s cache"]
  end
  subgraph VPS["Server, off-chain"]
    AO["Always-on keeper<br/>launches and settles on a schedule<br/>/record, /status"]
  end
  subgraph SOL["Solana devnet, on-chain"]
    PM["pm-AMM program<br/>markets, pools, swaps, resolve, claim"]
    TK["mUSDC test token"]
  end
  CB --> APP
  KR --> APP
  CB --> AO
  KR --> AO
  APP --> W
  W -->|"signs transactions"| RPC
  APP --> SP
  SP -->|"0.05 SOL + 5 mUSDC"| W
  RPC --> PM
  SC -->|"reads"| PM
  APP -->|"Mispriced markets"| SC
  AO -->|"own wallet"| PM
  PM --- TK
```

**What is on-chain.** Everything that holds or moves money: the market, its pool, every trade, the resolution and the claims, all in the pm-AMM program, and the mUSDC test token. Mercatrix deploys no program of its own. It uses the pm-AMM program through `@pm-amm/sdk`, so every market it launches is an ordinary pm-AMM market that any wallet or app can trade.

**What is off-chain, and why.** The fair price, the bad-data checks and the settlement check run off-chain. They need live exchange prices, which a Solana program cannot fetch by itself, and keeping them off-chain means the rule can be read and rechecked by anyone (the page links each candle it used). The result still lands on-chain, signed by the creator's wallet.

**The pieces.**

| Piece | Where it runs | What it does |
|---|---|---|
| Mercatrix page | Your browser | Prices the market, runs the guards, launches, trades and settles. It runs the same keeper code as the command line, bundled for the browser. |
| Temporary wallet | Your browser | Signs your transactions. The key never leaves the browser. |
| `/api/rpc` | Vercel | Forwards allowed Solana calls to Helius, so the key stays on the server. Blocks other methods and batches over 10 calls. |
| `/api/sponsor` | Vercel | Airdrops 0.05 devnet SOL and 5 test mUSDC to a new wallet, at most 20 an hour. |
| `/api/scan` | Vercel | Reads every open pm-AMM market, prices it with the same model, and caches the result for 60 seconds. |
| Command line keeper | Your machine | Launches, keeps and settles markets from a terminal; saves the forecast with a SHA-256 hash first. |
| Always-on keeper | A server (Docker) | Runs the command line keeper on a schedule and publishes its record at `/record`. |

### Code map

One keeper core runs in three places: the browser, the command line and the always-on server. `keeper/scripts/build-dashboard.cjs` bundles it into `dashboard/js/keeper.bundle.js` for the page and generates the Vercel functions in `dashboard/api/`.

```
 Coinbase, Kraken (read only)                               Solana devnet
        |                                                   pm-AMM program + mUSDC
        |                                                         ^
 +------v-------------- keeper core (keeper/src) -----------------|---------------+
 | feed -> fair.cjs (fair price, EWMA volatility)                 |               |
 |      -> policy.cjs (price checks: stale > 10 s, sources > 0.2% apart -> hold)  |
 |      -> controls.cjs (breaker: trading state)                  |               |
 |      -> run.cjs (one market's life) -> chain.cjs (pm-AMM SDK calls) ----------+
 |         intents.cjs (journal: signed -> sent -> confirmed, safe after a crash) |
 |      -> settle.cjs (settlement rule)   commit.cjs (SHA-256 forecast)           |
 +-------------------------------------------------------------------------------+
     |                         |                              |
 Browser page              Command line                  Always-on server (Docker)
 dashboard/js/pmamm/       keeper/src/cli.cjs            ops/always-on/supervisor.cjs
 launch, trade, settle     create, keep, settle          -> keeper/scripts/always-on-cycle.cjs
 burner wallet in tab                                    -> ops/always-on/server.cjs
                                                            GET /health, /status, /record

 Vercel functions (keeper/src/server): rpc.cjs  (allow-listed proxy to Helius)
                                       scan.cjs (scanner.cjs: price every open market)
                                       sponsor.cjs (test-token airdrop)
```

### How a launch runs in code

| Step | Code | What it does |
|---|---|---|
| Read prices | `browserFeed` in `dashboard/js/pmamm/launchrun.mjs` | Fetches Coinbase and Kraken spot and 1-minute candles. |
| Fair price | `fairPrice`, `EwmaVol` in `keeper/src/fair.cjs` | Chance BTC ends above the strike, `N(d2)` with zero drift, from the two-exchange mean and an EWMA of 1-minute returns; plus an uncertainty band. |
| Check the data | `checkPrices` in `keeper/src/policy.cjs` | Holds if a price is older than 10 seconds or the sources differ by more than 0.2%. Runs before any trade decision. |
| Breaker | `step`, `canTrade` in `keeper/src/controls.cjs` | Tracks the trading state and stops trading after repeated bad data. |
| Launch | `createRun` in `keeper/src/run.cjs` -> `createChain` in `keeper/src/chain.cjs` | Creates the pm-AMM market and funds the pool at the fair price through `@pm-amm/sdk`. Refuses any non-devnet RPC. |
| Survive a crash | `createJournal` in `keeper/src/intents.cjs` | Records each transaction as signed, sent and confirmed, so a restart finishes or skips it instead of sending it twice. |
| Keep (optional, off by default) | `decide` in `keeper/src/policy.cjs` | Trades the pool toward fair only past the band plus the fee. |
| Settle | `settleCandles` in `launchrun.mjs` (browser); `settle` in `keeper/src/settle.cjs` (keeper) | Resolves only if Coinbase and Kraken agree within 0.2%; otherwise holds. |
| Record | `commitText` in `keeper/src/commit.cjs`; `build` in `keeper/src/state.cjs` | The keeper saves the forecast with a SHA-256 hash before creating the market, and writes the run record the Evidence tab reads. |

### Tests

```sh
cd keeper && npm ci && npm test                     # keeper core, page logic, Vercel functions
cd .. && node --test 'ops/always-on/test/*.test.cjs' 'tools/test/*.test.cjs' 'tools/lp-probe/test/*.test.cjs'
```

On 8 Dec: 517 keeper tests and 122 tool and server tests pass. A browser driver (`.claude/skills/verify/drive.cjs`) runs 327 checks on all three tabs from recorded data, and `keeper/scripts/check-no-secrets.cjs` fails the build if a key or RPC host reaches the page.

### Pricing, guards, and settlement rules

- **Fair price model.** Mercatrix calculates the chance BTC ends above the strike using a normal-curve formula, `N(d2)`. Inputs are the mean of Coinbase and Kraken spot prices and exponentially weighted recent volatility of 1-minute returns. An uncertainty band grows with volatility and data age.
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

## What challenged us

- **Sending a transaction twice after a crash.** A keeper that restarts mid-launch could create a second market or pay twice. `keeper/src/intents.cjs` journals each transaction as signed, sent and confirmed, so a restart finishes or skips it.
- **Two browser tabs, one market.** Opening the page in a second tab could launch a second market from the same wallet. The page now takes a browser lock around launch, trading and settlement, and re-reads its saved state inside the lock.
- **Settling on the right candle.** An early version used the last finished candle before the close, which could be a minute stale. The rule now uses the first 1-minute candle that closes at or after the end time, from both exchanges.
- **The always-on timing.** In a live test with a 5-minute cycle, every market was held: a cycle cannot wait for the close and settle inside its own time limit when the cycle is that short. The math needs about 21 minutes, so the server now refuses to start below 25 minutes and runs hourly.
- **A key-file rule that removed source code.** The Docker ignore rule that keeps key files out of the image also dropped `keypair.cjs`, and the first funded run on the server failed before sending anything. The image build now loads every keeper module, so a missing file fails the build instead of the server.
- **pm-AMM's public faucet went offline** during the hackathon (its host returns "deployment disabled"). The page now falls back to a one-time 5 mUSDC airdrop from our own wallet, with a cap.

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

## AI use

- **Build:** Claude Code wrote the application code and tests to the builder's specification, with independent AI review of each change before merge. OpenCode built the supporting tools (`tools/`, `ops/always-on`). Gemini reviewed the page copy and the demo script.
- **Runtime:** none. Pricing, guards and settlement are plain code with no AI model in the loop.
