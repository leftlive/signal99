# Spec 07 — Protocol Correctness: Design

## Tooling

- `fast-check` as a dev dependency of `apps/server` and `packages/duty`
  only. No runtime dependency changes.
- Tests run under the existing `vitest` setup. File names end in
  `.property.test.ts` so they are easy to find and to run alone.
- Case count: `numRuns: 1000` by default; the dev-regression hook sets
  `SIGNAL99_PBT_RUNS=100` (REQ-145).
- Each `fc.assert` is wrapped in a `describe("REQ-1xx …")` block (REQ-143).
  Failures print the shrunk counterexample and the seed so it can be
  replayed with `{ seed, path }`.

## Generators

| Generator | Used for | Shape |
|---|---|---|
| `anyText` | REQ-125–128 | `fc.string({ unit: "binary" })` plus a biased mix of ASCII, whitespace runs, emoji, CJK, combining marks and very long strings (up to 400) |
| `wordsWithWhitespace` | REQ-129 | array of `[A-Za-z0-9]{1,10}` words joined by random runs of `" "`, `"\t"`, `"\r"`, `"\n"` |
| `accentedLatin` | REQ-130 | characters whose NFKD form starts with `[A-Za-z]` (e.g. `é`, `ñ`, `Å`, `ﬀ`) |
| `code` | REQ-126 | `fc.constantFrom("911","404","200","001")` |
| `label` | REQ-132 | strings matching `LABEL_RE` (`[A-Z0-9-]{1,8}`) |
| `contract` | REQ-133–137 | sealed contracts with rerun budget 0–3, trusted paths, page rules `immediately`, `end-of-shift` or `never` |
| `ledgerOps` | REQ-133–137 | commands `check`, `check-start`, `rerun` (only when `canRerun` says ok), `blocked`, `adjust`, `accept`, each with random exit codes and diff SHAs, applied through the same helpers the duty CLI uses |
| `workdirDiff` | REQ-135 | random file lists mixing trusted and untrusted paths, with a diff SHA |
| `pageOps` | REQ-138–142 | random sequences of `signal(code, dedupKey?)`, `ack(i)`, `resolve(i, done|logged)`, `noise(n)` (n unrelated signals to push the 50-signal window) |

## Model-based tests (section C)

Page state is tested against a small in-memory model: a map of
`signalId → {state}` plus a set of pending dedup keys. Each generated
command runs against both the model and the real `pages.ts` / ingest path,
then the test compares state, `pendingCount` and ring count
(`fc.commands` + `fc.modelRun`). The clock uses `_setClock`.

For REQ-141 the command goes through the real ingest function with triage
stubbed to PASS, so the dedup check under test is the production one.

## Expected failures and how to handle them

REQ-129 and REQ-130 are expected to fail on the current sanitizer; REQ-141
is unknown. For each failure:

1. Record the shrunk counterexample and seed in `SPEC07-VERIFICATION.md`.
2. Decide: implementation, requirement or test (REQ-144).
3. If the implementation changes:
   - REQ-129: convert every whitespace character to a space **before**
     stripping disallowed characters.
   - REQ-130: apply `normalize("NFKD")` and drop combining marks before
     uppercasing.
   - Amend `pager-protocol.md` step 2 to describe the new order.
   - Keep `pagerPreview` in `packages/duty/src/state.ts` identical to the
     sanitizer (REQ-132), ideally by sharing one function.
4. Re-run all properties; the old example tests must still pass.

## Kiro IDE step

Open this spec in Kiro IDE and run property extraction on
`requirements.md` before task 1. Save two screenshots under
`docs/spec07-demo/`: the extracted property list, and one property linked
back to its requirement. These go into the Kiro write-up.
