# Spec 03 — MCP + Webhook Bridge: Requirements

> Day 6 implementation. Extends the triage pipeline (spec 01) and the console
> (spec 02) with a second ingress: an MCP server so a Kiro agent can page the
> operator through the same 40-character protocol, plus documented generic
> webhook ingress for any HTTP client. REQ numbering continues from spec 02
> (REQ-22–47).

## Background

- The triage engine (spec 01) is the single decider. Every ingress — webhook,
  simulator, MCP — feeds it and inherits the hard sanitizer and the 40-char
  protocol (steering `pager-protocol`). No ingress may bypass triage or fake a
  PASS.
- `POST /api/signal/:channelId` today returns `202 {id, channelId, queued}`
  and delivers the triage outcome only over SSE. An MCP tool that returns
  "page sent" without the outcome cannot tell the calling agent what happened.
- `packages/mcp-server` is a Day 1 stub (README + package.json, no code).
  `.kiro/settings/` does not exist yet.

## Requirements

- **REQ-48**: THE MCP SERVER SHALL live in `packages/mcp-server`, expose
  exactly one tool `page_user`, and speak MCP over `stdio` transport using the
  official MCP TypeScript SDK (`@modelcontextprotocol/sdk`).
- **REQ-49**: THE `page_user` TOOL SHALL accept `summary` (string, required,
  non-empty), `urgency_hint` (optional, one of `911` | `404` | `200` | `001`),
  and `source` (optional string, default `"mcp"`).
- **REQ-50**: THE SERVER SHALL resolve its target webhook from the environment:
  `SIGNAL99_WEBHOOK_URL` (full POST URL including channel) takes precedence;
  otherwise `SIGNAL99_SERVER_URL` + `SIGNAL99_CHANNEL` compose to
  `{server}/api/signal/{channel}`. WHEN neither is set, THE TOOL SHALL return
  a plain-language configuration error and page nothing.
- **REQ-51**: WHEN `page_user` runs, THE SERVER SHALL POST
  `{source, content: summary, sender: "mcp:page_user"}` to the webhook and
  return the triage outcome to the caller: `decision`, `urgency_code`,
  `pager_text`, `reason`, and `mode`. THE POST RESPONSE SHALL carry the outcome
  (see REQ-55).
- **REQ-52**: THE `urgency_hint` SHALL be advisory only: it is stored on the
  signal record, shown in the console stream, and echoed in the tool result.
  It SHALL NEVER override the triage decision, the urgency code, or the pager
  text. WHEN hint and outcome disagree, THE TOOL RESULT SHALL show both so the
  calling agent can see the disagreement.
- **REQ-53**: THE TOOL SHALL validate input with Zod before any network call:
  an empty `summary` or an `urgency_hint` outside the four codes SHALL return
  a tool error naming the bad field and the four valid codes. No page is sent
  on validation failure.
- **REQ-54**: WHEN the webhook is unreachable, returns non-2xx, or times out,
  THE TOOL SHALL return an error naming the failure (connection refused,
  timeout, HTTP status) and SHALL NOT claim the page was sent.
- **REQ-55**: THE WEBHOOK SHALL echo triage in its `202` response as an
  additive `triage` object
  `{decision, urgency_code, pager_text, reason, mode}`. THE EXISTING FIELDS
  `{id, channelId, queued}` SHALL stay unchanged, and SSE event shapes SHALL
  stay unchanged, so existing clients keep working.
- **REQ-56**: THE MCP SERVER SHALL abort the webhook POST after 5 seconds and
  report a timeout error.
- **REQ-57**: THE COMMITTED `.kiro/settings/mcp.json` SHALL register
  `signal99-mcp` (command `node`, args
  `packages/mcp-server/dist/index.js`, `disabled: false`) so Kiro self-hosts
  the tool for this workspace. IT SHALL contain no webhook URL, channel id, or
  secret — the operator supplies `SIGNAL99_WEBHOOK_URL` via shell environment
  before launching Kiro.
- **REQ-58**: THE MCP SERVER SHALL log to `stderr` only (never `stdout` — the
  stdio transport owns stdout), one line per page attempt: time, decision,
  urgency code, latency. IT SHALL NOT log full message content.
- **REQ-59**: THE WEBHOOK BRIDGE SHALL be documented in
  `packages/mcp-server/README.md` with a working `curl` example for
  `POST /api/signal/:channelId`, stating that any tool that can POST HTTP can
  page — no Slack, Gmail, or other OAuth integration is claimed or required.
- **REQ-60**: THE `page_user` HANDLER SHALL have unit tests (mocked fetch,
  no live server) covering validation errors, the 202-to-result mapping, the
  429/non-2xx error mapping, and the timeout.
- **REQ-61**: AN INTEGRATION TEST SHALL start the real server, drive
  `page_user` through a live MCP client over stdio, and assert a PASS 911
  returns its `pager_text` and the signal appears in the channel stream.
- **REQ-62**: THE MCP SERVER SHALL be a member of the repo's npm workspaces,
  build with `tsc`, and run with `node dist/index.js` and no other runtime
  dependency beyond the MCP SDK.
