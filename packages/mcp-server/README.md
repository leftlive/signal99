# signal99-mcp

An MCP server bridge that lets Kiro agents page you through SIGNAL-99. Any HTTP client can page a user via the bridge.

## What it does

The `page_user` tool sends a summary to your SIGNAL-99 server for triage. Kiro applies the channel directive and decides whether to send a page (911 / 404 / 200 / 001) or drop an event. The ordinary tool result acknowledges intake and returns a signal ID. The console follows the subsequent decision via SSE and the receiver shows delivered pages.

**Transport:** stdio (Kiro IDE workspace integration).

**Tool:** `page_user`
- `summary` (string, required) — event summary (plain language, one or two sentences).
- `urgency_hint` (string, optional) — advisory hint; one of `911`, `404`, `200`, `001`. Ordinary intake stores and echoes the hint. An authenticated local operator uses the hint as the explicit telegram code.
- `source` (string, optional) — where the page comes from, e.g. `ci-build`, `backup-job`. Defaults to `mcp`.

Ordinary intake returns `PENDING` before analysis. An authenticated local operator delivering a specific telegram receives `PASS` with its code and text. A complete telegram is at most 40 characters.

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

Submit a webhook event via curl:

```bash
curl -X POST http://localhost:8787/api/signal/demo \
  -H "Content-Type: application/json" \
  -d '{
    "source": "myapp",
    "content": "Stripe payment 504 timeout - prod checkout down",
    "urgency_hint": "911"
  }'
```

Receipt (202):

```json
{
  "id": "sig_...",
  "channelId": "demo",
  "queued": true,
  "triage": {
    "decision": "PENDING",
    "urgency_code": "",
    "pager_text": "",
    "reason": "Received · waiting for Kiro",
    "mode": "pending"
  }
}
```

The console and `GET /api/signals/demo/<id>` report the eventual `PASS` or
`DROP` and page state. If Kiro is unavailable, the pending decision includes
the failure and retry state.

## Optional fields (spec 04)

`page_user` and `POST /api/signal/:channelId` accept two optional fields.
Both fields are optional for new and existing callers.

| Field | Format | Effect |
|---|---|---|
| `link` | absolute `http(s)` URL, at most 2048 chars | Stored beside the telegram and sent in the SSE `signal` event. The pager LCD becomes a link to it. The pager text and the 40-char sanitizer do not change. Other schemes get `400`. |
| `dedup_key` | `[A-Za-z0-9._:-]{1,128}` | When the channel already holds a signal with this key (or one is still being triaged), the server returns `202` with the original `id` and `triage`, `queued: false`, `duplicate: true`, and does not broadcast again. Use it for retries. |

```sh
curl -s -X POST http://localhost:8787/api/signal/demo \
  -H 'content-type: application/json' \
  -d '{"source":"ci","content":"Build green - deploy pipeline complete","link":"https://ci.example.com/runs/42","dedup_key":"ci:run-42"}'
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
