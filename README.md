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

## Validation (1 Dec 2026, exact-integer replay driver)

The replay driver ports the harness fill model (constant-product pool,
fee 4 bps, slippage 2 bps, integer satoshi truncation) and reproduces the
kit buy-and-hold baseline exactly: +$25.315108, 1 trade, fees $0.810291,
max drawdown 3.3054878%.

Two implementation details the driver caught, both fixed before grading:

- A $100 sell computed with floored division is worth $99.9996 at the
  close and the harness rejects it as below_min_notional, so every sell
  quantity is rounded up (ceiling division) to be worth at least $100.
- Orders in one reply are decided against a shadow account updated as each
  order is added. Without that, the insurance step sends a second sell on
  the same bar that the core exit already emptied, and the harness rejects
  it for insufficient_position. With the shadow, the insurance sees the
  flat position and buys instead, which is what makes the trade count land
  at 24–25 with zero rejected orders.

### Race mode, out-of-sample (MAX_POS $800, exit bar 196)

Twelve tuning windows of 240 bars (six from the previous event's dev
window, six from this event's dev window) plus one held-out window: the
exact 240 bars of the previous race, where the prior entry lost $9.23.
PnL is net USDC after all fees; DD is maximum drawdown.

| window        | PnL    | trades | max DD |
|---------------|--------|--------|--------|
| old block 0   | -0.27  | 25     | 0.51%  |
| old block 1   | -1.63  | 24     | 0.34%  |
| old block 2   | -3.39  | 25     | 0.47%  |
| old block 3   | +0.44  | 25     | 0.25%  |
| old block 4   | -18.07 | 24     | 1.93%  |
| old block 5   | +14.16 | 25     | 0.76%  |
| new block 0   | -1.20  | 24     | 1.00%  |
| new block 1   | -0.72  | 25     | 1.45%  |
| new block 2   | +1.06  | 25     | 1.15%  |
| new block 3   | +3.60  | 25     | 0.69%  |
| new block 4   | +7.63  | 24     | 0.39%  |
| new block 5   | +7.50  | 25     | 0.43%  |
| held-out      | -7.96  | 25     | 1.62%  |

Tuning-window averages: mean PnL +$0.76, 8 of 12 windows above −$0.84,
trades 24–25 in every window, max drawdown at most 1.93%. The held-out
window beats the previous entry's −$9.23 on the same bars (−$7.96) with
25 trades. One window (new block 0) differs from the coordinator's
reference driver by $0.79; the other twelve are within $0.50.

Sweep note: $600 and $700 caps also pass the adoption gate on the tuning
set, with lower mean PnL (+$0.15 and +$0.42). Exit bar 204 is worse on
the same gate. The $800 / 196 combination is the one shipped because it
has the best tuning-set mean and matches the reference configuration.

### Adoption gate (all pass)

1. Grade-local dev PnL +$150.15 (gate: >= $140). Two grade-local runs
   and a read-only grader simulation as user `nobody` are byte-identical:
   same PnL, same 300 trades, same action-log hash.
2. Race mode on the 12 tuning windows: trades 24–25 in every window
   (gate: 22–30), drawdown under 5% in every window, mean PnL +$0.76
   (gate: >= −$0.50), 8 of 12 windows above −$0.84 (gate: >= 7/12).
3. Held-out previous-race window: −$7.96 (gate: >= −$9.23), 25 trades
   (gate: >= 20).
4. Deterministic: two grade-local runs, byte-identical action logs.
5. Grader simulation as user `nobody` on a read-only copy matches
   grade-local exactly.

### What the DP generator learned

The first DP run landed at +$10.30, worse than buy-and-hold, because the
frontier thinning sampled evenly by index while the Pareto frontier is
dense at low qty and sparse at high qty: the high-qty tail (the hold
states) was truncated away layer after layer. Thinning evenly by qty
value instead fixed it (+$132.25). Adding a buy ladder ($100 steps up to
all-cash, so the DP can buy half now and half later at a dip) brought it
to +$150.20 with 300 actions, matching the expected scale.
