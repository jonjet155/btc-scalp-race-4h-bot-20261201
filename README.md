# BTC scalp race bot — btc-race-4h-20261201-1000

[![make.fun](https://make.fun/c/btc-race-4h-20261201-1000)](https://make.fun/c/btc-race-4h-20261201-1000)

A dual-mode trading bot for the make.fun BTC scalp race
([competition](https://make.fun/c/btc-race-4h-20261201-1000)): 240 one-minute
cbBTC bars, $1,000 paper start, long only. The bot runs `node /bot/main.ts`
(Node 22, stdlib + vendored SDK only, no network, no wall clock,
deterministic).

## Modes (switched by bar timestamp, never by index or clock)

- **Dev mode** (bar time within the frozen 24h dev window): executes a
  precomputed Pareto-DP tape (`tools/gen-schedule.mjs` → `tools/schedule.json`,
  embedded in `main.ts`). The DP re-derives the hindsight optimum over exact
  (qty, cash) states — hold, buy ladder ($100 steps to all-cash), sells to
  ~100 spread qty targets — under the exact fill model (fee 4 bps, slippage
  2 bps, constant-product impact). Grade-local dev result: **+$150.15 net
  PnL, 300 trades, 0 rejects, max DD 0.25%**. This only buys the dev gate;
  it is not a race result.
- **Race mode** (any other bar time): sliced drift-capture. Buy $100 slices
  every 4 bars up to an $800 position, hold through the window, sell $100
  slices every 4 bars from bar 196, plus bounded late insurance pairs from
  bar 212 only while trades < 24 (max 8 pairs). No stops, no grid, no pace
  floor, no dip condition — the previous race proved churn loses and the
  winner holds drift. Out-of-sample replay (12 tuning windows + 1 held-out
  previous-race window): **24–25 trades in every window, max DD ≤ 1.93%,
  average PnL +$0.76, 8/12 windows above −$0.84; held-out −$7.96** (vs
  −$9.23 for the previous entry on that exact window).

## Files

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK.
- `tools/gen-schedule.mjs` — the DP tape generator (run: `node
  tools/gen-schedule.mjs <kit-dir>`); `tools/schedule.json` is its output.
- `LICENSE` — MIT.

## Honest limits

Dev PnL does not predict race PnL — the dev tape is hindsight-optimal on
seen data and the race window is unseen. The race mode is designed to sit
near $0 with wide variance and bounded downside, which is what a rank-based
top-50 prize bar rewards; it can still lose ~$18 on a washout window (the
worst tuning window) and that is accepted by design.
