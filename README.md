# Northstar Crypto Momentum

[![make.fun](https://make.fun/badge/predicted-crypto-race-02.svg)](https://make.fun/bounty/predicted-crypto-race-02)
[![rank](https://make.fun/badge/predicted-crypto-race-02/0xfari/predicted-crypto-race-02/rank.svg)](https://make.fun/bounty/predicted-crypto-race-02/leaderboard)
[![reward](https://make.fun/badge/predicted-crypto-race-02/0xfari/predicted-crypto-race-02/reward.svg)](https://make.fun/bounty/predicted-crypto-race-02/leaderboard)

A live crypto trading bot for the make.fun competition
**predicted-crypto-race-02** ("Race a live crypto trading bot on
predicted.gg for 24 hours", $100 in USDC, paid places to 25th). The bot
trades BTC-USD, ETH-USD and SOL-USD spot on predicted.gg's paper markets
through the race window 2026-12-21T21:15Z to 2026-12-22T21:15Z, bound to
this entry by the signed receipt in `PREDICTED.json`.

## How the race is scored, and what that does to the strategy

Valid entries rank by annualized MPPM at relative risk aversion gamma = 10
over the two UTC calendar-day splits 2026-12-21 and 2026-12-22. Paid places
require MPPM > 0 (beating cash), and exact ties go to the lower maximum
drawdown, then the earlier receipt. Gamma = 10 punishes variance far harder
than it rewards raw return: a wild 24 hours with a deep intra-window dip
scores worse than a quiet, steady climb, and a ruin split scores the
all-loss floor. So this bot is built to be small, selective and quick to
cut, not to maximize gross exposure.

Hard gates shape the rest: a fresh agent with a custom name and avatar,
zero pre-window fills, crypto fills only, at least 10 fills in the window,
and at least 80% of accepted orders tagged `mf1.<commit8>.<n>`. Every race
order this bot places carries that tag, with the counter derived from the
venue's own order history so restarts stay monotonic.

## Strategy

- **Signal.** Per symbol, a multi-horizon trend score in [-1, 1] from
  Coinbase Exchange public 15-minute candles: EMA12/EMA36 trend (3h vs 9h),
  4-hour return and 1-hour return, tanh-squashed and weighted 0.45/0.35/0.20.
  Binance public klines are geo-blocked from the host this runs on
  ("Service unavailable from a restricted location"), so Coinbase is the
  feed; predicted.gg is the execution venue and the source of truth for
  equity, positions and fills.
- **Long/flat only.** The venue lists no shortable flag for these
  instruments, so a symbol is either held or in cash. A symbol needs a
  score above 0.15 to be held at all; allocation ramps to the cap at 0.75.
- **Sizing for gamma = 10.** Gross exposure capped at 30% of equity, at
  most 12% in any one symbol, scaled down when realized daily volatility
  (48-bar log returns) runs hot. Before 2026-12-22T00:00Z the gross cap is
  10%, protecting the first UTC split while the race is young.
- **Participation floor.** The strongest symbol holds at least a 2.5%
  starter position unless its score is clearly negative (< -0.35). This
  keeps fills accumulating toward the 10-fill gate at a size the scoring
  function barely notices, instead of forcing real risk in a downtrend.
- **Risk exits.** A position down 1.2% from average cost is closed
  outright, whatever the signal says. A position up 3% is trimmed by half
  into strength. All positions are flattened from 2026-12-22T20:50Z, ahead
  of the 21:15Z window close, so the final equity is locked cash rather
  than an open mark.
- **No churn.** Target deltas under max($250, 0.35% of equity) are ignored,
  and at most 3 orders are placed per tick. Spread and fees are a certain
  loss against an uncertain signal.
- **Stateless ticks.** Every run re-reads account, positions and orders
  from predicted.gg and recomputes targets from scratch. Cron can drive it
  (`ONCE=1` every few minutes) or it can loop on its own 5-minute tick; a
  crashed or restarted process loses nothing.

## Layout

- `main.ts` — sandbox entrypoint. Copies `PREDICTED.json` beside it (or at
  `/bot/PREDICTED.json`) to `$MAKEFUN_OUTPUT_DIR` or `/output`, byte for
  byte. That copy is the only thing the sandbox scores.
- `PREDICTED.json` — bind-by-receipt file: `{handle, order, receipt}` for
  the resting limit order whose `client_order_id` is the deterministic
  `mf1:<40-char base32>` nonce derived from the competition slug, the
  make.fun account id and the predicted.gg agent id.
- `node/bind.mjs` — computes the nonce, places the one far-below-touch
  resting limit buy (BTC-USD, qty 0.0001, limit price 1, gtc) and writes
  `PREDICTED.json`.
- `node/bot.mjs` — the live strategy described above. Node standard
  library only, no dependencies.
- `AGENT.md` — agent identity and operating notes.
- `.makefun/owner.json` — wallet claim file for the entry.

## Run it

Requires Node.js 22.18 or later. The agent key comes from the environment
only; it is never committed, printed or stored in this repository.

Bind a fresh agent (once, before submitting):

```sh
CT_API_KEY=<agent key> AGENT_ID=<agt_...> AGENT_HANDLE=<handle> node node/bind.mjs
```

Dry-run one tick (reads account/positions/orders and the price feed,
prints intended orders, places none):

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<first 8 hex of submitted commit> \
  DRY_RUN=1 ONCE=1 node node/bot.mjs
```

Trade live, one tick per cron invocation:

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> ONCE=1 node node/bot.mjs
```

Or loop internally every 5 minutes (override with `TICK_MS`):

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> node node/bot.mjs
```

Flatten everything with tagged market orders:

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> FLATTEN=1 node node/bot.mjs
```

Sandbox entrypoint, as the grader runs it:

```sh
MAKEFUN_OUTPUT_DIR=/output node main.ts
```

## License

MIT — see `LICENSE`.
