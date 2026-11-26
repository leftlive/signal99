# Spec 01 — Triage Engine: Tasks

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

- [ ] Implement the hard sanitizer as a pure function
      (`sanitizePagerText`) + unit tests (uppercase, strip, truncate,
      empty → DROP) — _REQ-11, REQ-12_
- [ ] Pick LLM provider (Nova Lite / Haiku / Gemini Flash) by latency +
      cost; wire server env key; structured JSON output — _REQ-08, REQ-09_
- [ ] Implement LLM triage call with 4 s timeout + Zod schema validation
      (malformed → fallback) — _REQ-08, REQ-09, REQ-10_
- [ ] Implement the local keyword + weighted-rules fallback engine
      (911/404/200 sets, tie-break by urgency) — _REQ-15, REQ-16_
- [ ] Surface fallback mode in health + SSE `init` + console
      `LOCAL FALLBACK` indicator — _REQ-17, REQ-20_
- [ ] Implement per-IP rate limit: 30 signals/min, HTTP 429 JSON body — _REQ-18_
- [ ] Implement channel GC sweep (6 h idle, every 10 min) — _REQ-04_
- [ ] Replace the Day 1 triage stub with the real pipeline (LLM → validate
      → sanitize → broadcast) — _REQ-06, REQ-08, REQ-11_
- [ ] Write the 15-case triage eval script (fatal alerts: zero misses;
      noise interception > 85%) + hook it to prompt/rule saves — _REQ-08, REQ-15_
- [ ] End-to-end test: webhook → triage → SSE → console Noise Graveyard
      shows DROP/PASS with one-line reasons — _REQ-06, REQ-08_
