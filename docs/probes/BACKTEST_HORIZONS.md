# Calibration backtest at 7, 30 and 60 minutes

Same method as `BACKTEST_CALIBRATION.md`. The only change is a horizon parameter (minutes):
`node keeper/scripts/backtest-calibration.cjs run <out.json> <horizonMinutes>`. Raw: `backtest-horizons-results.json`.

## Method (unchanged except the horizon H)

- Data: the cached Coinbase BTC-USD 1-minute closes and Deribit DVOL hourly closes from the 60-minute run (43,321 candles,
  7 Nov 22:12Z to 8 Dec 00:12Z). No new fetch.
- Events: start times are multiples of H since the epoch, one event per slot, so events do not overlap. S0 = close of the
  minute before the start; outcome = close of the last minute of the horizon >= K.
- Strikes: K = S0 x exp(z x sH), z in {-2, -1, -0.5, +0.5, +1, +2}, sH = blended sigma x sqrt(H / year). This is the
  one-hour rule with 60 minutes replaced by H: strikes stay in sigma units, so each strike is as far out (in sigmas) at
  7 minutes as at 60.
- Models, N(d2), Brier, standard error (over events), flat 50% baseline, reliability bins: as in the one-hour run.
  The 15-minute EWMA half-life and the DVOL weights were not changed.

## Results (mean +- standard error over events; lower is better)

| Horizon | Events | 50% | Flat vol | EWMA | Blend (product) |
|---|---|---|---|---|---|
| 7 min | 6,179 | 0.2500 | 0.1327 +- 0.0014 | 0.1245 +- 0.0012 | 0.1272 +- 0.0013 |
| 30 min | 1,441 | 0.2500 | 0.1318 +- 0.0029 | 0.1227 +- 0.0026 | 0.1255 +- 0.0028 |
| 60 min | 720 | 0.2500 | 0.1347 +- 0.0040 | 0.1272 +- 0.0038 | 0.1290 +- 0.0039 |

Blend vs 50%: about 0.123 lower at 7 min (+- 0.0013), 0.125 at 30 min (+- 0.0028), 0.121 at 60 min (+- 0.0039).
EWMA beats the blend by 0.0027 (+- 0.0003) at 7 min, 0.0028 (+- 0.0006) at 30, 0.0018 (+- 0.0009) at 60.

Reliability of the blend (predicted vs observed, six strike levels, each n = events):

| Predicted | 0.023 | 0.158 | 0.308 | 0.691 | 0.841 | 0.977 |
|---|---|---|---|---|---|---|
| 7 min | 0.045 | 0.146 | 0.272 | 0.694 | 0.834 | 0.953 |
| 30 min | 0.038 | 0.143 | 0.244 | 0.693 | 0.828 | 0.949 |
| 60 min | 0.040 | 0.132 | 0.247 | 0.658 | 0.818 | 0.943 |

## 60-minute reproduction

All numbers in `backtest-calibration-results.json` reproduce exactly (events, Brier, log loss, reliability).
One field differs: `lastHour` is 2026-12-07T23:00Z here and 23:12Z in the published file. The 23:12 stamp is the
last candle time, not an event start. It is a label difference only.

## What limits each number

- Standard error comes from the event count: it is about 0.0013 at 7 min, 0.0028 at 30 min, 0.0039 at 60 min.
  Fewer events give a wider band.
- Events inside one window share one market regime. BTC fell 37% in the window, so the zero-drift model leans high:
  observed is below predicted at most strike levels. The standard error treats events as independent. Neighbouring
  events are correlated (volatility clusters), so the true uncertainty is larger than the table shows, most of all for
  the 7-minute count.
- Window edges differ by horizon: 7 and 30 minute events start 7 Nov 23:17Z and 23:30Z (the 60-minute run starts
  8 Nov 00:00Z), and the 7-minute run ends at a start of 8 Dec 00:03Z. This is within about one hour of the stated
  window.
- The DVOL input is a 30-day implied vol sampled hourly. At 7 and 30 minutes it is further from the horizon and up to
  an hour old, which is why the blend trails EWMA. The product's `mark_iv` input was not tested.
- Limits: one 30-day window, BTC only, Coinbase 1-minute closes as the outcome price, six strikes in sigma units
  (not the strikes a user would pick). Devnet markets settle on a 60-second spot average from two sources, so they may
  differ. Nothing was tuned.
