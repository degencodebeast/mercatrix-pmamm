# lp-probe

A read-heavy CLI probe for a third-party (non-creator) LP on a pm-AMM market: reads the
market and the signer's balances, deposits liquidity, reports the LP position and the
pool price change, optionally withdraws a share of what this run deposited, redeems the
resulting YES/NO pairs, and claims LP residuals. Devnet only: a mainnet-labeled RPC host
is refused (exit 2) before any request, and the genesis hash must be devnet (exit 2)
before anything is sent. The deposit and withdraw paths refuse an ended or resolved
market (exit 2). Without `--deposit` and without `--claim`, exit 2 with the usage line.

Claim-only mode, an LP's normal last step after resolution: `--claim` without `--deposit`
(and without `--withdraw-pct` or `--redeem`). It requires a RESOLVED market; an
unresolved market is refused with exit 2.

```
node tools/lp-probe/lp-probe.cjs --rpc https://api.devnet.solana.com \
  --market <market-pda> --keypair <path-to-devnet-keypair> --claim --send --json
```

Dry run is the default and prints the instructions it would send; sending needs an
explicit `--send`. If the deposit is sent but not confirmed, the probe exits 1 and does
not withdraw, redeem or claim. The keypair is read only from `--keypair`, never printed.
`--deposit` is in whole mock-USDC (mUSDC), converted with the collateral mint's actual
decimals (read from chain). `--withdraw-pct` burns that share of this run's shares only.
`--redeem` runs after a withdraw for min(YES, NO) held as complete pairs.

The exact live deposit command the lead will run on devnet:

```
node tools/lp-probe/lp-probe.cjs --rpc https://api.devnet.solana.com \
  --market <market-pda> --keypair <path-to-devnet-keypair> \
  --deposit 10 --withdraw-pct 50 --redeem --send --json
```

Every signature is printed with a Solscan devnet link; with `--json` one result object
ends the run. Tests (stubbed, no network): `node --test 'tools/lp-probe/test/*.test.cjs'`.
Requires `keeper/node_modules` (required by path per repo rule; no npm installs).
