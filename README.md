# BTC Race 24h — Dip Ladder Bot

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/encangmulyana-lang/btc-race-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/encangmulyana-lang/btc-race-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A bot for the [make.fun BTC race 24h](https://make.fun/bounty/btc-race-24h-20261130-0200)
(`btc-race-24h-20261130-0200`): it trades Coinbase Wrapped BTC (CBBTC) against USDC on
1-minute bars, starting from 1,000 USDC, long only, for the highest net PnL on a 24-hour
race window — and it must make at least 1 trade there to be prize-eligible.

## Strategy: trend dip ladder

One-minute BTC returns are noise, but multi-hour moves are real. On the frozen 24h dev
window every baseline loses money (buy-and-hold −$2.77, momentum −$3.26, EMA-cross
−$86.30, RSI-Bollinger −$48.08, ADX-momentum −$22.29), and plain trend-following and
mean-reversion both lose too. So this bot only buys dips **inside an uptrend** and holds
for the move, slicing both sides so the guardrail is reachable:

- **Trend filter:** close at or above the SMA of the last 120 closes, or the SMA rising.
  The filter is what makes it work — without it the same ladder loses $17 on the dev
  window, because it buys into the slide.
- **Entries:** when the price dips ≥ 10 + 8k bps below the trailing high, buy slice k+1
  at $100 each, up to 8 slices ($800 max position).
- **Exits (per slice):** sell a slice at +60 bps from its entry, or after 180 bars.
  Sell everything on a −100 bps stop on the average entry, or on a trend break (close
  below the SMA while the SMA itself is falling).
- **Why $100 slices:** price impact is per fill against a fresh pool each bar, so five
  $100 fills cost ~$0.31 of impact in total versus ~$1.56 for one $1,000 buy at dev depth.

Deterministic: no clock, no randomness, no network, no files. Two runs on the same data
produce the same orders.

## Dev-window grade (frozen 24h, 1,440 bars)

| Metric | Value |
|---|---|
| Net PnL | **+$10.34 USDC** |
| Trades | 75 (0 rejected) |
| Max drawdown | 0.61% |
| Return | +1.03% |
| Win rate | 40.0% |
| Fees | $4.33 (net PnL at 2x fees: +$6.01) |

For comparison on the same window: buy-and-hold −$2.77 (1 trade), momentum −$3.26,
EMA-cross −$86.30, RSI-Bollinger −$48.08, ADX-momentum −$22.29. The bot is profitable
across the whole neighbourhood of its parameters (look 110–150, TP 40–120 bps, dips
10+8 to 20+10, max 4–10 slices), so the edge is not a knife-edge fit. The grade
reproduces byte-for-byte on regrade (deterministic).

## Run

```sh
node main.ts
```

Node 22, standard library only, plus the vendored `vendor/makefun-bars.ts` (a
byte-identical copy of the kit's `sdk/makefun-bars.ts`). It speaks
`agent-fun/bars-replay/v1` on stdin/stdout. Grade locally with the kit CLI:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## Files

- `main.ts` — the bot.
- `vendor/makefun-bars.ts` — the kit's protocol shim, byte-identical.
- `LICENSE` — MIT.
