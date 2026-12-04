# Spec 01 — Triage Engine: Design

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the Gemini Flash provider choice, the 4 s timeout and key-missing rows of the failure table, the deterministic fallback engine, and the `mode: "llm" | "local-fallback"` values in the examples. A failed or invalid reply now leaves the signal `pending` for retry; it is not re-decided by rules.

> Historical sprint record. Current inbound triage uses the restricted Kiro Agent and persistent queue described in the repository README.

## Data flow (one-way pipe)

```
Webhook / MCP / Simulator / Web client
        │  POST /api/signal/:channelId  {source, sender?, content}
        ▼
┌──────────────┐   store in channel Map (max 50, 6h GC)   ┌─────────────┐
│  Hono server │ ──▶ Triage ──▶ Sanitizer ──▶ Broadcast │  SSE clients │
└──────────────┘                                          └─────────────┘
        │                                                        ▲
        │  GET /api/stream/:channelId  (init/signal/heartbeat)  │
        │  GET+POST /api/rules/:channelId (shift directive)     │
        │  GET /api/health (mode, uptime, channels)             │
```

Triage itself is a two-stage pipeline:

```
signal + directive ──▶ LLM (structured JSON, 4s timeout) ──▶ validate schema
                                                              │ fail?
                                                              ▼
                                              local keyword rules engine
                                                              │
                                                              ▼
                                        hard sanitizer (pure function)
                                                              │
                                                              ▼
                                        SSE broadcast {signal, triage, mode}
```

No stage after the LLM can let unvalidated text reach the pager: the
sanitizer runs on **every** PASS, LLM or fallback.

## API contract

### `GET /api/health`

```json
{ "status": "ok", "mode": "llm" | "local-fallback",
  "uptimeSec": 1234, "channels": 3, "version": "0.1.0" }
```

### `GET /api/stream/:channelId` — SSE

Events (each `data:` is JSON):

- `init` — sent on connect:
  ```json
  { "type": "init", "channelId": "demo",
    "rules": { "directive": "...", "active": true },
    "signals": [ /* last ≤50 triaged/raw records */ ],
    "mode": "llm" | "local-fallback" }
  ```
- `signal` — one per triaged signal:
  ```json
  { "type": "signal",
    "signal": { "id": "sig_...", "channelId": "demo", "source": "slack",
                "sender": "stripe-bot", "content": "Stripe webhook 504...",
                "receivedAt": "2026-11-26T13:00:00.000Z" },
    "triage": { "decision": "PASS", "urgency_code": "911",
                "pager_text": "STRIPE WEBHOOK 504 TIMEOUT - CHECK PROD",
                "reason": "Production payment path failing." },
    "mode": "llm" | "local-fallback" }
  ```
- `heartbeat` — every 15 s: `{ "type": "heartbeat", "at": "<ISO>" }`.

Day 1 stub: `triage` is `{ "decision": "PASS", "urgency_code": "001",
"pager_text": "<RAW CONTENT, UNSANITIZED — STUB>", "reason": "Day 1 stub:
no LLM wired yet.", "triage": "pending-stub" }` and the broadcast is the
raw signal. Day 2–3 replaces the stub with the real pipeline; the event
shape does not change.

### `POST /api/signal/:channelId`

Request: `{ "source": string, "sender"?: string, "content": string }`.
Response `202`: `{ "id": "sig_...", "channelId": "demo", "queued": true }`.
Validation failures → `400` JSON error. Rate-limited → `429`.

### `GET /api/rules/:channelId`

Response: `{ "channelId": "demo",
"rules": { "directive": "<current>", "active": true } }`.
Unknown channel → creates it with the default directive and returns that.

### `POST /api/rules/:channelId`

Request: `{ "directive": string, "active"?: boolean }`.
Response: the stored rules object. Empty directive → `400`.

### `POST /api/simulate/:channelId` — Day 2–3

Injects the 15-message Chaos script into the triage pipeline at realistic
intervals. Rate limit: 2 full runs/minute/channel (REQ-19).

## Triage output schema (LLM contract)

```json
{
  "decision": "PASS",
  "urgency_code": "911",
  "pager_text": "STRIPE WEBHOOK 504 TIMEOUT - CHECK PROD",
  "reason": "Production payment path failing."
}
```

- `decision`: `"PASS"` | `"DROP"` (required).
- `urgency_code`: `"911"` | `"404"` | `"200"` | `"001"` (required when PASS;
  ignored when DROP).
- `pager_text`: ≤36 chars (telegram ≤40 incl. code), uppercase ASCII (LLM is instructed to comply;
  the server sanitizer enforces it regardless).
- `reason`: one sentence (required, shown in the Noise Graveyard).

Validation (Zod, Day 2–3): wrong type, unknown enum, or missing field →
call failed → fallback engine. Never trust the model output structurally.

## LLM selection

Candidates (pick one at Day 2, by latency + cost; all support structured
JSON output):

| Model | Why |
|---|---|
| Amazon Bedrock Nova Lite | Cheap, fast, fits the 400–800 ms budget |
| Claude Haiku | Strong instruction following for the JSON schema |
| Gemini Flash | Fast, generous free tier |

System prompt skeleton (Day 2): role = "1990s paging-desk operator",
input = shift directive + signal, output = the JSON schema above, plus
"if unsure, DROP — a false page is worse than a missed page" (bias to
silence, matching the product's premise).

## Fallback engine (deterministic)

Keyword sets with weights (Day 2–3, specified here so the hook eval can
test against them):

- **911** (weight 3): `500`, `504`, `down`, `outage`, `payment failed`,
  `breach`, `critical`, `sev1`, `prod` + `error`.
- **404** (weight 2): `waiting`, `approval`, `blocked`, `needs you`,
  `stuck`, `permission`, `confirm`.
- **200** (weight 1): `done`, `success`, `deployed`, `green`, `complete`,
  `finished`.
- Highest-weight match wins; ties prefer the more urgent code
  (911 > 404 > 200); no match → DROP.
- Telegram: first 36 chars of the sanitized content (same sanitizer), so `<CODE> <TEXT>` ≤ 40.

## Rate limiting

- In-memory per-IP sliding window: 30 requests / 60 s on
  `POST /api/signal/*`. Counted before triage (cheap rejections).
- Simulator: 2 runs / 60 s per channel.
- 429 body: `{ "error": "rate_limited", "retryAfterSec": n }`.

## State model (in-memory)

```ts
type ChannelState = {
  channelId: string;
  directive: string;          // current shift directive
  active: boolean;            // triage on/off
  signals: TriagedSignal[];   // max 50, oldest evicted
  clients: Set<SSEClient>;    // live stream subscribers
  createdAt: number;
  lastActiveAt: number;       // GC after 6 h idle
};
```

GC sweep: every 10 min, drop channels with `now - lastActiveAt > 6h`
and no live clients.

## Failure modes

| Failure | Behavior |
|---|---|
| LLM timeout > 4 s | Fallback engine, `mode: "local-fallback"` on that signal |
| LLM 429 / 5xx | Fallback engine, same marking |
| No LLM key configured | All triage via fallback; `mode: "local-fallback"` in health |
| Malformed LLM JSON | Treated as LLM failure → fallback |
| SSE client disconnect | Remove from set; channel survives while others connected |
| Server restart | All state lost (v1 accepted); clients reconnect and re-init |
