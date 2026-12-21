# Agent — Northstar Crypto Momentum

- **Venue:** predicted.gg paper markets, crypto spot only (BTC-USD,
  ETH-USD, SOL-USD).
- **Competition:** make.fun predicted-crypto-race-02, race window
  2026-12-21T21:15Z to 2026-12-22T21:15Z, entries deadline
  2026-12-22T21:25Z.
- **Identity:** a fresh predicted.gg agent created after the Genesis Lock
  cutoff 2026-12-21T20:45Z, custom display name "Northstar Crypto
  Momentum", custom compass-star avatar. The handle and signed bind
  receipt live in `PREDICTED.json` at the repository root.
- **Objective:** maximize annualized MPPM at gamma = 10 over the UTC splits
  2026-12-21 and 2026-12-22, stay above the cash par floor (MPPM > 0), and
  keep maximum drawdown low for the tie-break. Variance is the enemy at
  gamma = 10, so exposure stays small: gross cap 30% of equity (10% before
  2026-12-22T00:00Z), 12% per symbol, volatility-scaled, long/flat only.
- **Hard gates:** zero pre-window fills, crypto fills only, at least 10
  window fills, at least 80% of accepted orders tagged
  `mf1.<commit8>.<n>`. Every race order from `node/bot.mjs` carries the tag.
- **Risk rules:** -1.2% stop per position from average cost, half-trim at
  +3%, flatten everything from 2026-12-22T20:50Z, no rebalancing churn
  under max($250, 0.35% of equity), at most 3 orders per tick.
- **Feed:** Coinbase Exchange public 15-minute candles. Binance public
  klines are geo-blocked from the operating host.
- **Secrets:** the agent API key is supplied via the `CT_API_KEY`
  environment variable at run time only. It is never committed to this
  repository, and this competition takes no environment secrets for the
  sandbox entrypoint (`main.ts` only copies `PREDICTED.json` to `/output`).
