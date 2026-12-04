# Spec 03 — MCP + Webhook Bridge: Design

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the `mode: "local-fallback"` value in the example response (line 67), and the deployed demo on a Fly.io/Railway channel URL (line 135). There is no hosted deployment; local runs use the loopback address.

## Why this shape

The honest problem: `POST /api/signal` returns `202 {queued: true}` and the
triage outcome only exists on the SSE stream. An MCP tool that returns after
the POST cannot tell its caller whether the page passed triage or died in the
graveyard. Two candidate fixes:

1. **MCP server subscribes to the channel SSE and waits for its signal id.**
   Works without touching the server, but it is racy (reconnect windows, id
   matching across a shared channel, a second wait loop) and slow.
2. **Echo triage in the POST 202 response (additive).** One small server
   change, no new moving parts, the outcome is available in the same round
   trip. Existing clients ignore the extra field.

Chosen: (2). The `triage` object is additive; `queued`, `id`, `channelId`,
and every SSE shape are untouched (REQ-55, REQ-62).

The urgency hint is advisory, not an override. If a hint could force a PASS,
the "AI triage" claim in the demo video would be false — the agent could page
itself past the filter. The hint is stored, displayed, and echoed next to the
real outcome so disagreement is visible (REQ-52).

## Package layout

```
packages/mcp-server/
  package.json          # signal99-mcp, private, workspace member; SDK dep
  tsconfig.json         # extends repo root, outDir dist, strict
  src/
    index.ts            # stdio server bootstrap, registers page_user
    config.ts           # resolveWebhookUrl() — REQ-50, throws ConfigError
    page-user.ts        # Zod input schema + handler (validate → POST → map)
    webhook.ts          # POST client: 5 s AbortController timeout, error map
    errors.ts           # ConfigError / WebhookError / ValidationError
    __tests__/
      page-user.test.ts # REQ-60 (mocked fetch)
      config.test.ts
  README.md             # setup, env vars, curl bridge example (REQ-59)
```

## Tool schema (`page_user`)

```json
{
  "name": "page_user",
  "description": "Page the operator through the SIGNAL-99 one-way pager. The message goes through the same AI triage as every other signal: only emergencies reach the pager, everything else is logged silently. Returns the triage decision.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "summary":     { "type": "string", "description": "Event summary to page with (plain language, one or two sentences)." },
      "urgency_hint":{ "type": "string", "enum": ["911","404","200","001"], "description": "Advisory only. The triage engine decides; the hint is stored and echoed, never overrides." },
      "source":      { "type": "string", "description": "Where the page comes from, e.g. a job name. Default 'mcp'." }
    },
    "required": ["summary"]
  }
}
```

Tool result (success, `isError: false`):

```json
{
  "decision": "PASS", "urgency_code": "911",
  "pager_text": "STRIPE PAYMENT 504 TIMEOUT - PROD",
  "reason": "Local rule: 911.", "mode": "local-fallback",
  "hint": "404", "hint_agrees": false,
  "signal_id": "sig_...", "channel": "demo"
}
```

`hint` is present only when the caller passed one. `hint_agrees` is false when
hint and outcome code differ — the agent sees the disagreement instead of a
silent override.

## Sequence

```
Kiro agent --stdio--> signal99-mcp --POST /api/signal/:ch--> server
   |                       |  202 {id, queued, triage:{...}}   |
   |<-- tool result -------|                                   |
   |                                   triage --> SSE --> console + pager
```

The MCP round trip and the SSE broadcast are independent: the agent learns the
outcome from the POST response; the human sees it on the pager via SSE. If the
webhook POST succeeds but the SSE client is offline, the page is still recorded
(the outcome is in the tool result) — the console catches up on reconnect
from the channel snapshot in `init`.

## Config resolution (`config.ts`)

1. `SIGNAL99_WEBHOOK_URL` set and a valid `http(s)` URL → use as-is.
2. Else `SIGNAL99_SERVER_URL` + `SIGNAL99_CHANNEL` both set → join to
   `{server}/api/signal/{channel}` (strip trailing `/`).
3. Else throw `ConfigError`:
   `signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.`
   The tool surfaces this message verbatim; nothing is paged.

## Error mapping (`webhook.ts`)

| Condition | Tool result |
|---|---|
| Zod validation fails | `isError: true`, `Invalid page_user input: <field> … Valid urgency codes: 911, 404, 200, 001.` |
| Config missing (REQ-50) | `isError: true`, the ConfigError message |
| fetch throws / refused | `isError: true`, `Webhook unreachable: <reason>. Page was not sent.` |
| Abort after 5 s (REQ-56) | `isError: true`, `Webhook timed out after 5s. Page was not sent.` |
| HTTP 429 | `isError: true`, `Webhook rate-limited (429). Retry after <n>s. Page was not sent.` |
| HTTP 400 | `isError: true`, `Webhook rejected the page (400): <server message>.` |
| HTTP 5xx / other | `isError: true`, `Webhook error (HTTP <n>). Page was not sent.` |
| HTTP 202 | success result per the schema above |

The `triage` object in the 202 is trusted as returned: the server already ran
the hard sanitizer (REQ-06/08/11), so the MCP layer does not re-sanitize.

## `.kiro/settings/mcp.json`

```json
{
  "mcpServers": {
    "signal99-mcp": {
      "command": "node",
      "args": ["packages/mcp-server/dist/index.js"],
      "disabled": false
    }
  }
}
```

No `env` block, no URL, no channel id (REQ-57). The operator exports
`SIGNAL99_WEBHOOK_URL` in the shell that launches Kiro; the server inherits
process env. For local dev the URL is
`http://localhost:8787/api/signal/demo`; for the deployed demo it is the
Fly.io/Railway channel URL.

## Server change (spec 01, additive)

In `apps/server/src/index.ts`, the `POST /api/signal/:channelId` handler
returns:

```ts
return c.json({ id: signal.id, channelId, queued: true, triage: outcome }, 202);
```

`outcome` is the post-sanitizer `TriageOutcome` already computed in the
handler. No other handler changes. `urgency_hint`, when present in the POST
body (`string`, one of the four codes), is stored on the `SignalRecord` as
`urgencyHint` (nullable) and included in the broadcast event; an invalid hint
is ignored, never a 400 — the engine decides, the hint annotates. Add
`urgencyHint` to the `SignalRecord` type in `store.ts` and to the console
stream row (spec 02) only if trivial; otherwise the stream shows it from the
broadcast payload.

## Tests

- **Unit** (`page-user.test.ts`, mocked global fetch): empty summary → error;
  bad hint → error naming the four codes; 202 with triage → mapped result
  incl. `hint_agrees`; 429 → rate-limit error with retry seconds; fetch
  throws → unreachable error; fake timers / short timeout → timeout error.
- **Integration** (`integration.test.ts`, `vitest`, live server on an
  ephemeral port + real MCP client over stdio via the SDK): `page_user`
  `summary: "Stripe payment 504 timeout - prod checkout down"` → PASS 911
  with non-empty `pager_text`; then `GET /api/rules/:channel` is untouched
  and the signal is visible in the channel's SSE `init` snapshot. Skipped
  automatically when the MCP SDK stdio spawn is unavailable.
- **Server** (`apps/server/src/__tests__/`): POST returns `triage` object;
  `urgency_hint` stored and broadcast; invalid hint ignored.

## Failure modes

| Mode | Behaviour |
|---|---|
| Kiro launched without env | `page_user` returns the ConfigError text; agent can ask the operator for the URL |
| Server down | `Webhook unreachable` error; nothing claimed sent |
| Channel GC'd (6 h idle) | Server recreates the channel on POST (`getOrCreateChannel`); page still lands |
| Hint disagrees with engine | Both shown in the result; engine wins on the pager |
| Two agents paging at once | Per-IP 30/min limiter (REQ-18) applies; excess gets 429 with retry |
