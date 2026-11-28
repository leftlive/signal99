#!/usr/bin/env node
// Spec 04 demo helper. Prepares a scratch copy of examples/handoff-task for a
// duty and prints the `init` command the HUMAN runs to grant the contract.
// It never runs `init` itself: grants come from the user, not from scripts.
//
//   node scripts/duty-demo.mjs prepare <dutyId> [--fault-once]
//
// --fault-once creates test/.demo-fault-once in the scratch copy, so check
// attempt 1 fails with an injected flake (simulated input; see
// examples/handoff-task/README.md). Run it before `init`: test/ is pinned
// from the baseline taken at init.

import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [cmd, dutyId, ...flags] = process.argv.slice(2);
if (cmd !== "prepare" || !/^[a-z0-9][a-z0-9-]{2,39}$/.test(dutyId ?? "")) {
  console.error("usage: node scripts/duty-demo.mjs prepare <dutyId> [--fault-once]");
  process.exit(2);
}
const root = process.cwd();
const state = resolve(process.env.SIGNAL99_DUTY_DIR ?? join(root, ".signal99"));
const work = join(state, "work", dutyId);
if (existsSync(work)) {
  console.error(`${work} already exists; pick a new duty id`);
  process.exit(3);
}
mkdirSync(join(state, "work"), { recursive: true });
cpSync(join(root, "examples", "handoff-task"), work, { recursive: true });
if (flags.includes("--fault-once")) {
  writeFileSync(join(work, "test", ".demo-fault-once"), "simulated flake on check attempt 1\n");
  console.log(`fault armed: ${join(work, "test", ".demo-fault-once")} (SIMULATED INPUT)`);
}
console.log(`workdir ready: ${work}`);
