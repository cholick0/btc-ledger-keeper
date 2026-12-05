# BTC Ledger Keeper

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/cholick0/btc-ledger-keeper/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/cholick0/btc-ledger-keeper/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A preservation-first trading bot for the make.fun bounty "BTC Ledger: Trade 14 Assets, Keep the
Most BTC" (harness `btc-ledger/v1`). It starts with 1 BTC of paper money, trades ETH, SOL and
RAY against BTC on 15-minute candles quoted in BTC, pays 0.3% on every fill, and is scored on
the BTC it finishes with times one minus its worst drawdown. Nothing trades for real.

The bot sits in BTC unless one asset is demonstrably beating BTC: a five-part entry gate
(32-step and 96-step relative momentum, EMA trend structure, and a breakout to 96-step relative
highs) picks the single strongest asset, sizes it at 80-95% of holdings, and exits on a
volatility-scaled trailing stop or a trend break. Fewer, higher-conviction trades: the fee and
the drawdown term punish churn twice. See [STRATEGY.md](STRATEGY.md) for the full note.

## Run

The grader runs `node main.ts` (node 22) and speaks newline-delimited JSON over stdin/stdout:
one candle line in, one decision line out (`hold`, or `buy`/`sell` with a whole percent
20-100), in lockstep until stdin closes. One file, no dependencies, deterministic.
