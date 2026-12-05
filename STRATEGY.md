# Strategy: BTC Ledger Keeper

## The problem

The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute
candles quoted in BTC (288 steps in the final window). Every filled trade pays 0.3%, every order
is 20-100% of total holdings and fills at the asset's next candle open. The score is
`final BTC x (1 - worst drawdown)`, and an entry needs at least one filled trade to be
prize-eligible. A bot that only holds scores exactly 1.0 BTC but takes no prize; a bot that
churns pays the fee on every round trip and lets the drawdown term multiply its final BTC down.
So the winning shape is: stay in BTC most of the time, and only hold an asset while it is
demonstrably beating BTC.

## The idea

Prices are quoted in BTC, so every signal is relative strength versus BTC, never dollar
direction. An asset rising in dollars while BTC rises faster is a losing trade here, and the
bot treats it as one.

Per asset the bot keeps the BTC-quoted closes, a fast EMA (span 8, about 2 hours) and a slow
EMA (span 32, about 8 hours), momentum over 32 steps (8 hours) and 96 steps (24 hours), and a
volatility gauge: the mean absolute 15-minute return over the last 24 closes.

## Entry: a five-part gate

The bot buys only when all of these hold for an asset at its line:

1. 32-step momentum above +1.2% (it is beating BTC now),
2. 96-step momentum above +0.8% (it has been beating BTC for a day, not just spiking),
3. fast EMA more than 0.2% above slow EMA (the trend structure agrees),
4. close above the slow EMA,
5. close within 0.2% of the highest close of the last 96 steps (a breakout to new relative
   highs, not a bounce inside a range — ranges are where the fee and the drawdown term bite).

If several assets qualify, the bot takes the strongest by combined 32+96-step momentum and
stands aside on the weaker ones. It buys 80% of total holdings, or 95% when 32-step momentum
exceeds 3%. It holds at most one position, and only ever buys from flat, so a buy can never be
rejected for insufficient BTC and the accounting of fills stays exact.

## Exit: leave when the trend stops paying

While holding, the bot sells the whole position (sell 100) when any of these triggers:

- trailing stop: close falls 5x the volatility gauge below the peak close since entry, with
  the distance clamped to 2.5%-7% (quiet markets get a tight stop, wild ones room to breathe),
- hard stop: 3.5% below the entry fill price,
- momentum break: 32-step momentum below -1%,
- trend break: fast EMA more than 0.3% below slow EMA,
- time stop: 130 steps held (about 32 hours) with less than 0.5% gained.

At +7% it sells 25% once, banking part of the move while the rest rides the trailing stop.
After any exit it waits 8 steps before entering again, which keeps whipsaw fees down.

## Endgame and the eligibility bar

From step 284 of 288 the bot sells everything: an order decided on the last step never fills,
and a position held into the final candles can only be marked down before the closing sale.
If the bot somehow never traded by step 255, it takes a 20% trade in the asset with positive
24-step momentum (or any asset by step 270), so the entry always clears the one-filled-trade
bar with the smallest risk the rules allow.

## Bookkeeping

The bot infers fills exactly as the rules state: an order decided on an asset's line filled at
that asset's next candle open only when the next line for the asset closes exactly one step
later; a later line means the order was rejected (no candle) and nothing changed. The entry
price is that next open. All arithmetic is deterministic float64 on ratios of the integer
prices, with no randomness and no clock reads, so the two grading runs answer identically.

## How it was tuned

Parameters were chosen against the practice window (1-4 Dec, 288 steps) with an exact local
replica of the house engine, plus synthetic 72-hour regimes (crash-then-bounce, steady
uptrend, steady downtrend, choppy sideways, V-recovery, late rally, rally-then-fade, and
BTC-dominance bleed). On the practice window the bot scores 1.0245 BTC (final 1.0445 BTC,
worst drawdown 1.92%, 5 trades). That window is a broad alt rally in its last 48 steps, where
hindsight buy-and-hold scores 1.026-1.069; the bot's edge is regime robustness, not fitting
that one path: in the downtrend and BTC-dominance synthetics it preserves capital at ~0.997
where a 100% buy-and-hold loses 10-15%, and it does not sit through the flat 240 steps that
precede the practice rally paying drawdown for nothing. Across 24 synthetic runs it averages 1.03, ranging from ~0.89 in a
clean sinusoidal chop (its known weak regime) to 1.20 in a V-recovery. The house momentum
baseline scores 0.62 on the practice window.
