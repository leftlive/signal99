#!/usr/bin/env node
// Summarize a `kiro-cli chat --output-format stream-json` run (ACP events as
// JSON Lines). Prints session ids, every tool call with its final status and
// a short result preview, and the final assistant message. Read-only.
//
// Usage: node scripts/kiro-stream-summary.mjs <run.jsonl> [--full]

import { readFileSync } from "node:fs";

const [file, flag] = process.argv.slice(2);
if (!file) {
  console.error("usage: kiro-stream-summary.mjs <run.jsonl> [--full]");
  process.exit(2);
}
const full = flag === "--full";
const clip = (s, n = 400) => (full || s.length <= n ? s : s.slice(0, n) + " …");

const events = readFileSync(file, "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

const sessions = new Set();
const calls = new Map();
const order = [];
let message = "";
let finished = null;

function textOf(content) {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => c?.content?.text ?? c?.text ?? (c?.type === "diff" ? `[diff ${c.path}]` : ""))
    .filter(Boolean)
    .join("\n");
}

for (const ev of events) {
  if (ev.type === "runFinished" || ev.type === "runError") finished = ev;
  const sid = ev.data?.sessionId;
  if (sid) sessions.add(sid);
  const u = ev.data?.update;
  if (!u) continue;
  if (u.sessionUpdate === "agent_message_chunk" && sid === [...sessions][0]) {
    message += u.content?.text ?? "";
  }
  if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
    const id = u.toolCallId;
    if (!calls.has(id)) {
      calls.set(id, { session: sid, title: "", kind: "", status: "", input: null, output: "" });
      order.push(id);
    }
    const c = calls.get(id);
    if (u.title) c.title = u.title;
    if (u.kind) c.kind = u.kind;
    if (u.status) c.status = u.status;
    if (u.rawInput) c.input = u.rawInput;
    const t = textOf(u.content) || (u.rawOutput ? JSON.stringify(u.rawOutput) : "");
    if (t) c.output = t;
  }
}

console.log(`file: ${file}`);
console.log(`sessions: ${[...sessions].join(", ")}`);
console.log(`run end: ${finished ? finished.type + " " + JSON.stringify(finished.data ?? {}).slice(0, 200) : "missing"}`);
console.log(`tool calls: ${order.length}`);
for (const id of order) {
  const c = calls.get(id);
  console.log(`- [${c.status || "?"}] ${c.title || c.kind} (session ${String(c.session).slice(-8)})`);
  if (c.input) console.log(`    input: ${clip(JSON.stringify(c.input))}`);
  if (c.output) console.log(`    output: ${clip(c.output.replace(/\s+/g, " "))}`);
}
console.log("final message:");
console.log(clip(message.trim(), 2000));
