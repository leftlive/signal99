#!/usr/bin/env node
// Kiro PreToolUse hook on @signal99-mcp/page_user — spec 05 REQ-105.
// For a ready page (link …/evidence/<ch>/<duty>/#ready) run real verification
// (`duty verify`: sandboxed re-run of the check, recorded, no attempt counted).
// Exit 2 blocks the page and sends the reason to the model. Other pages pass.

import { duty, logFiring, readStdinJson } from "./lib.mjs";

const ev = readStdinJson();
const input = ev.tool_input ?? {};
const link = typeof input.link === "string" ? input.link : "";
let m = null;
try {
  m = /^\/evidence\/([A-Za-z0-9_-]{1,64})\/([a-z0-9][a-z0-9-]{2,39})\/$/.exec(new URL(link).pathname);
} catch {
  /* no or bad link */
}
const ready = m && new URL(link).hash === "#ready";
if (!ready) {
  logFiring("PreToolUse/pre-page", { tool: ev.tool_name, session: ev.session_id, verified: false, reason: "not a ready duty page" });
  process.exit(0);
}
const dutyId = m[2];
const r = duty(["verify", "--duty", dutyId, "--session", String(ev.session_id ?? "")]);
logFiring("PreToolUse/pre-page", { tool: ev.tool_name, session: ev.session_id, duty: dutyId, verified: true, passed: r.body.passed === true, exit: r.code });
if (r.code === 0 && r.body.passed === true) process.exit(0);
process.stderr.write(
  `SIGNAL-99 pre-page verification FAILED for ${dutyId}: ${r.body.message ?? `check exit ${r.body.exit_code}, matches latest passing check: ${r.body.matches_latest_check}`}` +
    `${r.body.log ? ` (verify log: ${r.body.log})` : ""}. ` +
    `Do not page ready. Re-check duty_status; if it is not awaiting-acceptance, page blocked instead.\n`,
);
process.exit(2);
