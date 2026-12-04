# Spec 08 — Release Hardening: Design

> For each requirement: what the integrated candidate (`027dd98`) already
> does, with file:line, and what is still missing. The fixes came in
> `ed0f858` (queue, ring, LOG, upgrade), `bb9c4a2` (Showcase, Crew naming,
> install text, README.en), `36b6802` (release packaging) and `027dd98`
> (English interface). "Verified by code reading" means no test exercises
> the behavior; a test is named where one does.

## Tooling and rules

- Node.js 24, `npm ci`, `npm run build --workspaces`,
  `npm test --workspaces --if-present` (build first). Crew build:
  `npm run build:crew`. Mac: `swift test` in `apps/mac`.
- Every ticked task needs a commit and an evidence path (REQ-172). Mark
  stand-in evidence as such.
- Do not edit the Showcase or demo-film worktrees from this spec.

## A — Release assets (REQ-146 to REQ-151)

On `027dd98`:

- `scripts/package-onboarding.mjs` takes the output directory, the release
  asset base URL and one or more `Signal99Pager.app [notarized|unnotarized]`
  pairs (lines 8-22). A non-loopback base is a public release: it needs Mac
  app inputs (line 21), takes the revision from `git rev-parse HEAD` (line
  22), extracts that tracked tree with `git archive`, runs `npm ci` and the
  workspace build there (lines 38-47), and requires both `arm64` and
  `x86_64` in the manifest (lines 96-98). Each Mac app is checked for
  bundle ID, version, executable, architectures and, for a public release,
  the recorded source revision (lines 63-85).
- The runtime archive copies `.kiro/settings/mcp.json` only (line 51), the
  built `dist` of each workspace and no `src` (lines 52-56). The Skill
  archive gets `release.json` (lines 100-102). A public release also builds
  the Crew package with the same manifest through
  `SIGNAL99_RELEASE_MANIFEST` and archives it as `signal99-crew.tar.gz`
  (lines 103-107; `crew-app/build.mjs:14-18`).
- `apps/mac/build-app.sh` with `SIGNAL99_RELEASE_BUILD=1` requires a clean
  checkout and writes `Signal99SourceRevision` into the app (lines 11-14,
  44). `SIGNAL99_MAC_UNIVERSAL=1` builds one app for both architectures
  (lines 16-21).
- A Skill without `release.json` refuses on a fresh instance with "This Skill
  has no packaged release metadata. Install it from a SIGNAL-99 release
  bundle." (`skills/signal99/scripts/start.mjs:409`).
- The public release contains the runtime, Skill, Mac receiver ZIP and
  release manifest from the same tracked revision. The matching Crew
  release uses that manifest for the optional Mac Receiver.
- GitHub Pages serves only the offline Showcase. The local build continues
  to serve Exchange, Receiver and Showcase from the user's machine.
- Verify archive members, hashes and embedded revision before uploading.

## B — Upgrade safety (REQ-152 to REQ-154)

On `027dd98`: the evidence directory is still inside the runtime
(`SIGNAL99_EVIDENCE_DIR` = `<project>/.signal99/evidence`,
`start.mjs:67`). The upgrade now copies the old runtime's `.signal99`
directory, evidence included, into the new checkout before it replaces the
runtime, without overwriting (`start.mjs:317-326`, `installRuntime(manifest,
previousApp)` at line 300, call at line 382). A leftover backup directory is
handled in three ways (`start.mjs:360-376`): when the installed runtime
already matches the release it writes the receipt; when the runtime
directory is missing it restores the backup and continues; when both exist it
refuses with "Previous runtime backup already exists". No test covers this:
`scripts/onboarding-install-test.mjs` has no evidence or interruption case.
Verified by code reading. The design chose copying over moving the evidence
directory out of the runtime, which meets REQ-152 to REQ-154 without a
transaction file.

## C — Analysis queue liveness (REQ-155 to REQ-157)

On `027dd98` (`apps/server/src/analysis-queue.ts`): each job records the
client it was queued under (line 8). `eligible()` (lines 23-26) is false for
an exhausted job or a job queued under another client. `hasActiveCapacity()`
(lines 28-31) counts only eligible or running jobs against 256 and 24 per
channel. `enqueue()` (lines 98-101) uses that check and a retention cap of
512 jobs and 48 per channel (lines 14-15). `recoverAnalysis()` (lines
110-148) runs every 10 s (`index.ts:201-204`). It marks other-client jobs
"Triage client changed · retry available", probes the client at most every
30 s when exhausted jobs wait, and, once the client is ready, gives each
exhausted job one more cycle (`recovered`), limited by active capacity.
`retryJob()` (lines 79-96) resets an exhausted or other-client job to the
current client when capacity allows. Test:
`apps/server/src/__tests__/analysis-recovery.test.ts:14` (24 exhausted Kiro
jobs and one Codex job; a fresh event is admitted; 23 jobs recover within
capacity; the Codex job is marked "client changed"). Test double: the test
mocks `effectiveMode`.

## D — Ring reliability (REQ-158 to REQ-160)

On `027dd98`: `reserveRing()` (`pages.ts:152-162`) returns a token for a
`ringing`, not yet rung page on an unmuted channel and holds it for 8 s
(`pages.ts:50-51`). `finishRing()` (`pages.ts:164-177`) writes and persists
`rangAt` only for `played: true` and an unchanged `ringing` page, and
otherwise drops the reservation. `claimRing()` keeps the one-step form
(`pages.ts:147-150`). The route takes `confirm` and `{reservation, played}`
(`page-routes.ts:94-108`). Receivers: web `ringOnce`
(`apps/web/src/lib/audio.ts:189-209`), Crew `playDesktopPages()`
(`crew-setup.ts:285-296`, releases on `afplay` failure), macOS
(`PageAPI.swift:90-102`, `PagerController.swift:108-121`, two tries one
second apart). Test: `pages.test.ts:91` covers reserve, a second request
refused, release on `played: false`, and a new reservation after release.
The three receivers and the ACK-during-reservation case are verified by code
reading (the state check is `pages.ts:167-168`). The Crew smoke
(`crew-app/desktop/smoke.mjs`) was not extended with a failed-playback case.

## E — Persistence on LOG (REQ-161)

On `027dd98`: `resolvePage()` (`pages.ts:190-210`) copies `pages` and
`pendingDedup`, writes a new resolved record, and restores both maps if
`persist()` throws. Test: `pages.test.ts:106` removes the state directory,
expects the throw and an unchanged `acked` page, then expects success after
persistence is switched off.

## F — Naming (REQ-162 to REQ-165)

On `027dd98`: `crew-app/agents/signal99-pager-sender.json` has `name`
`signal99-pager-sender` (line 2), a description "Dead-Line Dan · SIGNAL-99
duty assistant" (line 3), a prompt that sends ordinary events through
`submit_for_triage` so "the channel's rules and bound client decide the
outcome" (line 4), and `displayName` `Dead-Line Dan` (line 29).
`git grep` finds the old name nowhere outside historical verification references and
historical records. Still open: an upgrade from 0.2.1 in an isolated
gateway, comparing chat, channel and rules before and after (REQ-164).
Nothing in the code changes the chat slot or `chatLaunch.keyPrefix`
(`crew-app/app.json`), so the code does not suggest a loss, but this was not
run.

## G — Public copy (REQ-166 to REQ-168)

On `027dd98`:

- `README.md:30-33`, `README.en.md:11` and `crew-app/README.md:24-34` use the
  current flow: install, enable, **Verify triage and delivery**, two ordinary
  events, ACK. `git grep` for "Open Pager Chat", "98%" finds nothing in the
  READMEs, `crew-app` or `skills`.
- Privacy: `README.md:57`, `README.en.md:19` and `PRIVACY_STATEMENT`
  (`showcaseModel.ts:18-19`) say the local Exchange stores events, rules and
  receipts, and the authorized client receives rules and redacted event text.
  The verification-status table is `README.md:50-55`.
- Still open: `crew-app/FEATURE.md:5` still says the pager agent delivers a
  handoff "after the user approves it"; the Agent now pages on explicit
  request without a per-call approval (Agent file line 4). The English README
  (25 lines) has no copy of the status table and links to the Chinese one
  (`README.en.md:19`); REQ-168 asks for the table in English.
- Dead code, not user-visible: the `crew` branch of `apps/web/src/App.tsx`
  (lines 389, 429) still says "Open Receiver, then Open Pager Chat". No
  caller passes `crew` as true. Removing it is optional.

## H — English interface (REQ-169, REQ-170)

On `027dd98`, a search for Chinese characters finds none in `apps/web/src`,
`apps/mac/Sources`, `apps/mac/Resources`, `crew-app/exchange.jsx`,
`crew-app/agents` or `crew-app/app.json`. The macOS menu titles and prompts
are English literals (`AppDelegate.swift:152-196`, `ConsoleWindow.swift:93,
100, 185-186`, `DanWindow.swift:152`). No localization table exists, and
none is needed for an English-only interface. Verified by search, not by a
run of the app. The remaining Chinese text is outside the interface:

- `README.md` (the Chinese README), `skills/signal99/SKILL.md` lines 3 and
  52-58 (trigger phrases and the upgrade section),
- shift-name synonyms the server accepts as input
  (`apps/server/src/crew-delivery.ts:22-31`) and the same in the tool
  description (`packages/mcp-server/src/index.ts:55`),
- a Chinese-locale Gatekeeper message match
  (`skills/signal99/scripts/install-mac.sh:181`) and a button-name match in
  `crew-app/desktop/smoke.mjs:43`.

These are a decision for Ian, not a requirement here: the SKILL.md sections
are read by the host agent, not shown in the UI.

## I — Public site boundary (REQ-171)

On `027dd98`: the Strategy Lab is live only when the page host is `127.0.0.1`,
`localhost` or `[::1]` and the local Exchange is ready
(`ShowcaseStrategyLab.tsx:34-37`). Otherwise it labels its results "Offline
demo" and uses authored examples (`showcaseDemo.ts:5-9`). The live ACK and LOG
buttons call the real page routes (`ShowcaseStrategyLab.tsx:137-141`).
`docs/onboarding-contributors.md` says the published Showcase deploys
static assets and the `/showcase` route only, and that the daily Exchange is
not proxied to it. The check is client-side. The server still does not tie a
channel to an owner, so the constraint holds only if the public site is
deployed as described. The deployment itself is part of the publishing task.
