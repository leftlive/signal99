# Spec 01 — Triage Engine: Requirements

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the LLM provider and fallback engine (REQ-15 to REQ-17), the `mode` values `llm` and `local-fallback` (REQ-20 health field), and the `LOCAL FALLBACK` indicator. Health `mode` is now the bound client (`kiro`, `claude`, `codex`) or `pending`.

> The AI operator. Takes raw incoming messages, judges them against the
> operator's natural-language shift directive, and returns a PASS/DROP
> decision plus a 40-character telegram. This spec covers the backend
> triage path end to end: ingestion → LLM (or fallback) → hard sanitizer →
> SSE broadcast.

## Glossary

- **Signal**: one incoming message `{source, sender?, content}`.
- **Shift directive**: the operator's natural-language on-duty instruction
  for a channel (see `steering/pager-protocol.md`).
- **Triage result**: `{decision: PASS|DROP, urgency_code, pager_text, reason}`.
- **Telegram**: the final paged text `911 <UPPERCASE TEXT>`, at most 40 characters including the code.

## Requirements

### Ingestion & channels

- **REQ-01**: WHEN a client POSTs to `/api/signal/:channelId` with a JSON body
  `{source: string, sender?: string, content: string}`, THE SYSTEM SHALL
  accept it, assign a server-side `id` and `receivedAt` timestamp, and store
  it in the channel's in-memory record.
- **REQ-02**: WHEN a signal arrives for a `channelId` that does not exist,
  THE SYSTEM SHALL create the channel on the fly with the default shift
  directive (see REQ-12).
- **REQ-03**: WHEN a channel already holds 50 signal records, THE SYSTEM
  SHALL evict the oldest record before storing the new one.
- **REQ-04**: WHEN a channel has had no activity for 6 hours, THE SYSTEM
  SHALL garbage-collect it (a background sweep at least every 10 minutes).

### SSE stream

- **REQ-05**: WHEN a client connects to `GET /api/stream/:channelId`, THE
  SYSTEM SHALL immediately send an `init` event containing the channel's
  current rules and the recent signal snapshot (up to the last 50).
- **REQ-06**: WHEN a new signal is triaged for a channel, THE SYSTEM SHALL
  broadcast it as a `signal` SSE event to all connected clients of that
  channel within 1 second of the triage completing.
- **REQ-07**: THE SYSTEM SHALL send a `heartbeat` SSE event at least every
  15 seconds on every open stream, so proxies do not close idle connections.

### LLM structured triage

- **REQ-08**: WHEN triaging a signal, THE SYSTEM SHALL call the configured
  LLM with the channel's shift directive + the signal content, and require
  a structured JSON response of exactly:
  `{decision: "PASS"|"DROP", urgency_code: "911"|"404"|"200"|"001",
  pager_text: string, reason: string}`.
  `reason` SHALL be one sentence explaining the call.
- **REQ-09**: THE SYSTEM SHALL complete a single triage (LLM round-trip) in
  400–800 ms under normal conditions. The LLM call SHALL have a hard
  timeout of 4 seconds.
- **REQ-10**: WHEN the LLM returns malformed JSON, a missing field, or an
  out-of-range value, THE SYSTEM SHALL treat the call as failed and invoke
  the fallback engine (REQ-14) instead of paging unvalidated output.

### 40-character hard sanitizer

- **REQ-11**: WHEN a triage returns PASS, THE SYSTEM SHALL pass `pager_text`
  through the hard sanitizer before broadcast: uppercase, strip all
  characters outside `[A-Z0-9 \-/:().]`, collapse whitespace, hard-truncate
  to 36 characters (prefer cutting at the last space within 36 chars), so
  the whole telegram `<CODE> <TEXT>` is at most 40 characters (amended by
  spec 04 review; steering `pager-protocol`).
  The sanitizer is a pure function with unit tests (see steering).
- **REQ-12**: WHEN the sanitized text is empty, THE SYSTEM SHALL convert the
  decision to DROP with reason `empty-after-sanitize` and never broadcast
  a blank telegram.

### Shift directives (rules)

- **REQ-13**: WHEN a client GETs `/api/rules/:channelId`, THE SYSTEM SHALL
  return the channel's current directive and `active` flag; a new channel
  SHALL return the default directive:
  > "Page only: production outages, payment failures, security incidents,
  > or blocked tasks waiting on a human decision. Drop everything else:
  > chit-chat, marketing, routine notifications, and status updates."
- **REQ-14**: WHEN a client POSTs to `/api/rules/:channelId` with
  `{directive: string, active?: boolean}`, THE SYSTEM SHALL store it and
  include it in the next `init` event for that channel.

### Fallback engine (graceful degradation)

- **REQ-15**: WHEN the LLM call times out (>4 s), returns HTTP 429, fails
  with a 5xx, or no LLM key is configured, THE SYSTEM SHALL switch to the
  local keyword + weighted-rules engine for that signal and mark the
  response `mode: "local-fallback"`.
- **REQ-16**: THE LOCAL fallback engine SHALL apply deterministic rules:
  fatal keywords (e.g. `500`, `504`, `down`, `outage`, `payment failed`,
  `breach`) → PASS 911; blocked keywords (e.g. `waiting`, `approval`,
  `blocked`, `needs you`) → PASS 404; completion keywords (e.g. `done`,
  `success`, `deployed`, `green`) → PASS 200; everything else → DROP.
  The fallback SHALL also produce an uppercase telegram (≤36-char text, ≤40 incl. code) from the
  signal content by the same sanitizer.
- **REQ-17**: WHEN the fallback engine is active, THE SYSTEM SHALL surface
  it (health endpoint `mode` field and a `LOCAL FALLBACK` indicator the
  console can render) so the demo never silently degrades.

### Rate limiting

- **REQ-18**: WHEN one IP sends more than 30 signals per minute to
  `/api/signal/*`, THE SYSTEM SHALL reject further requests with HTTP 429
  and a JSON error body until the window resets.
- **REQ-19**: WHEN the Chaos Simulator runs more than 2 full runs per minute
  for one channel, THE SYSTEM SHALL reject the run with HTTP 429.
  (Simulator endpoint itself is Day 2–3; the limit is specified here.)

### Health & observability

- **REQ-20**: WHEN a client GETs `/api/health`, THE SYSTEM SHALL return
  `{status: "ok", mode: "llm"|"local-fallback", uptimeSec, channels, version}`.
  `mode` reflects whether an LLM key is configured and reachable.
- **REQ-21**: THE SYSTEM SHALL log only signal ids, decisions, and timings —
  never full signal content — on the server.

## Non-goals (this spec)

- The Pager Unit visuals, Web Audio beeps, and Document PiP window
  (spec 02-pager-ui-audio).
- The Chaos Simulator script content and the MCP server
  (spec 03-mcp-webhook-bridge).
- Multi-instance state, persistence, auth, or user accounts (explicitly v1
  out of scope: single instance, in-memory, no auth).
