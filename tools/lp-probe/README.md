# lp-probe

A read-heavy CLI probe for a third-party (non-creator) liquidity provider on a pm-AMM
market. It reads the market and the signer's balances, deposits liquidity, reports the LP
position and the pool price change, optionally withdraws a share of the position and
claims LP residuals, then prints the net balance change per token. Devnet only: a
mainnet-labeled RPC host is refused (exit 2) before any request, and the genesis hash must
be devnet (exit 2) before anything is sent.

Dry run is the default: it prints the instructions it would send and sends nothing.
Sending needs an explicit `--send`. The keypair is read only from `--keypair` and its
bytes are never printed.

`--deposit` is in whole mock-USDC (mUSDC), converted to raw units with the collateral
mint's actual decimals (read from chain, never assumed).

The exact live command the lead will run on devnet:

```
node tools/lp-probe/lp-probe.cjs \
  --rpc https://api.devnet.solana.com \
  --market <market-pda> \
  --keypair <path-to-devnet-keypair> \
  --deposit 10 --withdraw-pct 50 --claim --send --json
```

To preview without sending, drop `--send`. Every signature is printed with a Solscan
devnet link. With `--json` one result object is printed at the end.

Tests (stub connection and stub SDK client, no network):

```
node --test 'tools/lp-probe/test/*.test.cjs'
```

Requires `keeper/node_modules` (per repo rule the SDK packages are required by path from
there; no npm installs).
