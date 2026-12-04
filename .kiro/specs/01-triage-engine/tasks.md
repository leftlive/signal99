# Spec 01 — Triage Engine: Tasks

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the LLM provider task, the local keyword fallback task and the fallback-mode surfacing task stay ticked as a record of Day 2-3. That code no longer exists.

> Historical sprint record. Current inbound triage uses the restricted Kiro Agent and persistent queue described in the repository README.

> Traceability: every task cites the requirement(s) it satisfies.
> Day 1 checks only the skeleton items; the rest land Day 2–3.

## Day 1 — Skeleton (2026-11-26)

- [x] Set up Hono + TypeScript server skeleton (`apps/server`) — _REQ-20_
- [x] Implement `GET /api/health` returning status/mode/uptime/channels/version — _REQ-20_
- [x] Implement in-memory channel store: `Map<channelId, ChannelState>`,
      max 50 signals per channel, default directive — _REQ-01, REQ-02, REQ-03, REQ-13_
- [x] Implement `GET /api/stream/:channelId` SSE: `init` on connect
      (rules + snapshot) + `heartbeat` every 15 s — _REQ-05, REQ-07_
- [x] Implement `POST /api/signal/:channelId`: validate body, store,
      broadcast raw `signal` event to channel SSE clients with triage
      stub `{decision: "PASS", urgency_code: "001", triage: "pending-stub"}` — _REQ-01, REQ-06_
- [x] Implement `GET` / `POST /api/rules/:channelId` (in-memory) — _REQ-13, REQ-14_
- [x] Wire web dev console to SSE: connection status + raw signal list
      + test-signal button — _REQ-05, REQ-06_
- [x] Verify with curl: health, signal ingest, SSE event delivery, rules
      round-trip; record in `DAY1-VERIFICATION.md` — _REQ-20_

## Day 2–3 — Triage core (2026-11-27 → 11-28)

- [x] Implement the hard sanitizer as a pure function
      (`sanitizePagerText`) + unit tests (uppercase, strip, truncate,
      empty → DROP) — _REQ-11, REQ-12_
- [x] Pick LLM provider (Nova Lite / Haiku / Gemini Flash) by latency +
      cost; wire server env key; structured JSON output — _REQ-08, REQ-09_
- [x] Implement LLM triage call with 4 s timeout + Zod schema validation
      (malformed → fallback) — _REQ-08, REQ-09, REQ-10_
- [x] Implement the local keyword + weighted-rules fallback engine
      (911/404/200 sets, tie-break by urgency) — _REQ-15, REQ-16_
- [x] Surface fallback mode in health + SSE `init` + console
      `LOCAL FALLBACK` indicator — _REQ-17, REQ-20_
- [x] Implement per-IP rate limit: 30 signals/min, HTTP 429 JSON body — _REQ-18_
- [x] Implement channel GC sweep (6 h idle, every 10 min) — _REQ-04_
- [x] Replace the Day 1 triage stub with the real pipeline (LLM → validate
      → sanitize → broadcast) — _REQ-06, REQ-08, REQ-11_
- [x] Write the 15-case triage eval script (fatal alerts: zero misses;
      noise interception > 85%) + hook it to prompt/rule saves — _REQ-08, REQ-15_
- [x] End-to-end test: webhook → triage → SSE → console Noise Graveyard
      shows DROP/PASS with one-line reasons — _REQ-06, REQ-08_
