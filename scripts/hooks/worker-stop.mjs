#!/usr/bin/env node
// Kiro SubagentStop hook (operator profile, matcher signal99-worker) — spec 05 REQ-104.
// Records a worker-stop entry on the leased duty and posts a worker event to
// the duty's channel. Never blocks the worker (always exits 0).

import { createHash } from "node:crypto";
import { duty, logFiring, operatorToken, readStdinJson, serverOrigin } from "./lib.mjs";

const ev = readStdinJson();
const msg = typeof ev.last_assistant_message === "string" ? ev.last_assistant_message : "";
const status = (/^status:\s*(done|check-failed|blocked)\s*$/m.exec(msg) ?? [])[1] ?? "unknown";
const reportSha = createHash("sha256").update(msg).digest("hex");
const agent = String(ev.agent_name ?? "unknown");
const session = String(ev.session_id ?? "");
const r = duty(["worker-report", "--agent", agent, "--session", session, "--report-sha", reportSha, "--worker-status", status]);
logFiring("SubagentStop/worker-stop", { event: ev.hook_event_name, agent, session, status, recorded: r.body.recorded ?? false, duty: r.body.duty });

const origin = serverOrigin();
const token = await operatorToken();
if (origin && token && r.body.recorded && r.body.channel) {
  try {
    await fetch(`${origin}/api/events/${r.body.channel}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "worker-stop", agent, dutyId: r.body.duty, status }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    process.stderr.write(`worker-stop hook: event post failed: ${e.message}\n`);
  }
}
process.exit(0);
