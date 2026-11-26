# signal99-mcp

An MCP server bridge that lets Kiro agents page you through SIGNAL-99. Any HTTP client can page a user via the bridge.

## What it does

The `page_user` tool sends a summary to your SIGNAL-99 server for triage. The server decides whether it's urgent enough to wake you (911 / 404 / 200 / 001) or silent (DROP). Triage returns immediately in the tool result, and the pager decision appears on your console + hardware unit a moment later via SSE.

**Transport:** stdio (Kiro IDE workspace integration).

**Tool:** `page_user`
- `summary` (string, required) — event summary (plain language, one or two sentences).
- `urgency_hint` (string, optional) — advisory hint; one of `911`, `404`, `200`, `001`. The triage engine decides; the hint is stored and echoed but never overrides.
- `source` (string, optional) — where the page comes from, e.g. `ci-build`, `backup-job`. Defaults to `mcp`.

Returns the triage decision (`PASS` or `DROP`), urgency code, sanitized pager text (40 chars max), and reasoning.

## Setup

### 1. Build the MCP server

```bash
cd packages/mcp-server
npm install
npm run build
```

Output: `dist/index.js` (runnable via `node`).

### 2. Configure env vars

Export one of these before launching Kiro:

**Option A: Direct webhook URL**
```bash
export SIGNAL99_WEBHOOK_URL="http://localhost:8787/api/signal/demo"
```

**Option B: Server + channel (resolver joins them)**
```bash
export SIGNAL99_SERVER_URL="http://localhost:8787"
export SIGNAL99_CHANNEL="demo"
```

Both point to the same `/api/signal/:channelId` endpoint on your SIGNAL-99 server.

### 3. Register in `.kiro/settings/mcp.json`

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

No `env` block needed; the server inherits your process environment.

## Usage

### From Kiro agents

Add to your agent prompt:
> "When the task finishes, or if you hit a blocker that needs my judgment, use the `page_user` tool to notify me. Set `urgency_hint` to `911` for prod issues, `404` for blocked tasks, `200` for major milestones, or `001` for routine completions."

### Direct HTTP call (any client)

Page via curl:

```bash
curl -X POST http://localhost:8787/api/signal/demo \
  -H "Content-Type: application/json" \
  -d '{
    "source": "myapp",
    "content": "Stripe payment 504 timeout - prod checkout down",
    "urgency_hint": "911"
  }'
```

Response (202):
```json
{
  "id": "sig_...",
  "channelId": "demo",
  "queued": true,
  "triage": {
    "decision": "PASS",
    "urgency_code": "911",
    "pager_text": "STRIPE PAYMENT 504 TIMEOUT - PROD",
    "reason": "Local rule: 911.",
    "mode": "local-fallback"
  }
}
```

If triage drops the message:
```json
{
  "id": "sig_...",
  "channelId": "demo",
  "queued": true,
  "triage": {
    "decision": "DROP",
    "urgency_code": "001",
    "pager_text": "",
    "reason": "Not urgent; directive says drop chit-chat.",
    "mode": "local-fallback"
  }
}
```

## Environment variables

| Var | Required | Example | Notes |
|---|---|---|---|
| `SIGNAL99_WEBHOOK_URL` | Option A | `http://localhost:8787/api/signal/demo` | Full webhook URL to POST to. Takes precedence. |
| `SIGNAL99_SERVER_URL` | Option B | `http://localhost:8787` | Server base URL; must pair with `SIGNAL99_CHANNEL`. |
| `SIGNAL99_CHANNEL` | Option B | `demo` | Channel ID; must pair with `SIGNAL99_SERVER_URL`. |

If none are set, `page_user` returns: `signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.`

## Implementation notes

- **5-second timeout** on the webhook POST. Exceeding it returns `Webhook timed out after 5s. Page was not sent.`
- **Rate limiting** (30 signals/minute per IP on the server) is enforced by the server, not the bridge. Excess requests get HTTP 429 with retry-after.
- **No secrets in the bundle.** LLM API keys live only on the server in environment variables. The MCP bridge forwards urgency hints and content only; it never holds credentials.
- **Hard sanitizer** (server-side, non-negotiable) ensures pager text is always 40 chars, uppercase ASCII only, no emoji or control chars.

## Testing

```bash
npm test
```

Runs unit tests (mocked fetch) and integration tests (live server on ephemeral port, real MCP client over stdio). Integration tests are skipped if the MCP SDK is unavailable.
