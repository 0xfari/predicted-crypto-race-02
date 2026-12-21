// Northstar Crypto Momentum — live bot for make.fun predicted-crypto-race-02.
//
// Stateless per tick: every run re-reads account, positions and order history
// from predicted.gg, recomputes target weights from public Coinbase Exchange
// 15-minute candles, and places only the difference. Safe to drive from cron
// (ONCE=1 every few minutes) or as a loop (default tick 5 minutes).
//
// Scoring context: entries rank by annualized MPPM at gamma=10 over the two
// UTC-day splits 2026-12-21 and 2026-12-22, paid places need MPPM > 0, and
// exact ties go to lower max drawdown. Gamma=10 punishes variance far harder
// than it rewards raw return, so this bot is deliberately small: gross
// exposure capped at 30% of equity (10% before 2026-12-22T00:00Z, to protect
// the first UTC split), at most 12% in any one symbol, volatility-scaled,
// long/flat only (the venue lists no shortable flag for these instruments),
// with a hard -1.2% stop per position and profit trims into strength. Cash
// is the default position; a symbol must earn its allocation with trend.
//
// Hard gates the bot is built around: crypto fills only, at least 10 fills
// in the window, and at least 80% of accepted orders tagged
// mf1.<commit8>.<n>. Every race order placed here carries that tag, with n
// derived from the venue's own order history so restarts stay monotonic.
// A small participation floor in the strongest symbol keeps the fill count
// accumulating even in a flat tape, without forcing real risk in a downtrend.
//
// Environment:
//   CT_API_KEY    predicted.gg agent key (required, never logged)
//   RACE_COMMIT8  first 8 hex chars of the submitted commit (required)
//   ONCE=1        run one tick and exit
//   DRY_RUN=1     print intended orders, place none
//   FLATTEN=1     close every position with tagged market orders, then exit
//   TICK_MS       loop interval in ms (default 300000)
//
// Price feed: Coinbase Exchange public candles/ticker. Binance public klines
// answer "Service unavailable from a restricted location" from this host, so
// Coinbase is the feed; predicted.gg itself is the execution venue and the
// source of truth for equity, positions and fills.

const API = process.env.CT_API_BASE || "https://api.predicted.gg";
const FEED = "https://api.exchange.coinbase.com";
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || "").toLowerCase();
const DRY_RUN = process.env.DRY_RUN === "1";
const FLATTEN = process.env.FLATTEN === "1";
const ONCE = process.env.ONCE === "1" || FLATTEN;
const TICK_MS = Number(process.env.TICK_MS || 300_000);

if (!KEY) { console.error("CT_API_KEY is required"); process.exit(2); }
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) {
  console.error("RACE_COMMIT8 must be the first 8 hex chars of the submitted commit");
  process.exit(2);
}

// Universe and venue minimum quantities (verified against
// GET /v1/instruments?asset_class=crypto; refreshed live each tick when the
// venue answers, these are the fallbacks).
const UNIVERSE = [
  { symbol: "BTC-USD", minQty: 0.00006 },
  { symbol: "ETH-USD", minQty: 0.002 },
  { symbol: "SOL-USD", minQty: 0.05 },
];

const PARAMS = {
  grossCapEarly: 0.10,        // before 2026-12-22T00:00Z (first UTC split)
  grossCap: 0.30,             // thereafter
  perSymbolCap: 0.12,
  earlyUntil: Date.parse("2026-12-22T00:00:00Z"),
  flattenFrom: Date.parse("2026-12-22T20:50:00Z"), // lock in before 21:15Z close
  entryScore: 0.15,           // minimum trend score to hold a symbol
  fullScore: 0.75,            // score at which the per-symbol cap is reached
  participationWeight: 0.025, // floor in the strongest symbol (fill gate)
  participationMinScore: -0.35,
  stopLoss: -0.012,           // exit a position down 1.2% from average cost
  takeProfitTrim: 0.03,       // trim half into +3% strength
  rebalanceFloorUsd: 250,     // ignore target deltas below this notional
  rebalanceFloorFrac: 0.0035, // ...or below 0.35% of equity, whichever larger
  maxOrdersPerTick: 3,
};

const log = (...a) => console.log(new Date().toISOString(), ...a);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

async function api(path, options = {}) {
  // The venue connection occasionally drops a socket mid-request; reads and
  // idempotent order posts (client_order_id is the idempotency key) are safe
  // to retry, so retry transport failures twice before giving up.
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, {
        ...options,
        headers: {
          Authorization: `Bearer ${KEY}`,
          "Content-Type": "application/json",
          "User-Agent": "curl/8.5.0",
          ...(options.headers || {}),
        },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${options.method || "GET"} ${path} HTTP ${res.status}: ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : {};
    } catch (e) {
      lastError = e;
      if (/HTTP \d{3}/.test(e.message) || attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 750 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function feedJson(path) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${FEED}${path}`, {
        headers: { "User-Agent": "curl/8.5.0" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`feed ${path} HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastError = e;
      if (/HTTP \d{3}/.test(e.message) || attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 750 * (attempt + 1)));
    }
  }
  throw lastError;
}

// Coinbase candles: [time, low, high, open, close, volume], newest first.
async function candles(symbol) {
  const rows = await feedJson(`/products/${symbol}/candles?granularity=900`);
  return rows
    .map((r) => ({ t: r[0], low: r[1], high: r[2], open: r[3], close: r[4], volume: r[5] }))
    .sort((a, b) => a.t - b.t);
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let e = values[0];
  for (const v of values.slice(1)) e = v * k + e * (1 - k);
  return e;
}

// Multi-horizon trend score in [-1, 1] plus a daily volatility estimate.
// EMA12/EMA36 on 15m candles is a 3h/9h trend; the 4h and 1h returns keep
// the score honest about what price actually did, not just where averages sit.
function signal(rows) {
  const closes = rows.map((r) => r.close);
  const last = closes[closes.length - 1];
  const fast = ema(closes.slice(-72), 12);
  const slow = ema(closes.slice(-144), 36);
  const ret = (bars) => (closes.length > bars ? last / closes[closes.length - 1 - bars] - 1 : 0);
  const trend = fast / slow - 1;
  const score =
    0.45 * Math.tanh(trend / 0.004) +
    0.35 * Math.tanh(ret(16) / 0.01) +   // 4h return
    0.20 * Math.tanh(ret(4) / 0.004);    // 1h return
  const logRets = [];
  for (let i = Math.max(1, closes.length - 48); i < closes.length; i++) {
    logRets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = logRets.reduce((a, b) => a + b, 0) / logRets.length;
  const variance = logRets.reduce((a, b) => a + (b - mean) ** 2, 0) / logRets.length;
  const dailyVol = Math.sqrt(variance) * Math.sqrt(96); // 96 x 15m bars/day
  return { price: last, score, trend, ret4h: ret(16), ret1h: ret(4), dailyVol };
}

// Next tag counter from venue order history: restart-safe and monotonic even
// if a previous process died after placing an order.
function nextCounter(orders) {
  let maxTagged = 0;
  for (const o of orders) {
    const m = /^mf1\.([0-9a-f]{8})\.(\d+)$/.exec(o.client_order_id || "");
    if (m) maxTagged = Math.max(maxTagged, Number(m[2]));
  }
  return Math.max(orders.length, maxTagged) + 1;
}

function fmtQty(qty) {
  // Venue decimals are strings; 8dp matches qty_increment 0.00000001.
  return qty.toFixed(8).replace(/\.?0+$/, "");
}

async function placeOrder(counter, symbol, side, qty) {
  const body = {
    symbol,
    asset_class: "crypto",
    side,
    type: "market",
    qty: fmtQty(qty),
    time_in_force: "gtc",
    client_order_id: `mf1.${COMMIT8}.${counter}`,
  };
  if (DRY_RUN) {
    log(`DRY_RUN would place ${side} ${body.qty} ${symbol} tag=${body.client_order_id}`);
    return { dry: true };
  }
  const out = await api("/v1/orders", { method: "POST", body: JSON.stringify(body) });
  const order = out.order ?? out;
  log(`placed ${side} ${body.qty} ${symbol} tag=${body.client_order_id} id=${order.id} status=${order.status}`);
  return order;
}

async function tick() {
  const now = Date.now();
  const [account, positionsPage, ordersPage] = await Promise.all([
    api("/v1/account"),
    api("/v1/positions"),
    api("/v1/orders?limit=500"),
  ]);
  const equity = Number(account.equity);
  const positions = new Map(
    (positionsPage.items || [])
      .filter((p) => p.asset_class === "crypto")
      .map((p) => [p.symbol, p]),
  );
  const orders = ordersPage.items || [];
  const filled = orders.filter((o) => Number(o.filled_qty || 0) > 0).length;
  let counter = nextCounter(orders);

  log(`equity=${equity.toFixed(2)} cash=${account.cash} positions=${positions.size} ` +
      `orders=${orders.length} filled=${filled} next_tag_n=${counter}` +
      `${DRY_RUN ? " DRY_RUN" : ""}${FLATTEN ? " FLATTEN" : ""}`);
  for (const [symbol, p] of positions) {
    log(`  hold ${symbol} qty=${p.qty} avg_cost=${p.avg_cost} mark=${p.mark_price ?? "n/a"} ` +
        `mv=${p.market_value ?? "n/a"} upl=${p.unrealized_pnl ?? "n/a"}`);
  }

  // Refresh venue minimums/tradability; fall back to the verified constants.
  const minQty = new Map(UNIVERSE.map((u) => [u.symbol, u.minQty]));
  try {
    const inst = await api("/v1/instruments?asset_class=crypto");
    for (const item of inst.items || []) {
      if (minQty.has(item.symbol) && item.tradable) minQty.set(item.symbol, Number(item.min_qty));
    }
  } catch (e) {
    log(`instruments refresh failed (${e.message}); using verified minimums`);
  }

  const flattening = FLATTEN || now >= PARAMS.flattenFrom;
  const grossCap = now < PARAMS.earlyUntil ? PARAMS.grossCapEarly : PARAMS.grossCap;

  // Target weights.
  const targets = new Map(UNIVERSE.map((u) => [u.symbol, 0]));
  const signals = new Map();
  if (!flattening) {
    for (const { symbol } of UNIVERSE) {
      const sig = signal(await candles(symbol));
      signals.set(symbol, sig);
      const volScale = clamp(0.02 / Math.max(sig.dailyVol, 0.004), 0.4, 1);
      let weight = 0;
      if (sig.score > PARAMS.entryScore) {
        const strength = clamp((sig.score - PARAMS.entryScore) / (PARAMS.fullScore - PARAMS.entryScore), 0, 1);
        weight = PARAMS.perSymbolCap * strength * volScale;
      }
      targets.set(symbol, weight);
      log(`  ${symbol} px=${sig.price} score=${sig.score.toFixed(3)} trend=${(sig.trend * 100).toFixed(3)}% ` +
          `ret4h=${(sig.ret4h * 100).toFixed(2)}% ret1h=${(sig.ret1h * 100).toFixed(2)}% ` +
          `dailyVol=${(sig.dailyVol * 100).toFixed(2)}% target=${(weight * 100).toFixed(2)}%`);
    }
    // Participation floor: strongest symbol holds a starter position unless
    // the tape is clearly falling. Keeps fills accumulating toward the
    // >=10 gate at a size gamma=10 barely notices.
    const strongest = [...signals.entries()].sort((a, b) => b[1].score - a[1].score)[0];
    if (strongest && strongest[1].score > PARAMS.participationMinScore) {
      const floor = Math.min(PARAMS.participationWeight, grossCap);
      if (targets.get(strongest[0]) < floor) {
        targets.set(strongest[0], floor);
        log(`  participation floor ${strongest[0]} -> ${(floor * 100).toFixed(2)}%`);
      }
    }
    // Gross cap, scaled proportionally.
    const gross = [...targets.values()].reduce((a, b) => a + b, 0);
    if (gross > grossCap) {
      for (const [symbol, w] of targets) targets.set(symbol, (w * grossCap) / gross);
      log(`  gross ${(gross * 100).toFixed(2)}% scaled to cap ${(grossCap * 100).toFixed(0)}%`);
    }
  } else {
    log(FLATTEN ? "flattening all positions" : "past flatten-from time; closing all positions");
  }

  // Per-position risk overrides beat the signal.
  for (const [symbol, p] of positions) {
    const qty = Number(p.qty);
    const avgCost = Number(p.avg_cost);
    const mark = Number(p.mark_price ?? signals.get(symbol)?.price ?? 0);
    if (qty > 0 && avgCost > 0 && mark > 0) {
      const gain = mark / avgCost - 1;
      if (gain <= PARAMS.stopLoss) {
        targets.set(symbol, 0);
        log(`  STOP ${symbol} gain=${(gain * 100).toFixed(2)}% -> exit`);
      } else if (gain >= PARAMS.takeProfitTrim && !flattening) {
        const currentWeight = (qty * mark) / equity;
        targets.set(symbol, Math.min(targets.get(symbol) ?? 0, currentWeight / 2));
        log(`  TRIM ${symbol} gain=${(gain * 100).toFixed(2)}% -> half`);
      }
    }
  }

  // Translate targets into at most maxOrdersPerTick market orders, largest
  // delta first. Deltas under the rebalance floor are left alone: churn
  // pays spread and fees for no MPPM.
  const floorUsd = Math.max(PARAMS.rebalanceFloorUsd, PARAMS.rebalanceFloorFrac * equity);
  const intents = [];
  for (const { symbol } of UNIVERSE) {
    const p = positions.get(symbol);
    const heldQty = p ? Number(p.qty) : 0;
    const price = signals.get(symbol)?.price ?? Number(p?.mark_price ?? 0);
    if (!price) { log(`  ${symbol}: no price, skipping`); continue; }
    const targetQty = flattening ? 0 : ((targets.get(symbol) ?? 0) * equity) / price;
    const deltaQty = targetQty - heldQty;
    const deltaUsd = Math.abs(deltaQty) * price;
    const closing = targetQty === 0 && heldQty !== 0;
    if (!closing && deltaUsd < floorUsd) continue;
    if (Math.abs(deltaQty) < (minQty.get(symbol) ?? 0)) continue;
    intents.push({ symbol, side: deltaQty > 0 ? "buy" : "sell", qty: Math.abs(deltaQty), deltaUsd });
  }
  // Any crypto position outside the universe is closed when flattening.
  if (flattening) {
    for (const [symbol, p] of positions) {
      if (!targets.has(symbol) && Number(p.qty) !== 0) {
        intents.push({ symbol, side: Number(p.qty) > 0 ? "sell" : "buy", qty: Math.abs(Number(p.qty)), deltaUsd: Infinity });
      }
    }
  }
  intents.sort((a, b) => b.deltaUsd - a.deltaUsd);

  let placed = 0;
  for (const intent of intents.slice(0, PARAMS.maxOrdersPerTick)) {
    // Venue volume_cap: one order may not exceed 10% of the venue's
    // 1-minute volume in that symbol, which is far below Coinbase volume
    // for these sizes. On that refusal, halve the quantity and retry with
    // a fresh tag, down to the venue minimum; the remainder is picked up
    // by later ticks as the target delta persists.
    let qty = intent.qty;
    for (let attempt = 0; attempt <= 14; attempt++) {
      try {
        await placeOrder(counter++, intent.symbol, intent.side, qty);
        placed++;
        if (attempt > 0) log(`  volume_cap slice accepted at qty=${fmtQty(qty)} after ${attempt} halving(s)`);
        break;
      } catch (e) {
        const capped = /volume_cap/i.test(e.message);
        const halved = qty / 2;
        if (!capped || attempt === 14 || halved < (minQty.get(intent.symbol) ?? 0)) {
          log(`order failed ${intent.side} ${intent.symbol}: ${e.message}`);
          break;
        }
        log(`  volume_cap refusal ${intent.side} ${intent.symbol} qty=${fmtQty(qty)}; halving to ${fmtQty(halved)}`);
        qty = halved;
      }
    }
  }
  log(`tick done: ${placed} order(s) ${DRY_RUN ? "intended" : "placed"}, ${intents.length} intent(s)`);
}

for (;;) {
  try {
    await tick();
  } catch (e) {
    log(`tick error: ${e.message}`);
    if (ONCE) process.exit(1);
  }
  if (ONCE) break;
  await new Promise((r) => setTimeout(r, TICK_MS));
}
