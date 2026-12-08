# join-and-keep (prototype)

Runs the existing Mercatrix keeper loop on a pm-AMM pool the signer joined as a
third-party LP, without editing keeper/src. The wrapper supplies its own chain to
`createRun` in `keeper/src/run.cjs`: `createMarket` adopts the existing market instead
of initializing one, `resolve` is refused (resolveMarket is the creator's call), and
`claimAll` is recorded as planned.

Dry run only. Nothing is ever sent: the run uses the keeper's own dry-run mode, and the
wrapper has no send path at all. A mainnet-labeled RPC host is refused before any read
(exit 2). No key file is needed because nothing is signed.

```
node prototypes/join-and-keep/join-and-keep.cjs --rpc <url> --market <pda> [--minutes N] [--strike N] [--steps N]
```

`--minutes` plans the strike time the keeper models (the joined market's real end time
is read from chain and reported). `--steps` stops after that many keeper decisions.

The decisions printed are what the keeper would do on the joined pool. Differences from
a creator run: no authority, so no resolve; the creator keeps half of every fee; and
`keeper/src/accounting.cjs` books creator fee income that belongs to the creator here.

Tests (stub feed, stub chain, recorded prices; no network):

```
node --test 'prototypes/join-and-keep/test/*.test.cjs'
```
