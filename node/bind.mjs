// Bind-by-receipt for make.fun predicted-crypto-race-02.
//
// Computes the deterministic bind nonce
//   mf1: + first40( lower( unpadded RFC4648 base32(
//     sha256("makefun predicted bind v1\npredicted-crypto-race-02\n"
//            + makefun_account_id + "\n" + agent_id) ) ) )
// places ONE far-below-touch resting limit buy on predicted.gg with that
// nonce as client_order_id, and writes {handle, order, receipt} to
// ../PREDICTED.json at the repository root. The signed receipt in that file
// is what make.fun verifies; the resting order at price 1 never fills.
//
// Usage:
//   CT_API_KEY=<agent key> AGENT_ID=<agt_...> AGENT_HANDLE=<handle> \
//     node node/bind.mjs
// AGENT_ID / AGENT_HANDLE may also be passed as argv[2] / argv[3].
// The key is read from the environment only and is never printed or stored.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API = process.env.CT_API_BASE || "https://api.predicted.gg";
const COMPETITION = "predicted-crypto-race-02";
const MAKEFUN_ACCOUNT_ID = "01a1d421-3a22-7669-ad8f-5c79463ec56c";

const key = process.env.CT_API_KEY;
const agentId = process.argv[2] || process.env.AGENT_ID;
const handle = process.argv[3] || process.env.AGENT_HANDLE;
if (!key || !agentId || !handle) {
  console.error("need CT_API_KEY env plus AGENT_ID and AGENT_HANDLE (env or argv)");
  process.exit(2);
}

// RFC 4648 base32, lowercase, unpadded.
function base32Lower(buf) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash("sha256")
  .update(`makefun predicted bind v1\n${COMPETITION}\n${MAKEFUN_ACCOUNT_ID}\n${agentId}`)
  .digest();
const nonce = `mf1:${base32Lower(digest).slice(0, 40)}`;
if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`bad nonce ${nonce}`);

const orderBody = {
  symbol: "BTC-USD",
  asset_class: "crypto",
  side: "buy",
  type: "limit",
  qty: "0.0001",
  limit_price: "1",
  time_in_force: "gtc",
  client_order_id: nonce,
};

const res = await fetch(`${API}/v1/orders`, {
  method: "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "curl/8.5.0" },
  body: JSON.stringify(orderBody),
  signal: AbortSignal.timeout(30000),
});
const text = await res.text();
if (!res.ok) {
  console.error(`bind order failed HTTP ${res.status}: ${text.slice(0, 500)}`);
  process.exit(1);
}
const payload = JSON.parse(text);
// Venue shapes vary: accept {order, receipt}, {receipt, ...orderFields},
// or a bare order carrying its receipt inline.
const order = payload.order ?? payload;
const receipt = payload.receipt ?? order.receipt ?? null;
if (!receipt || !receipt.signature) {
  console.error("response carried no signed receipt; not writing PREDICTED.json");
  console.error(JSON.stringify(payload).slice(0, 800));
  process.exit(1);
}

const bindFile = { handle, order, receipt };
const outPath = join(dirname(fileURLToPath(import.meta.url)), "..", "PREDICTED.json");
const serialized = JSON.stringify(bindFile, null, 2) + "\n";
if (Buffer.byteLength(serialized) >= 16384) {
  console.error("PREDICTED.json would exceed 16384 bytes");
  process.exit(1);
}
writeFileSync(outPath, serialized);
console.log(`bound handle=${handle} agent_id=${agentId}`);
console.log(`nonce=${nonce}`);
console.log(`order_id=${order.id ?? order.order_id ?? "(see PREDICTED.json)"}`);
console.log(`wrote ${outPath} (${Buffer.byteLength(serialized)} bytes)`);
