# Spec 03 — MCP + Webhook Bridge: Tasks

> Day 6 implementation order. Each task: implement, `tsc` clean, verify,
> commit as `Day 6: <what> (Kiro CLI, REQ-xx)`. No task changes steering or
> spec 01/02 requirements. The MCP server never bypasses triage: every page
> goes through `POST /api/signal` and the hard sanitizer.

## Tasks

- [x] 1. Scaffold the MCP server package (`packages/mcp-server`): add the
      MCP TypeScript SDK dependency, `tsconfig.json` (strict, outDir `dist`),
      `src/index.ts` stdio bootstrap that registers one tool and logs to
      stderr only. `npm run build` produces `dist/index.js`; `node
      dist/index.js` starts without env vars (it must fail only when a tool
      is actually called without config).
      — _REQ-48, REQ-58, REQ-62_
- [x] 2. Config resolution (`src/config.ts` + `src/errors.ts`): implement
      `resolveWebhookUrl()` per the design order (full URL, then server +
      channel, else ConfigError with the exact plain-language message).
      Unit-test all three branches.
      — _REQ-50_
- [x] 3. `page_user` tool definition (`src/page-user.ts`): Zod input schema
      (`summary` required non-empty, `urgency_hint` enum, `source` default
      `"mcp"`), tool description stating triage decides and the hint is
      advisory. Validation failures return tool errors naming the field and
      the four valid codes, before any network call.
      — _REQ-49, REQ-53_
- [x] 4. Webhook POST client (`src/webhook.ts`): POST
      `{source, content, sender: "mcp:page_user"}` with a 5 s
      AbortController timeout; map fetch/429/400/5xx/timeout to the error
      table in the design doc; on 202 map the `triage` object into the tool
      result shape (decision, urgency_code, pager_text, reason, mode, hint,
      hint_agrees, signal_id, channel).
      — _REQ-51, REQ-54, REQ-56_
- [x] 5. Server change — echo triage in the webhook 202 (`apps/server`):
      return `{id, channelId, queued: true, triage: outcome}` from
      `POST /api/signal/:channelId`; accept optional `urgency_hint` in the
      body, store it on the signal record, include it in the broadcast;
      invalid hints are ignored, never a 400. Add server tests for the echo
      and the hint handling. SSE shapes unchanged.
      — _REQ-52, REQ-55_
- [x] 6. Register the server (`.kiro/settings/mcp.json`): `signal99-mcp`
      with command `node`, args `packages/mcp-server/dist/index.js`,
      `disabled: false`. No `env` block, no URL, no channel id in the file.
      Verify Kiro lists the tool for this workspace (`.kiro/settings/mcp.json`
      is read on launch; record the check).
      — _REQ-57_
- [x] 7. Unit tests (`src/__tests__/page-user.test.ts`, mocked fetch):
      validation errors, 202 mapping incl. `hint_agrees` true/false,
      429 with retry seconds, unreachable, timeout. All green via vitest.
      — _REQ-60_
- [x] 8. Integration test (live server + real MCP stdio client): start the
      server on an ephemeral port, call `page_user` with the Stripe 504
      summary, assert PASS 911 with non-empty `pager_text` and the signal
      visible in the channel snapshot. Skip cleanly when stdio spawn is
      unavailable.
      — _REQ-61_
- [x] 9. Docs + end-to-end verification: rewrite
      `packages/mcp-server/README.md` (setup, env vars, `curl` webhook
      example, the "any HTTP client can page" statement, no Slack/Gmail
      claims); run the full loop once by hand (agent → `page_user` → pager
      shows 911, DROP case stays silent); record results in
      `DAY6-VERIFICATION.md`.
      — _REQ-59_
