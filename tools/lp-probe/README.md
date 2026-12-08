# lp-probe

A read-heavy CLI probe for a third-party (non-creator) liquidity provider on a pm-AMM
market. It reads the market and the signer's balances, deposits liquidity, reports the LP
position and the pool price change, optionally withdraws a share of what this run
deposited, redeems the resulting YES/NO pairs, and claims LP residuals, then prints the
net balance change per token. Devnet only: a mainnet-labeled RPC host is refused
(exit 2) before any request, the genesis hash must be devnet (exit 2) before anything is
sent, and a market that has ended or is resolved is refused (exit 2) before any deposit.

Dry run is the default: it prints the instructions it would send and sends nothing.
Sending needs an explicit `--send`. If the deposit transaction is sent but not confirmed,
the probe exits 1 and does not withdraw, redeem or claim. The keypair is read only from
`--keypair` and its bytes are never printed.

`--deposit` is in whole mock-USDC (mUSDC), converted to raw units with the collateral
mint's actual decimals (read from chain, never assumed). `--withdraw-pct` burns that
share of the shares this run deposited only, never shares held before. `--redeem` runs
after a withdraw and redeems min(YES, NO) held as complete pairs.

The exact live command the lead will run on devnet:

```
node tools/lp-probe/lp-probe.cjs \
  --rpc https://api.devnet.solana.com \
  --market <market-pda> \
  --keypair <path-to-devnet-keypair> \
  --deposit 10 --withdraw-pct 50 --redeem --send --json
```

To preview without sending, drop `--send`. Every signature is printed with a Solscan
devnet link. With `--json` one result object is printed at the end. Tests (stubbed, no
network): `node --test 'tools/lp-probe/test/*.test.cjs'`. Requires `keeper/node_modules`
(required by path per repo rule; no npm installs).
