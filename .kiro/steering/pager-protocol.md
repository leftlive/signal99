# Steering — Pager Protocol

> The iron law of SIGNAL-99. Every message that reaches the Pager Unit must
> satisfy this protocol. No exceptions, no matter what the triage client
> outputs. Checked against commit `297f221`; file:line references point at
> that tree.

## The telegram

Every paged message is formatted as:

```
<URGENCY_CODE> <PAGER_TEXT>
```

- The **whole telegram** (`URGENCY_CODE`, one space, `PAGER_TEXT`) is **at
  most 40 characters**. So `PAGER_TEXT` is **1–36 characters, ALL UPPERCASE
  ASCII** (A–Z, 0–9, space and ` -/:().` only). A displayed telegram is
  therefore 5–40 characters (`apps/server/src/sanitizer.ts:13-17, 28`).
- `URGENCY_CODE`: one of the four numeric codes below, always present.

## The four codes

| Code | Meaning | When to use | Pager behavior |
|---|---|---|---|
| `911` | Fatal / must interrupt now | Prod down, payment failure, security incident | Triple beep. The OP lamp turns red while the page rings |
| `404` | Blocked / waiting on a human | AI agent stuck on a permission, migration approval, missing decision | Double beep. The LCD turns amber |
| `200` | Milestone reached | Long task finished, deploy succeeded, build green | Short double beep |
| `001` | High-priority human page | A person explicitly paging you | Single beep |

Source of the pager behavior: beep patterns in
`apps/web/src/lib/audio.ts:20-44`; red lamp in `apps/web/src/PagerApp.tsx:280`;
amber LCD in `apps/web/src/PagerApp.tsx:252`.

Codes are part of the telegram, not metadata. The LCD shows the code first,
then the text.

## Hard sanitizer (server-side, non-negotiable)

The sanitizer (`sanitizePagerText`, `apps/server/src/sanitizer.ts:30-44`) runs
on the text of every PASS that the bound triage client returns, and on every
explicit page, before broadcast.

1. Apply Unicode compatibility decomposition (NFKD), remove combining
   marks, then uppercase. For example, `café` becomes `CAFE`.
2. Convert whitespace, including tabs and line breaks, to ASCII spaces,
   then strip every character outside `[A-Z0-9 \-/:().]`.
3. Collapse whitespace runs to a single space; trim.
4. Hard-truncate to 36 characters (40 minus the 3-digit code and its
   space). Truncation must not split in a way that leaves a dangling partial
   word at the end if avoidable — prefer cutting at the last space within 36
   chars, else cut at 36.
5. If the result is empty, the sanitizer returns `empty-after-sanitize`
   and nothing is paged.

How the two paths use it (differs from the older text of this file):

- **Triage client output.** The server does not repair the text. A PASS
  is accepted only if `pager_text` is already identical to the sanitizer
  output. Otherwise the reply is `invalid`, the signal stays `pending` and
  can be retried (`apps/server/src/triage.ts:134-137`). A DROP must have an
  empty `pager_text`. No code path records a DROP with the reason
  `empty-after-sanitize`.
- **Explicit page.** The server sanitizes and truncates the text. If
  nothing is left, the request fails with HTTP 400
  (`apps/server/src/signal-ingest.ts:99-101`).
- **Display.** The web receiver checks the telegram again and shows nothing
  if no valid text is left (`apps/web/src/lib/telegram.ts:12-24`).

## Delivery paths

- **Ordinary intake** (`POST /api/signal`, Crew `submit_for_triage`) always goes
  through triage. The bound client returns PASS or DROP. `urgency_hint` is
  advisory and does not decide (`signal-ingest.ts:93-96`,
  `apps/server/src/crew-delivery.ts:157-180`).
- **Authorized direct delivery** skips triage. It covers three sources:
  an explicit operator page (`POST /api/operator/page`, operator token),
  an authorized Crew page (`POST /api/crew/page`), and the approval Hook.
  A direct delivery needs a valid `urgency_hint`; a Crew page without one
  gets `001` (`signal-ingest.ts:94-107`, `index.ts:164`,
  `crew-delivery.ts:232-236`).
- **Approval Hook.** A Claude Code or Codex CLI `PermissionRequest` Hook
  always posts `404` with the fixed text `CODEX NEEDS APPROVAL` or
  `CLAUDE NEEDS APPROVAL` (`approval-hooks.ts:10, 62-63`).
- The `demo:` dedup key prefix is reserved for demonstrations, and the
  `ext:codex:` / `ext:claude:` prefix is reserved for approval Hooks
  (`signal-ingest.ts:88-89`).

## Deduplication

`dedup_key` makes a retry return the original signal. Since `62900be` the
key is checked separately for ordinary and direct deliveries, so an
ordinary signal and a direct page that share a key do not suppress each
other (`apps/server/src/pages.ts:76-89`, `store.ts:102-104`; tests in
`apps/server/src/__tests__/pages.property.test.ts`). `cf2b96e` returns
legacy entries without delivery metadata as historical receipts.

- A page that is ringing or ACKed keeps its key, even after the original
  signal leaves the 50-signal window. With the page state file (always on
  today) this continues across restart (`pages.ts:76-89, 328-335`).
- Resolving the page releases an ordinary key. A direct-delivery key is
  kept after resolution and after the resolved page is evicted
  (`pages.ts:202, 92-102`), and it is restored at boot (`pages.ts:328-335`).
- A key for a signal still in the analysis queue returns that signal
  (`signal-ingest.ts:124-125`).
- In Crew mode, keys from the Crew intake get a `crew/` prefix
  (`signal-ingest.ts:91`).

## Page lifecycle

A page moves one way: `ringing` → `acked` → `resolved`
(`apps/server/src/pages.ts:10, 179-210`). A resolved page records
`resolution` as `done` or `logged`. Moving backwards is not allowed
(`apps/web/src/lib/pagerModel.ts:60-66`).

**Ring reservation.** A receiver asks `POST /api/pages/:ch/:id/ring` with
`confirm: true`. The server returns `play: true` and a reservation token
only for a page that is `ringing`, not yet rung and on an unmuted channel,
and holds that reservation for 8 s (`reserveRing`, `pages.ts:50-51,
152-162`; route `page-routes.ts:94-108`). The receiver plays the beep and
posts `{reservation, played}` to the same route. Only `played: true`
writes `rangAt`, once, and persists it. `played: false`, an ACK or a resolve
in between, or an expired reservation records nothing, so the page can ring
again (`finishRing`, `pages.ts:164-177`). A request without `confirm` keeps
the old one-step claim (`claimRing`, `pages.ts:147-150`). The web receiver
(`apps/web/src/lib/audio.ts:189-209`), the Crew background player
(`apps/server/src/crew-setup.ts:285-296`) and the Mac receiver (up to two
tries; `PageAPI.swift:90-102`, `PagerController.swift:108-121`) use the
reservation. Verified by the test "allows a failed playback to release a
reservation" in `apps/server/src/__tests__/pages.test.ts`.

## Zero-Reply

The Pager Unit exposes three physical actions. Their effect, as implemented:

- **ACK** — available while the page is `ringing`. Stops the beeper and
  moves the page to `acked`. The telegram stays in the pending list
  (state `ACKED - PENDING`) until it is resolved
  (`pagerModel.ts:88, 217-219`; `pages.ts:179-187`; `README.md` first
  paragraph).
- **SNOOZE** — available while the page is `ringing`. Silences it for
  15 min and then rings again; on the `demo` channel the delay is 10 s
  (`pagerModel.ts:89, 222-224`). Snooze is kept by the receiver, not by the
  server (`pagerModel.ts:212-215`). The Mac receiver has its own native
  snooze (`apps/mac/README.md:78`).
- **LOG** — available while the page is `ringing` or `acked`. The receiver
  sends `resolve` with the resolution `logged`, so LOG closes the page and
  removes it from the pending list (`pagerModel.ts:90`,
  `apps/web/src/components/CrewConsole.tsx:367-372`,
  `apps/server/src/page-routes.ts:132-142`, `pages.ts:190-210`). If the state
  file cannot be written, `resolvePage` restores the page map and the dedup
  map and raises the error, so a retry can succeed (`pages.ts:198-209`;
  test "keeps an ACKed page pending when its LOG fails to persist" in
  `pages.test.ts`). The
  server keeps the newest 50 resolved pages per channel (`pages.ts:42`).

The D1 shell also has two paging keys, `<` and `>`. They move between
pending pages and cannot send anything
(`apps/web/src/components/PagerD1.tsx:5-13`).

There is **no text input on the pager, no reply field, no compose box**.
Any UI that lets the user type a message back violates this protocol.

## Shift directive (triage input)

- The operator's on-duty instruction is free-form natural language
  (e.g. "Next two hours I'm doing architecture refactoring. Page only:
  prod 500 alerts, payment anomalies, urgent customer changes, or blocked
  Kiro tasks. Drop all chit-chat, @all mentions, routine PR comments,
  weekly reports, marketing mail."). Maximum 2048 characters
  (`index.ts:269`, `POST /api/rules`).
- The directive is stored per `channelId` in the rules file and survives a
  restart (`store.ts:48-66`). It is the **only** policy input to triage.
  There is no per-sender allowlist UI.
- When the channel is not active, triage uses `DEFAULT_DIRECTIVE`
  (`triage.ts:115-116`).

### Shift presets

Four presets are defined in `apps/server/src/shift-presets.ts:17-22`. A
stored directive that equals a preset, or one of its older wordings, is
replaced by the current preset text when triage runs
(`shift-presets.ts:24-31`, `triage.ts:115-116`).

| Preset | Pages | Everything else |
|---|---|---|
| `DEEP` (label "Deep work", default) | `911`, `404` | Dropped |
| `RELEASE` | `911`, `404`, `200` | Dropped |
| `ON-CALL` | `911`, `404`, `001` | Dropped |
| `AFTER HOURS` | `911` only | Dropped |

The preset text for After hours does not mention a 09:00 start. An older
wording that did is still recognized and mapped to this preset
(`shift-presets.ts:13`). `AFTER HOURS` has no `detent` field in
`shiftPresets`. The Crew code `AFTER HOURS` comes from
`apps/server/src/crew-delivery.ts:13`.

## Examples

| Input (raw) | Decision | Telegram |
|---|---|---|
| Stripe webhook 504 timeout on prod | PASS 911 | `911 STRIPE WEBHOOK 504 TIMEOUT - PROD` |
| Kiro waiting on DB migration approval | PASS 404 | `404 KIRO BLOCKED - DB MIGRATION APPROVAL` |
| CI build finished green after 42 min | PASS 200 | `200 BUILD GREEN - DEPLOY COMPLETE` |
| Teammate: "lunch?" | DROP | — (reason: non-urgent chit-chat) |
| Newsletter: weekly digest | DROP | — (reason: marketing mail) |
