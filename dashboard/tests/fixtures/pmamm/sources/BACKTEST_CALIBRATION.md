# Calibration backtest of the launch price (builder decision 7; builder "yes, fetch candles", 8 Dec)

## Set-up (written before the data fetch and the run)

- Question: is the launch price F = N(d2) for "BTC above K one hour from now" calibrated, and better than a 50%
  price and a flat-volatility price?
- Data: Coinbase BTC-USD 1-minute candles for the 30 days before the run (public API, read-only). Deribit DVOL
  (BTC 30-day implied vol index, hourly closes; public API, read-only) as the implied-vol input, because past
  option `mark_iv` is not freely available. This is a stand-in for the product's `mark_iv` blend.
- Events: every start hour with complete data (one event per hour; hours are the unit for standard errors).
  Spot S0 = close of the minute before the hour starts; outcome = close of the last minute of the hour >= K.
- Strikes per event: K = S0 x exp(z x s1h), z in {-2, -1, -0.5, +0.5, +1, +2}, where s1h is the blended model's
  one-hour sigma. The same strikes are used for every model.
- Models (all zero drift, N(d2)):
  1. 50%: always 0.5.
  2. Flat vol: sigma = 50% a year.
  3. EWMA: the keeper's EWMA on 1-minute log returns (prior 50%, 15-minute half-life, warmed from the start of data).
  4. Blend (the product): EWMA and DVOL/100 weighted by inverse variance (EWMA variance (0.2 x sigma)^2, DVOL
     variance (0.1 x sigma)^2), as in `sim-final.cjs`.
- Metrics: Brier score and log loss (probabilities clipped to [0.001, 0.999]); per hour, the mean over its six
  strikes; then mean and standard error over hours. Paired differences vs the blend. Reliability table: ten bins of
  predicted probability, mean predicted vs observed frequency, count.
- Run once. No tuning of half-life, weights or strikes after seeing results. Any bug fix is reported with both results.

## Results (run once, 8 Dec 00:13Z)

Data: 43,321 Coinbase 1-minute closes (8 Nov 00:00Z to 7 Dec 23:12Z; full coverage), 722 DVOL hours. 720 hourly
events, 0 skipped. BTC fell 37.2% over the window (75,634 to 47,481). Script:
`mercatrix-pmamm/keeper/scripts/backtest-calibration.cjs`. Raw: `backtest-calibration-results.json`.

Per-event mean over six strikes; mean ± standard error over 720 hours (lower is better):

| Model | Brier | Log loss | Brier minus blend | Log loss minus blend |
|---|---|---|---|---|
| 50% price | 0.2500 | 0.6931 | +0.1210 ± 0.0039 | +0.2776 ± 0.0115 |
| Flat vol 50% | 0.1347 ± 0.0040 | 0.4528 ± 0.0140 | +0.0057 ± 0.0007 | +0.0372 ± 0.0056 |
| EWMA only | 0.1272 ± 0.0038 | 0.4099 ± 0.0116 | -0.0018 ± 0.0009 | -0.0056 ± 0.0048 |
| Blend (EWMA + DVOL) | 0.1290 ± 0.0039 | 0.4155 ± 0.0115 | | |

Reliability of the blend (bins hold one strike level each, because strikes are set in sigma units; n = 720 each):

| Predicted (mean) | 0.023 | 0.158 | 0.308 | 0.690 | 0.841 | 0.977 |
|---|---|---|---|---|---|---|
| Observed | 0.040 | 0.132 | 0.247 | 0.658 | 0.818 | 0.943 |

### Reading (labels per this repo)

1. **The model launch price is far better than a 50% launch: FACT for this window.** Brier 0.129 vs 0.250, log loss
   0.42 vs 0.69, about 30 standard errors apart. This is the main claim of the bookmaker framing, and it holds.
2. **Volatility from data beats a flat 50%: FACT.** Both EWMA and the blend beat flat vol, by 6 to 8 standard errors.
3. **The DVOL blend does not beat EWMA alone here.** EWMA is slightly better (Brier -0.0018 ± 0.0009, about 2 SE;
   log loss -0.0056 ± 0.0048, not significant). INFERENCE: DVOL is a 30-day implied vol and the market is one hour,
   so it is the wrong horizon. The product's decision 2 uses Deribit `mark_iv` at the nearest expiry (often one day),
   which is closer; this backtest could not test that. Not re-tuned.
4. **Bias: observed below predicted at five of six strike levels.** INFERENCE: mostly the 37% fall in the window
   (the model has zero drift), plus fatter tails than N(d2) at the extremes (0.023 predicted vs 0.040 observed;
   0.977 vs 0.943). One 30-day window with a strong trend; another window may show the opposite bias.

### What this changes

- The pitch can say, with evidence: "launch prices from the model scored 0.13 Brier on 720 one-hour BTC markets in
  the last 30 days, vs 0.25 for a 50% launch."
- The blend weights are not supported by this data. Options for the builder (not done, to avoid tuning on this
  run): keep decision 2 as is and test `mark_iv` later; or lower the implied-vol weight. Any change needs a new
  held-out window.
