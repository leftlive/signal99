# Steering — Architecture Guards

> Structural rules for the SIGNAL-99 codebase. Violations are bugs, not
> style preferences. Checked against commit `297f221`. File:line references
> point at that tree.

## Topology

- **One server process.** `apps/server` (Hono) serves the API and the built
  frontend assets (`index.ts`, static mount near the end of the file). The
  Vite dev server is dev-only.
- **Parts of the repository**:
  - `apps/server`: Exchange API, SSE, triage, page state.
  - `apps/web`: TX-01 console, standalone `/pager` receiver, Crew console,
    Showcase. All use the D1 pager shell.
  - `apps/mac`: native Swift receiver.
  - `crew-app`: Kiro Crew App (manifest `app.json`, backend, sidebar UI,
    desktop windows, the `signal99-pager-sender` Agent).
  - `packages/mcp-server`: MCP tools for operators and for the Crew Agent.
  - `packages/duty`: duty CLI (spec 04). No runtime dependencies.
  - `skills/signal99`: the only Skill source (launcher, installer, client
    profiles).
- **Network.** The server binds to `127.0.0.1` unless `HOST` is set
  (`index.ts:46`). In Crew mode (`SIGNAL99_CREW_APP=1`) the host is always
  `127.0.0.1`. Streaming must stay a long-lived SSE connection, so no
  serverless hosting for the stream path.
- **Deploy.** There is no hosted deployment. `AGENTS.md` lists deployment as
  undecided. Local runs use the loopback address. In Crew, the Crew gateway
  runs the backend declared in `crew-app/app.json` (`backend`).
- **Zero external database.** State is in memory plus a few small JSON files
  (see State & memory).

## State & memory

- Per channel: last **50** signal records in memory
  (`store.ts:8`, `storeSignal`). When the window is full, the oldest
  analyzed signal is evicted first. A signal still waiting for analysis is
  evicted only if none is analyzed (`store.ts:94-97`).
- Channels with **no activity for 6 hours are garbage-collected**, swept every
  10 minutes (`store.ts:9-10`). A channel with a live SSE client or a pending
  signal is kept (`store.ts:122`).
- A channel record holds: `channelId`, current shift directive (string),
  `active` flag, `signals[]` (max 50), `createdAt`, `lastActiveAt`, plus
  runtime-only fields: `clients` (live SSE subscribers) and `simulatorRuns`
  (rate-limit timestamps). A signal record holds `id`, `channelId`, `source`,
  `sender`, `content`, `receivedAt`, `triage`, and the optional
  `urgencyHint`, `link`, `dedupKey`, `demonstration` and `delivery`
  (`store.ts:12-26`).
- **Files written by the server.** All writes use a temp file and rename.
  The base path is the page state file: `SIGNAL99_STATE_FILE`, default
  `.signal99/pages.json`; in Crew mode `<crew data>/pages.json`, where
  `<crew data>` is `$KIROCREW_HOME/apps/signal99/data`
  (`index.ts:193-194`, `crew-app/runtime.mjs:10-18`). The directory is
  created with mode 700. Four files share that path as a prefix
  (`index.ts:195-199`):
  - `pages.json`: page records (ringing, acked, resolved), pending dedup
    keys, sound mute, operator presence and the last worker report
    (`pages.ts:305-354`). Persistence is always on. The comment at
    `pages.ts:3-4` still says "Optional persistence"; that comment is out
    of date.
  - `pages.json.rules`: shift directive and `active` flag per channel
    (`store.ts:48-66`). Rules survive a restart.
  - `pages.json.triage`: the bound triage client (`triage.ts:22-42`).
  - `pages.json.analysis`: queued jobs and the last 256 completed signals
    (`analysis-queue.ts:33-38, 203-204`, `configureQueue`).
- A restart still empties the in-memory signal window. Queued jobs and
  recently completed signals are reloaded from `pages.json.analysis`
  (`analysis-queue.ts:52-68`). The frontend re-reads its `channelId` from
  local storage and reconnects the stream.
- Page records: pending pages are never evicted. Resolved pages keep the
  newest 50 per channel (`pages.ts:43, 92-102`, `evict`).
- **Exception, duty state (spec 04).** The `signal99-duty` CLI keeps duty
  contracts, HMAC-chained ledgers (updated under a per-duty lock),
  baselines, evidence, the work lease (`active.json`), and the leased duty's
  workdir (`.signal99/active-work`, the only agent-writable duty path) as local files in
  `.signal99/` (git-ignored; `SIGNAL99_DUTY_DIR` moves it)
  (`packages/duty/src/store.ts:10, 45`, `cli.ts:230`). Its ledger key
  is in `~/.signal99/duty.key` (mode 600; `store.ts:167-171`). The server never writes these
  files. It only serves `evidence/<channelId>/<dutyId>/` read-only when
  `SIGNAL99_EVIDENCE_DIR` is set (`index.ts:342`). Duty state therefore
  survives a server restart.

## SSE (one-way pipe)

- `GET /api/stream/:channelId` is the **only** server→client channel.
  The client never polls.
- Events sent today: `init` (on connect: rules, recent signals, mode, pages,
  sound mute, liveness, health), `signal`, `page`, `rules`, `health`,
  `sound`, `liveness` and `heartbeat` (every 15 s, keeps proxies from
  closing the stream) (`index.ts:115-146, 241, 286`, `analysis-queue.ts:40-44`,
  `page-routes.ts:30-32, 79, 156, 174`).
- If the stream drops, the client reconnects with backoff (1 s → 2 s → 5 s,
  max 30 s). Reconnect replays `init` with the current snapshot.
- SSE is one-way: the pager never sends data upstream through the stream.
  Client→server traffic uses normal POST endpoints only.

## Secrets and triage

- **One triage client per server instance.** The instance binds Kiro
  (default), Claude Code or Codex CLI (`triage.ts:11-47`). The choice
  is stored in `pages.json.triage` and changes only by an explicit request
  (`POST /local/triage/client`, `POST /api/setup/triage-client` in Crew). The
  server never switches clients on its own. When the bound client is not
  ready, inbound signals stay queued as `pending` (`triage.ts:141-155`).
- **No third-party model API key.** Triage runs through the local CLI login
  of the bound client. Credentials never go to the web client, the Agent
  prompt or inbound sources. The Gemini path and the keyword fallback were
  removed in `4bd3abc`.
- **Kiro triage** runs the zero-tool Agent `signal99-triage`
  (`kiro-acp.ts:8-24`) with the user's own Kiro login (an isolated profile only when `SIGNAL99_KIRO_HOME` is set). Each event gets a new
  empty temp directory and a new ACP session (`kiro-acp.ts:44-52`). The
  timeout is 15 s (`kiro-acp.ts:79`).
- **Claude Code and Codex CLI triage** run as one single-turn request per
  event in a new temp directory with a restricted profile. Timeout 22 s
  (`cli-triage.ts:19`). Setup stays `restricted` until the tool-free
  configuration is verified (`triage.ts:58, 147-149`).
- **Output check.** The reply must be one JSON object with exactly
  `decision`, `urgency_code`, `pager_text`, `reason`
  (`triage.ts:47-52`). Prose or extra fields are rejected. A JSON block in a
  Markdown fence is accepted (`triage.ts:130-133`). Common secrets in the
  policy and event text are redacted before the prompt is built
  (`triage.ts:105-111, 120-126`).
- The Crew App backend accepts requests only with a valid Crew signed
  principal or the local connection token (`crew-setup.ts:42-76`,
  `crew-app/app.json` `backend.signedPrincipal`). It shares the queue, rules
  and triage constraints with the CLI path.

## API discipline

- All API routes under `/api/`. JSON in, JSON out (except the SSE stream).
  Other routes: `/local/*` (loopback only, token required), `/crew/receipt/…`,
  `/evidence/…`, `/pager`, `/showcase` and the static frontend.
- `POST /api/signal/:channelId` accepts `{source, sender?, content,
  urgency_hint?, link?, dedup_key?}` (`signal-ingest.ts:75-88`). `source` and
  `content` are required. `urgency_hint` is advisory for ordinary intake.
  `link` is an absolute http(s) URL and may point at `/evidence/` only under
  the same channel. `dedup_key` makes retries return the original signal.
  The server assigns `id` and timestamps before enqueuing analysis.
- Spec 05: presence and worker events need `Authorization: Bearer <operator token>`
  (`SIGNAL99_OPERATOR_TOKEN` from a controlled env, or a mode-600 regular file directly in the
  mode-700 real dir `~/.signal99`; explicit `SIGNAL99_OPERATOR_TOKEN_FILE` is accepted only there)
  (`operator-token.ts:5-9`); readers need only the channel id. In Crew
  mode the operator token is off (`index.ts:217`).
- Pages and presence: `GET /api/pages/:channelId`,
  `POST /api/pages/:channelId/:signalId/ack|resolve`,
  `POST /api/presence/:channelId` (operator heartbeat only),
  `POST /api/events/:channelId` (worker reports from the operator's hook),
  and `POST /evidence/:channelId/:dutyId/handled` (same-origin form; resolves
  that duty's pages only) (`page-routes.ts:111-174`, `evidence-route.ts:122`).
  Page state never changes duty state.
- Explicit pages: `POST /api/operator/page/:channelId` needs the operator
  token (`index.ts:164, 168-170`). In Crew mode, `/api/crew/*` takes the page
  (`POST /api/crew/page/…`) and the triage submission
  (`POST /api/crew/triage/…`), both behind the connection token
  (`crew-delivery.ts:39-46, 157, 232`). Approval Hooks post to
  `/local/approval/:channel/:source` (`approval-hooks.ts:11`).
- `GET /evidence/:channelId/:dutyId/[file]` (spec 04) is off unless
  `SIGNAL99_EVIDENCE_DIR` is set and is scoped to the duty's channel.
- Rate limit: **30 signals/minute per IP**, counted over
  `/api/signal` and `/api/operator/page` (`index.ts:51-52, 173`). The
  Chaos Simulator is capped at **2 full runs/minute per channel**
  (`store.ts:131-138`). Limits return HTTP 429 with a JSON body, never a
  dropped connection. The analysis queue permits 256 active jobs with 24
  per channel (`analysis-queue.ts:12-13, 28-31`). Jobs that used all 3
  attempts, or that were queued under another client, do not count as
  active. They sit in a retention allowance within a total cap of 512 jobs
  and 48 per channel (`analysis-queue.ts:14-15, 98-101`). Each job records
  the client it was queued under (`Job.client`, `analysis-queue.ts:8`).
  Every 10 s the server calls `recoverAnalysis()` (`index.ts:201-204`).
  When the same client is ready again it gives each exhausted job one more
  retry cycle (`job.recovered`, `analysis-queue.ts:110-148`). It marks jobs
  queued under another client as "Triage client changed · retry available".
  Those need an explicit retry (`retryJob`, `analysis-queue.ts:79-96`). A
  full queue returns `analysis_queue_full` with status 429
  (`signal-ingest.ts:144-146`). Verified by `analysis-recovery.test.ts`.
- Body size: 24 KB on `/api/signal`, `/api/operator/page` and `/api/rules`
  (`index.ts:92-93`).
- Ordinary intake returns HTTP 202 with a signal ID and pending analysis.
  SSE and `GET /api/signals/:channelId/:id` expose the decision and page state.
  The triage mode is one of `kiro`, `claude`, `codex`, `explicit`,
  `recorded`, or `pending` while analysis is not done (`triage.ts:54-56`).
  `recorded` marks a page restored from storage whose original mode is not
  one of the live ones (`pages.ts:328-333`).

## Crew app

- The Crew App backend runs only when `SIGNAL99_CREW_APP=1`. It checks the
  host header, mounts the setup, delivery and approval routes, and turns off
  CORS and the operator token (`index.ts:43-90`).
- Its chat Agent is Dead-Line Dan (`displayName`; technical ID
  `signal99-pager-sender`; `crew-app/agents/signal99-pager-sender.json:1-4, 29`).
  Dead-Line Dan submits events to the queue and sends explicit pages. It does
  not decide PASS or DROP; the zero-tool `signal99-triage` Agent does.
- It reaches the same `ingestSignal` path, queue, rules store and page store
  as the CLI deployment (`crew-delivery.ts`, `signal-ingest.ts`).
- Requests from the Crew UI carry a signed principal. The backend checks
  host, HMAC, a 60 s time window and a one-time request id
  (`crew-setup.ts:42-76`).

## Session watch (0.2.2)

- **Crew watch** (`apps/server/src/crew-watch.ts`): the backend reads the Crew session list every 2 minutes and on
  each push, and sends a session that starts waiting on the user to triage
  once per wait (source `crew-session`). It skips Dan's own chat, scheduled
  and app sessions, and ignored names. A page whose session leaves the list
  is kept. A PASS that arrives after the session stopped waiting is recorded
  with the note `WAIT_ENDED_NOTE` and creates no page (`setPageGate` in
  `analysis-queue.ts`).
- **CLI watch** (`apps/server/src/session-watch.ts`): hook
  events from Kiro, Claude Code and Codex sessions are deduplicated per wait.
  A wait the session itself resolves (a later prompt or turn) resolves its
  page as `logged`, and `setAnalysisDeliveryGuard` blocks a page for such a
  wait. Both gates apply in `processJob`; either one suppresses the page.
- **Dan's tools**: `start_shift`,
  `session_watch`, `coding_tool_hooks`, `get_webhook_info` and the existing
  rule, triage and page tools. Crew session tools only read. Dan does not
  decide PASS or DROP.

## Release, upgrade and public site

- **Packaging.** `scripts/package-onboarding.mjs` builds the runtime
  archive, the Skill archive with `release.json` and the Mac ZIPs. For a
  public release (a non-loopback asset base) it extracts the tracked tree
  of `git rev-parse HEAD` with `git archive`, runs `npm ci` and the
  workspace build there, and refuses to run without Mac apps for both
  `arm64` and `x86_64` (`package-onboarding.mjs:21, 38-47, 96-98`).
  It copies `.kiro/settings/mcp.json` only, not the whole settings
  directory (`package-onboarding.mjs:51`). It also builds the Crew package
  with the same `release.json` (`package-onboarding.mjs:103-107`). For the
  Mac app, `SIGNAL99_RELEASE_BUILD=1` requires a clean checkout and records
  the source revision (`apps/mac/build-app.sh:11-14, 44`). `.publishignore`
  lists files kept out of the public snapshot (`.publishignore:1-9`).
- **Upgrade.** `start.mjs upgrade-runtime` copies the old runtime's
  `.signal99` directory (including duty evidence) into the new runtime
  before the swap (`skills/signal99/scripts/start.mjs:317-326`). When the
  old backup directory exists after an interrupted upgrade, it writes the
  receipt if the new runtime is already in place, or restores the backup
  and retries (`start.mjs:360-376`). The evidence directory is still under
  the runtime (`start.mjs:67`); it survives because it is copied.
- **Public Showcase.** The public site runs the offline demonstration. The
  Strategy Lab goes live only when the page is served from `127.0.0.1`,
  `localhost` or `[::1]` and the local Exchange is ready
  (`apps/web/src/components/ShowcaseStrategyLab.tsx:34-37`). Its ACK and
  LOG buttons then call the real page routes (`ShowcaseStrategyLab.tsx:137-141`).
  This is client-side gating. The server does not limit a channel to its
  owner, so an Exchange must not be proxied to a public site
  (`docs/onboarding-contributors.md`, release section).
- **Language.** User-visible text in `apps/web/src`, `apps/mac/Sources`,
  `crew-app/exchange.jsx`, the Agent file and the server messages is
  English. In Crew mode the triage prompt asks for the reason in English
  (`apps/server/src/triage.ts:125`). Remaining Chinese is in `README.md`,
  `skills/signal99/SKILL.md` (lines 3, 52-58) and shift-name synonyms the
  server accepts as input (`apps/server/src/crew-delivery.ts:22-31`).

## Code rules

- TypeScript strict mode in both apps. No `any` in the triage/sanitizer path.
- The sanitizer (telegram ≤40 chars including the code, so text ≤36) is a **pure function with unit tests** — it must be
  testable without a server, a network, or an LLM.
- No `console.log` of message contents in production paths (signal content
  may contain secrets pasted by users; logs keep ids + decisions only).
- Monorepo workspaces: `apps/web`, `apps/server`, `packages/mcp-server`,
  `packages/duty`. `apps/mac` (Swift Package, no `package.json`) and
  `crew-app` (outside the `apps/*` and `packages/*` globs) are built by their
  own scripts (`apps/mac/build-app.sh`, `npm run build:crew`), not as npm
  workspaces. Shared protocol types
  (telegram, triage result) live in `apps/server/src`.
