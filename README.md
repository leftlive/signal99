# SIGNAL-99 — The 1990s Pager Protocol, Resurrected as an AI Focus Firewall

> 复活 90 年代「人工寻呼台 + 单向 BP 机」协议，用 AI 接线员过滤 98% 的数字噪音，
> 只把真正要命的紧急事件压缩成 40 字符电文，发送到桌面角落的一块单向电子寻呼屏上。
>
> *Silence everything; let only the 2% that matters beep through.*

**Kiroween 2026 — Resurrection track.** 8-day sprint: 2026-11-26 → 2026-12-04
(Submission deadline: Dec 4, 2026 14:00 PT = Dec 5, 2026 06:00 +08.)

## What it is

- **The Pager Unit** — a one-way desktop pager (Document PiP pinned mini-window).
  40-character all-caps telegrams only. Zero-Reply: ACK / SNOOZE / LOG, no reply box.
- **The Switchboard Console** — an AI operator that triages every incoming message
  against your natural-language shift directive, drops the noise into a graveyard,
  and pages only what truly matters.
- **signal99-mcp** — an MCP server so Kiro itself can page you when a long task
  finishes or blocks on a decision (`page_user`).

Four urgency codes: `911` fatal / must interrupt now · `404` blocked, needs a human ·
`200` milestone reached · `001` high-priority human page.

## Monorepo

```
apps/
  web/        React + TypeScript + Vite + Tailwind — Switchboard Console + Pager Unit
  server/     Node.js + Hono + TypeScript — SSE stream, webhook ingestion, triage API
packages/
  mcp-server/ signal99-mcp — page_user tool for Kiro (stub on Day 1, built Day 6)
.kiro/
  specs/      Spec-driven development (requirements → design → tasks)
  steering/   Project constraints: design system, pager protocol, architecture guards
  hooks/      Automation hooks (Day 2–3+)
```

## Day 1 status (2026-11-26)

- [x] Monorepo skeleton, root README / LICENSE / .gitignore
- [x] `.kiro/steering/` — design-system, pager-protocol, architecture-guards
- [x] `.kiro/specs/01-triage-engine/` — requirements, design, tasks
- [x] Server skeleton live: `GET /api/health`, `GET /api/stream/:channelId` (SSE:
      `init` on connect + `heartbeat` every 15 s), `POST /api/signal/:channelId`
      (ingest → in-memory store → SSE broadcast, triage marked `pending-stub`),
      `GET`/`POST /api/rules/:channelId` (in-memory, one default directive)
- [x] Web skeleton live: SSE connection status + raw signal stream (JSON list),
      minimal Pager Unit placeholder, "send test signal" button
- [ ] LLM triage (Day 2–3), Chaos Simulator (Day 6), MCP server (Day 6),
      pager visuals / Web Audio / PiP (Day 4–5), public deploy (Day 7)

See [`DAY1-VERIFICATION.md`](DAY1-VERIFICATION.md) for the Day 1 verification log.

## Run locally (Day 1)

```sh
# server (port 8787)
cd apps/server && npm install && npm run dev

# web (port 5173, proxies /api → localhost:8787)
cd apps/web && npm install && npm run dev
```

No API keys needed on Day 1. No LLM calls. Nothing deployed.

## Kiro operator + duty handoff (spec 04)

- `.kiro/agents/signal99-operator.json` and `signal99-worker.json`: a Kiro CLI v3 operator
  that dispatches child sessions, reruns a failed check only if you delegated it, and pages
  through `page_user` (one `200` when evidence is complete, one `404` when it needs you).
- `.kiro/skills/signal99-duty-handoff/`: asks which sources to watch, when to page, and what
  may be done on your behalf, then prints the one `init` command that grants exactly that.
- `packages/duty`: the duty CLI that seals the contract, runs checks, plans pages, and writes
  the evidence page that the telegram links to. ACK means "seen"; you still accept.

Spec: `.kiro/specs/04-operator-handoff/`. Verification: [`SPEC04-VERIFICATION.md`](SPEC04-VERIFICATION.md).

## Trust and resume (Spec 05)

The pager can persist acknowledgement state, track operator freshness, and reopen a duty's acceptance card. The same release adds a development regression hook for Kiro spec tasks and development turns. See the [verification summary](SPEC05-VERIFICATION.md), [browser and operator replay](docs/spec05-demo/README.md), and [development hook guide](docs/dev-hooks.md).

## License

MIT — see [LICENSE](LICENSE).
