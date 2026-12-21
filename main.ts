// Northstar Crypto Momentum — sandbox entrypoint for predicted-crypto-race-02.
//
// The make.fun grader runs this file twice in a network-isolated container
// and scores the PREDICTED.json it leaves in the output directory: that file
// binds this entry to the live predicted.gg agent by signed receipt. The
// live trading itself happens outside the sandbox (node/bot.mjs); here we
// only copy the bind file byte-for-byte, deterministically.
//
// Output directory: $MAKEFUN_OUTPUT_DIR when set, else /output.
// Source: PREDICTED.json beside this file, else /bot/PREDICTED.json.
//
// Note: never delete the output directory itself — in the grader it is a
// mounted volume and removing a mount point fails with EBUSY. We create it
// if needed and write the single file into it.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [join(here, "PREDICTED.json"), "/bot/PREDICTED.json"];
const source = candidates.find((p) => existsSync(p));
if (!source) {
  console.error("PREDICTED.json not found beside main.ts or at /bot/PREDICTED.json");
  process.exit(1);
}

const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, "PREDICTED.json"));
console.log(`copied ${source} -> ${join(outDir, "PREDICTED.json")}`);
