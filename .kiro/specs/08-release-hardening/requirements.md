# Spec 08 — Release Hardening: Requirements

> Requirements for the SIGNAL-99 0.2.1 release. P1 and P2 refer to
> pre-release review findings. T references refer to the product baseline
> in [steering](../../steering/product-baseline.md). REQ numbering continues
> from spec 07. See [tasks](tasks.md) for completion and verification scope.

## Baseline (already shipped in 0.2.1)

Not requirements and not tasks. The 0.2.1 candidate has the restricted
triage client binding (Kiro default, Claude Code or Codex CLI on explicit
choice), the persistent analysis queue, the shared D1 pager shell, the Crew
sidebar with a first-use check that sends two ordinary events to
`signal99-triage`, the approval Hooks that post a fixed `404`, and the macOS
receiver with Dan. Real Crew natural-language chat, listening by ear,
pointer pass-through over a wallpaper, authenticated Claude Code and Codex
decisions, and native approval events remain outside recorded verification.

## Glossary

- **Release asset**: a file a user downloads to install: the Crew package,
  the Skill archive with `release.json`, the runtime archive and the macOS
  receiver ZIP.
- **Integrated package**: the assets built from the integrated candidate,
  staged together in a release output directory
  worktree.
- **Ring reservation**: the short server-side hold that lets one receiver
  play the beep for one page (`apps/server/src/pages.ts`, `reserveRing`).
- **Exhausted job**: an analysis job that used its 3 attempts
  (`MAX_ATTEMPTS`, `apps/server/src/analysis-queue.ts:16`) and waits for a
  retry.

## Requirements

### A — Release assets (P1-1, P2-1)

- **REQ-146**: THE release build SHALL produce the Crew package, the Skill
  archive with `release.json`, the runtime archive and a macOS receiver ZIP
  covering both `arm64` and `x86_64`, all from one tracked commit, and SHALL
  list them in one manifest. THE final assets SHALL be built from the final
  merge commit, not from an earlier candidate commit. *(P1-1)*
- **REQ-147**: A Skill without `release.json` SHALL refuse to start on a
  fresh instance and SHALL say to install it from a release bundle. The
  release Skill archive SHALL carry `release.json`. *(P1-1)*
- **REQ-148**: THE Crew package SHALL carry the same `release.json`, so the
  Crew "install Mac receiver" action finds an asset for the host
  architecture. *(P1-1)*
- **REQ-149**: THE install entry points in `README.md`, `README.en.md` and
  the Showcase install card SHALL point at the project's release page and
  SHALL state the Kiro Crew minimum version that `crew-app/app.json`
  declares (0.14.1). *(P1-1, P2-4)*
- **REQ-150**: THE public-release packaging SHALL build the runtime, Web and
  Crew bytes from the tracked tree of the commit it records in the manifest,
  so uncommitted or untracked files cannot enter the archives. THE Mac
  release build SHALL require a clean checkout and record the source
  revision in the app. *(P2-1)*
- **REQ-151**: THE packaging input list SHALL NOT include developer-local
  settings (for example `.kiro/settings/cli.json`). Only
  `.kiro/settings/mcp.json` and the public agent, steering and skill files
  are included. THE built archives SHALL be listed and checked for local
  paths and local settings before publishing. *(P2-1)*

### B — Upgrade safety (P1-3)

- **REQ-152**: WHEN the managed runtime is upgraded, THE duty evidence
  written by the old runtime SHALL still open from earlier page receipts.
  *(P1-3)*
- **REQ-153**: THE upgrade SHALL carry the old runtime state into the new
  runtime without overwriting files that already exist there. *(P1-3)*
- **REQ-154**: WHEN an upgrade was interrupted after the old runtime was
  moved aside, THE next upgrade SHALL restore the old runtime or finish the
  receipt, instead of refusing to continue. *(P1-3)*

### C — Analysis queue liveness (P1-4)

- **REQ-155**: WHEN the bound triage client becomes ready again, THE queue
  SHALL give exhausted jobs queued for that client one more retry cycle,
  within active capacity. *(P1-4)*
- **REQ-156**: WHEN the user changes the bound client, jobs queued under the
  old client SHALL NOT run on the new one without an explicit retry. THEY
  SHALL be marked as waiting for that retry. *(P1-4)*
- **REQ-157**: Exhausted and other-client jobs SHALL NOT count toward the
  active queue capacity (256 jobs, 24 per channel). A new ordinary signal
  SHALL NOT receive `analysis_queue_full` only because of such jobs. Their
  total SHALL stay bounded. *(P1-4)*

### D — Ring reliability (P1-5)

- **REQ-158**: A ring SHALL be a reservation with an expiry. THE server SHALL
  record `rangAt` only after the receiver reports that playback started.
  WHEN the reservation expires without a report, THE page SHALL be
  claimable again. *(P1-5)*
- **REQ-159**: WHEN playback fails in the web receiver, the Crew background
  player or the macOS receiver, THE receiver SHALL report the failure and
  the server SHALL release the reservation. *(P1-5)*
- **REQ-160**: A page that is `acked` or `resolved` SHALL NOT ring after a
  reservation expires or recovers. *(P1-5)*

### E — Persistence on LOG (P2-2)

- **REQ-161**: WHEN `resolvePage` cannot persist the new state, IT SHALL
  restore the page state, the dedup entry and the eviction window to their
  values before the call and SHALL raise the error. A retry of the same
  request SHALL then succeed once the disk recovers. *(P2-2)*

### F — Naming (T1)

- **REQ-162**: THE Crew custom Agent SHALL show the name `Dead-Line Dan` in
  every user-visible place: Agent `displayName` and `description`, the
  prompt, the sidebar and its messages. The earlier, mistaken name from a
  voice transcription SHALL NOT appear in `crew-app`, `apps`, `packages`,
  `skills`, `README.md` or `.kiro`. *(T1)*
- **REQ-163**: THE technical Agent ID `signal99-pager-sender`, the MCP server
  name, the tool prefix, `chatLaunch.keyPrefix` and the chat slot SHALL stay
  unchanged. *(T1, decisions D1 A and D2 A)*
- **REQ-164**: AN upgrade from 0.2.1 SHALL keep the user's existing chat,
  channel and shift rules. *(T1)*
- **REQ-165**: THE name `Dead-Line Dan` SHALL refer to the Crew chat Agent
  (rules, submit to triage, explicit page, brief, archive). Documents and UI
  SHALL NOT say that it decides PASS or DROP; the zero-tool
  `signal99-triage` Agent does. *(T1)*

### G — Public copy (T5, P2-4, P2-5)

- **REQ-166**: THE Crew install steps in `README.md`, `README.en.md`,
  `crew-app/README.md`, `crew-app/FEATURE.md` and `skills/signal99/SKILL.md`
  SHALL describe the current first-use flow (sidebar, check with two
  ordinary events, ACK) and SHALL NOT describe "Open Receiver", "Open Pager
  Chat" or a per-use approval to send a `200`. *(T5, P2-4)*
- **REQ-167**: Public copy SHALL separate local storage from client triage:
  signals, rules and receipts are stored on the loopback instance, and the
  bound client receives the event text (after common-format redaction) and
  the rules. IT SHALL say which client accounts were verified with a real
  account and which were not, and SHALL NOT contain the claims "98%" or "all
  inference stays local". *(P2-5, T5)*
- **REQ-168**: THE English README SHALL carry the same claims and the same
  verification-status table as the Chinese README. *(T5, decision D5 A)*

### H — English interface (T7, restated)

Ian's decision: the interface is English only. A bilingual Mac menu is not
required.

- **REQ-169**: THE user-visible text of the web apps, the Crew sidebar and
  desktop windows, the Crew Agent, the server messages and the macOS
  receiver (menus, prompts, alerts, console error page, accessibility
  labels) SHALL be English, with no Chinese text. *(T7)*
- **REQ-170**: THE protocol and status strings on the pager screen (`LINK
  LOST`, `OP STALE`, `ACK`, `SNOOZE`, `LOG`, urgency codes) SHALL stay as
  they are. *(T7)*

### I — Public site boundary (P1-2)

- **REQ-171**: THE public Showcase site SHALL be deployed as the offline
  demo only. A live lab that talks to an Exchange instance is out of scope
  for this spec and SHALL NOT share an instance or storage with a working
  duty instance. *(P1-2)*

### J — Process

- **REQ-172**: Each task SHALL name the REQ and review number it satisfies.
  A task is ticked only with a commit and an evidence path. Evidence from a
  stand-in (test double, synthetic event, isolated gateway) SHALL be marked
  as such. Items verified only by reading code SHALL say so. Items not
  tested SHALL be written as pending.

## Out of scope

- Public live lab isolation (P1-2) beyond REQ-171.
- Intel and Apple Silicon real-machine acceptance beyond building both
  architectures, Apple notarization, real Claude Code / Codex accounts,
  native `PermissionRequest` events.
- New product features.
