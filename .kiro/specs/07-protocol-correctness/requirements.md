# Spec 07 — Protocol Correctness (Property-Based Tests): Requirements

> SIGNAL-99 makes promises that must hold for every input, not just the
> examples we thought of: a telegram never exceeds 40 characters, the
> operator never exceeds the authority the user granted, and ACK never
> counts as acceptance. This spec states those promises as properties and
> checks them with property-based tests. REQ numbering continues from
> spec 06 (last: REQ-124).

## Background

- The protocol rules live in `.kiro/steering/pager-protocol.md` and are
  enforced by `apps/server/src/sanitizer.ts` (spec 01, amended in spec 04),
  `packages/duty/src/state.ts` (spec 04) and `apps/server/src/pages.ts`
  (spec 05). All three are pure or near-pure and already have
  example-based tests.
- No property-based tests exist in the repo. Kiro's spec correctness
  workflow (property extraction from EARS requirements) is available in
  Kiro IDE; the generated tests run anywhere with `npm test`.
- While drafting these properties, a quick probe of the current sanitizer
  showed two candidate violations. They are listed here as hypotheses for
  the property tests to confirm or reject, not as decided fixes:
  - `"prod\ndown"` → `PRODDOWN`, `"stripe\t504"` → `STRIPE504`: tabs and
    newlines are stripped before whitespace is collapsed, so words merge.
  - `"café down"` → `CAF DOWN`: accented Latin letters are dropped
    instead of folded to their base letter.
- Spec 04 REQ-77 deduplicates only inside the 50-signal channel window.
  Spec 05 REQ-90 keeps pending pages outside that window. Whether a key
  can ring a second time while its first page is still pending is
  unverified.

## Glossary

- **Property**: a statement that must hold for every generated input that
  meets its preconditions.
- **Telegram**: `<CODE> <TEXT>` as shown on the LCD (spec 04 REQ-73).
- **Counterexample**: the smallest failing input after shrinking.

## Requirements

### A — Telegram protocol (sanitizer)

- **REQ-125**: FOR ANY input string, WHEN `sanitizePagerText` returns
  `ok: true`, THE text SHALL be 1–36 characters long, SHALL contain only
  characters from `[A-Z0-9 -/:().]`, SHALL NOT start or end with a space,
  and SHALL NOT contain two consecutive spaces.
- **REQ-126**: FOR ANY input string and ANY urgency code in
  `911 | 404 | 200 | 001`, WHEN sanitizing succeeds, THE telegram
  `formatTelegram(code, text)` SHALL be at most 40 characters.
- **REQ-127**: FOR ANY input string, THE sanitizer SHALL be idempotent:
  sanitizing an already sanitized text SHALL return the same text.
- **REQ-128**: FOR ANY input string, WHEN sanitizing returns `ok: false`,
  THE reason SHALL be `empty-after-sanitize`, and the input SHALL contain
  no character that maps to the allowed set other than whitespace.
  (An input with a letter or digit that maps to ASCII is never dropped.)
- **REQ-129**: FOR ANY sequence of ASCII words separated by any mix of
  spaces, tabs, carriage returns and newlines, THE sanitizer SHALL keep
  the words separate: the tokens of the result SHALL be a prefix of the
  uppercased input tokens. When the first token alone exceeds the limit,
  REQ-131's hard cut applies to that token. *(Expected to fail on the
  baseline implementation; see Background.)*
- **REQ-130**: FOR ANY Latin letter with diacritics whose Unicode
  compatibility decomposition starts with an ASCII letter, THE sanitizer
  SHALL keep that base letter instead of dropping it. *(Expected to fail
  on the current implementation; see Background.)*
- **REQ-131**: FOR ANY input whose uppercased allowed content is longer
  than 36 characters, THE truncated text SHALL be a prefix of the
  untruncated sanitized text, and WHEN that untruncated text has a space
  within its first 36 characters, THE cut SHALL fall on a word boundary.
- **REQ-132**: FOR ANY duty label matching `LABEL_RE`, THE operator's
  `pagerPreview` of the ready summary SHALL equal what the server
  sanitizer shows, so the preview the operator checks is the telegram the
  user sees.

### B — Operator authority (duty state)

- **REQ-133**: FOR ANY sealed contract with rerun budget `max` and ANY
  ledger sequence built from the duty commands, THE number of `rerun`
  checks that `canRerun` allowed SHALL NOT exceed `max`, and `canRerun`
  SHALL refuse once `max` is used.
- **REQ-134**: FOR ANY contract and ledger, WHEN the ledger has an
  `accept` entry, `canRerun` SHALL refuse and `deriveStatus` SHALL report
  `accepted`.
- **REQ-135**: FOR ANY contract, ledger and workdir diff, WHEN
  `deriveStatus` reports `awaiting-acceptance`, THE latest effective
  check SHALL have exit code `0`, its `diffSha` SHALL equal the current
  diff, and at least one changed file SHALL be outside the trusted paths.
  (The operator can never page `200` without passing evidence.)
- **REQ-136**: FOR ANY contract and status, `planReady` SHALL return
  `action: "page"` only WHEN the status is `awaiting-acceptance` and the
  effective page rule is `immediately`; the page SHALL carry urgency `200`
  and a dedup key that is stable for the same duty and diff.
- **REQ-137**: FOR ANY ledger with a reserved attempt (`check-start`) and
  no result, THE attempt SHALL count as a failed attempt and SHALL count
  against the rerun budget (spec 04 REQ-86).

### C — Page state (pending list)

- **REQ-138**: FOR ANY sequence of `createPage`, `ackPage` and
  `resolvePage` calls on a channel, THE page state SHALL only move
  `ringing → acked → resolved` or `ringing → resolved`; a resolved page
  SHALL never become pending again.
- **REQ-139**: FOR ANY such sequence, `ackPage` SHALL NOT resolve a page,
  and `pendingCount` SHALL equal the number of pages that were created and
  not yet resolved.
- **REQ-140**: FOR ANY such sequence, `ackPage` and `resolvePage` SHALL be
  idempotent: repeating a call SHALL return `changed: false` and leave the
  record unchanged.
- **REQ-141**: FOR ANY sequence of signals on a channel, WHILE a page with
  dedup key `K` is pending, a new signal with key `K` SHALL NOT create a
  second page or ring again, however many other signals arrived in
  between. *(Unverified; see Background.)*
- **REQ-142**: FOR ANY sequence, WHEN persistence is configured, a
  save followed by a load SHALL restore the same pending pages in the same
  states.

### D — Process

- **REQ-143**: Each property test SHALL name the requirement it checks,
  SHALL run at least 1,000 generated cases in CI mode, and SHALL be part
  of `npm test`.
- **REQ-144**: WHEN a property fails, THE counterexample after shrinking
  SHALL be recorded in `SPEC07-VERIFICATION.md` together with the
  decision: fix the implementation, fix the requirement, or fix the test.
  Steering SHALL be amended when the protocol itself changes.
- **REQ-145**: THE dev-regression hook (`.kiro/hooks/signal99-dev-regress.json`) SHALL include the
  property tests in its quick run, with a reduced case count.

## Out of scope

- Network, SSE and browser behavior; these stay example-based.
- LLM triage output. Only the deterministic parts of the protocol are
  covered.
- New product features.
