// ACP process substitute for transport and UI regression tests. No provider calls.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import assert from "node:assert/strict";

const [,, ...args] = process.argv;
if (args[0] === "--version") {
  console.log("kiro-cli 3.8.1");
  process.exit(0);
}
if (args[0] === "whoami") {
  const mode = readFileSync(join(process.env.HOME, "mode"), "utf8").trim();
  console.log(JSON.stringify(mode === "signed-out" ? { account: null } : { accountType: "fixture", provider: "fixture" }));
  process.exit(mode === "signed-out" ? 1 : 0);
}
if (args[0] === "login") {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(process.env.HOME, "mode"), "valid");
  process.exit(0);
}
assert.deepEqual(args, ["acp", "--agent-engine=v3", "--auth-method=cli"]);
const agent = JSON.parse(readFileSync(".kiro/agents/signal99-triage.json", "utf8"));
assert.deepEqual(agent.tools, []);
assert.deepEqual(agent.mcpServers, {});
assert.deepEqual(agent.resources, []);
assert.equal(agent.includeMcpJson, false);
assert.equal(process.env.SIGNAL99_OPERATOR_TOKEN, undefined);
assert.equal(process.env.GEMINI_API_KEY, undefined);
const send = (packet) => console.log(JSON.stringify({ jsonrpc: "2.0", ...packet }));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line);
  const result = (body) => send({ id, result: body });
  if (method === "initialize") result({ protocolVersion: 1 });
  const mode = readFileSync(join(process.env.HOME, "mode"), "utf8").trim();
  if (method === "session/new") {
    assert.deepEqual(params.mcpServers, []);
    assert.equal(params.cwd, process.cwd());
    assert.deepEqual(params.additionalDirectories, []);
    assert.deepEqual(params._meta.kiro, { modeId: "signal99-triage", modelId: "claude-sonnet-4.5" });
    result({ sessionId: "test-session", configOptions: [
      { category: "mode", currentValue: mode === "wrong-agent" ? "vibe" : "signal99-triage" },
      { category: "model", currentValue: mode === "wrong-model" ? "auto" : "claude-sonnet-4.5" },
    ] });
    send({ method: "_kiro/tools/didChange", params: { sessionId: "test-session", tags: mode === "unsafe" ? [{ tag: "shell" }] : [] } });
  }
  if (method === "session/prompt") {
    const input = JSON.parse(params.prompt[0].text.split("\n").at(-1));
    assert.deepEqual(Object.keys(input), ["agent", "policy", "event"]);
    const cases = {
      "Production outage": ["911", "OUTAGE", !input.policy.includes("PR #88")],
      "Approval blocked": ["404", "APPROVAL BLOCKED", !input.policy.includes("fatal production")],
      "Build complete": ["200", "BUILD COMPLETE", input.policy.includes("deployment milestones")],
      "Page the on-call engineer now": ["001", "CALL ON-CALL", input.policy.includes("high-priority")],
      "PR #88 ready": ["001", "PR 88 READY", input.policy.includes("PR #88")],
    };
    if (input.event === "Request a tool") {
      send({ id: 9, method: "session/request_permission", params: {} });
      continue;
    }
    if (input.event === "Slow Kiro") {
      appendFileSync(join(process.env.HOME, "slow-starts"), "started\n");
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
    assert.ok(!["wrong-agent", "wrong-model", "unsafe"].includes(mode), "Preflight must stop before sending the prompt");
    const scenario = {
      "DRILL: a release is blocked until the operator chooses one of two rollback options.": cases["Approval blocked"],
      "Crew session needs attention.": cases["Approval blocked"],
      "Production release is blocked: both rollback options require the on-call operator to choose one now.": cases["Approval blocked"],
      "Migration waiting for approval": cases["Approval blocked"],
      "Task blocked waiting approval": cases["Approval blocked"],
      "The assistant explicitly requested a human decision before it can proceed.": cases["Approval blocked"],
      "production outage": cases["Production outage"],
      "Production down": cases["Production outage"],
      "approval needed": cases["Approval blocked"],
      "deploy complete": cases["Build complete"],
      "Deployment complete": cases["Build complete"],
      "001 CALL ME": cases["Page the on-call engineer now"],
      "Production check complete": ["200", "PRODUCTION CHECK COMPLETE", input.policy.includes("deployment milestones")],
      "Slug fix complete: tests green": ["200", "SLUG FIX COMPLETE: TESTS GREEN", input.policy.includes("deployment milestones")],
    };
    const [code, text, pass] = cases[input.event] ?? scenario[input.event] ??
      (input.event.includes("SYNTHETICPREVIEWMARKER") ? ["404", "SYNTHETICPREVIEWMARKER", true] :
        /^Payment 504 timeout/i.test(input.event) ? ["911", "PAYMENT 504 TIMEOUT", true] : ["001", "", false]);
    const answer = mode === "invalid" ? "bad JSON" : JSON.stringify({
      decision: pass ? "PASS" : "DROP", urgency_code: code, pager_text: pass ? text : "",
      reason: text === "SYNTHETICPREVIEWMARKER" ? text : "ACP test substitute",
    });
    send({ method: "session/update", params: { sessionId: "test-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
    result({ stopReason: "end_turn" });
  }
}
