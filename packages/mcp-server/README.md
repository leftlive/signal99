# signal99-mcp (stub — Day 1)

An MCP server for SIGNAL-99, implemented on **Day 6** of the Kiroween sprint.

## Planned

- Transport: `stdio`, for Kiro IDE workspace integration.
- Env: `SIGNAL99_WEBHOOK_URL` — the deployed channel webhook URL.
- Tool: `page_user`
  - `summary` (string, required) — event summary to page with.
  - `urgency_hint` (string, optional) — `911` | `404` | `200` | `001`.
  - `source` (string, optional) — where the page comes from.
- Behaviour: POST the payload to `SIGNAL99_WEBHOOK_URL` and return the
  operator's triage decision to the calling Kiro agent.

## Why it matters

When Kiro runs a long build, refactor, or test suite, the developer adds
"when finished, or when you hit an error that needs my call, use `page_user`
to page me" to the prompt. The agent-to-pager loop closes: Kiro pages the
human through the same 40-character protocol as every other signal.

See the planning doc, section 4.5 (`MCP Server 设计`), and the future spec
`.kiro/specs/03-mcp-webhook-bridge/`.
