# Steering — Pager Protocol

> The iron law of SIGNAL-99. Every message that reaches the Pager Unit must
> satisfy this protocol. No exceptions, no matter what the LLM outputs.

## The telegram

Every paged message is formatted as:

```
<URGENCY_CODE> <PAGER_TEXT>
```

- The **whole telegram** (`URGENCY_CODE`, one space, `PAGER_TEXT`) is **at
  most 40 characters**. So `PAGER_TEXT` is **1–36 characters, ALL UPPERCASE
  ASCII** (A–Z, 0–9, space and ` -/:().` only). Anything else is stripped or
  replaced. A displayed telegram is therefore 5–40 characters.
- `URGENCY_CODE`: one of the four numeric codes below, always present.

## The four codes

| Code | Meaning | When to use | Pager behavior |
|---|---|---|---|
| `911` | Fatal / must interrupt now | Prod down, payment failure, security incident | High-frequency triple beep, red lamp |
| `404` | Blocked / waiting on a human | AI agent stuck on a permission, migration approval, missing decision | Double beep, amber lamp |
| `200` | Milestone reached | Long task finished, deploy succeeded, build green | Restrained double short beep |
| `001` | High-priority human page | A person explicitly paging you | Single beep |

Codes are part of the telegram, not metadata. The LCD shows the code first,
then the text.

## Hard sanitizer (server-side, non-negotiable)

Applied to **every** PASS decision after the LLM (or fallback engine) returns,
before broadcast:

1. Apply Unicode compatibility decomposition (NFKD), remove combining
   marks, then uppercase. For example, `café` becomes `CAFE`.
2. Convert whitespace, including tabs and line breaks, to ASCII spaces,
   then strip every character outside `[A-Z0-9 \-/:().]`.
3. Collapse whitespace runs to a single space; trim.
4. Hard-truncate to 36 characters (40 minus the 3-digit code and its
   space). Truncation must not split in a way that leaves a dangling partial
   word at the end if avoidable — prefer cutting at the last space within 36
   chars, else cut at 36.
5. If the result is empty after sanitizing, the message is DROPPED with
   reason `empty-after-sanitize` (never page a blank screen).

## Deduplication

A channel's dedup key suppresses a repeat signal while its original page
is ringing or ACKed, even after the original signal leaves the recent
signal window. With page persistence configured, this continues across
restart. Resolving the page releases its pending key. A repeat can still
be suppressed by the original signal's presence in the recent window or
by an in-flight ingest.

## Zero-Reply

The Pager Unit exposes exactly three physical actions:

- **ACK** — stop the beeper, backlight fades after 5 s, mark read.
- **SNOOZE** — silence 15 min, then beep again (10 s in demo mode for
  verification).
- **LOG** — archive to the "later" list for end-of-shift review.

There is **no text input on the pager, no reply field, no compose box**.
Any UI that lets the user type a message back violates this protocol.

## Shift directive (triage input)

- The operator's on-duty instruction is free-form natural language
  (e.g. "Next two hours I'm doing architecture refactoring. Page only:
  prod 500 alerts, payment anomalies, urgent customer changes, or blocked
  Kiro tasks. Drop all chit-chat, @all mentions, routine PR comments,
  weekly reports, marketing mail.").
- The directive is stored per `channelId` and is the **only** policy input
  to triage. There is no per-sender allowlist UI in v1.

## Examples

| Input (raw) | Decision | Telegram |
|---|---|---|
| Stripe webhook 504 timeout on prod | PASS 911 | `911 STRIPE WEBHOOK 504 TIMEOUT - PROD` |
| Kiro waiting on DB migration approval | PASS 404 | `404 KIRO BLOCKED - DB MIGRATION APPROVAL` |
| CI build finished green after 42 min | PASS 200 | `200 BUILD GREEN - DEPLOY COMPLETE` |
| Teammate: "lunch?" | DROP | — (reason: non-urgent chit-chat) |
| Newsletter: weekly digest | DROP | — (reason: marketing mail) |
