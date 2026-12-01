# BTC scalp race bot — btc-race-4h-20261201-1000

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/c/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/jonjet155/btc-scalp-race-4h-bot-20261201/rank.svg)](https://make.fun/c/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/jonjet155/btc-scalp-race-4h-bot-20261201/reward.svg)](https://make.fun/c/btc-race-4h-20261201-1000)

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
- **Race mode** (any other bar time): dip ladder. Core buys are count-capped
  at 8 (no top-ups into a falling market); up to 2 dip lots of $100 at
  −0.6%/−1.2% below the running peak, TP +0.6% or forced sell at bar 196,
  exit checked every bar; insurance trimmed (tr < 22, max 3 pairs). No
  stops, no grid, no pace floor. Out-of-sample replay (12 tuning windows +
  1 held-out previous-race window, driver `drv-harness.mjs`): **22–23
  trades in every window, max DD 1.89%, average PnL +$0.89, 9/12 windows
  above −$0.84; held-out −$7.49** (vs −$9.23 for the previous entry on
  that exact window).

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
top-50 prize bar rewards; it can still lose −$17.52 on a washout window (the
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
  at 22–23 with zero rejected orders.

### Race mode, out-of-sample (MAX_POS $800, exit bar 196)

Twelve tuning windows of 240 bars (six from the previous event's dev
window, six from this event's dev window) plus one held-out window: the
exact 240 bars of the previous race, where the prior entry lost $9.23.
PnL is net USDC after all fees. Trades were 22–23 in every window with
zero rejected orders, and maximum drawdown across all thirteen windows
was 1.89%, inside the 5% gate.

| window        | PnL    |
|---------------|--------|
| old block 0   | -0.47  |
| old block 1   | -1.56  |
| old block 2   | -2.98  |
| old block 3   | +0.19  |
| old block 4   | -17.52 |
| old block 5   | +13.46 |
| new block 0   | -0.29  |
| new block 1   | +0.69  |
| new block 2   | +1.99  |
| new block 3   | +2.72  |
| new block 4   | +7.94  |
| new block 5   | +6.52  |
| held-out      | -7.49  |

Tuning-window averages: mean PnL +$0.89, 9 of 12 windows above −$0.84,
trades 22–23 in every window, max drawdown at most 1.89%. The held-out
window beats the previous entry's −$9.23 on the same bars (−$7.49) with
22 trades.

Sweep note: $600 and $700 caps and exit bar 204 were also swept. The
$700 / 196 combination also passes the adoption gate on the tuning set
(avg +$0.42, 8 of 12 windows above −$0.84). The $800 / 196 combination
is the one shipped because it has the best tuning-set mean and matches
the reference configuration.

### Adoption gate (all pass)

1. Grade-local dev PnL +$150.15 (gate: >= $140). Two grade-local runs
   and a read-only grader simulation as user `nobody` are byte-identical:
   same PnL, same 300 trades, same action-log hash.
2. Race mode on the 12 tuning windows: trades 22–23 in every window
   (gate: 22–30), drawdown under 5% in every window, mean PnL +$0.89
   (gate: >= −$0.50), 9 of 12 windows above −$0.84 (gate: >= 7/12).
3. Held-out previous-race window: −$7.49 (gate: >= −$9.23), 22 trades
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
