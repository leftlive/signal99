# Spec 07 — Protocol Correctness: Tasks

> Tests first. Do not change product code until a property has failed and
> the decision is written down (REQ-144). Each task: implement, `tsc`
> clean, `npm test` green or failures recorded.

- [ ] 0. (Human, Kiro IDE) Run property extraction on `requirements.md`;
      save screenshots to `docs/spec07-demo/`. Optional for the CLI run;
      do it before submission.
      Not done: the CLI run was used instead; no screenshots were taken.
- [x] 1. Add `fast-check` as a dev dependency to `apps/server` and
      `packages/duty`; shared `SIGNAL99_PBT_RUNS` helper; one smoke
      property to prove the setup. — _REQ-143_
- [x] 2. Sanitizer properties REQ-125–128 and REQ-131 in
      `apps/server/src/__tests__/sanitizer.property.test.ts`.
      — _REQ-125–128, REQ-131_
- [x] 3. Sanitizer properties REQ-129 and REQ-130. Run them against the
      current implementation and record the result (expected: fail).
      — _REQ-129, REQ-130, REQ-144_
- [x] 4. Preview consistency REQ-132 across `packages/duty` and the
      server sanitizer. — _REQ-132_
- [x] 5. Duty authority properties in
      `packages/duty/src/__tests__/state.property.test.ts`.
      — _REQ-133–137_
- [x] 6. Page state model-based test in
      `apps/server/src/__tests__/pages.property.test.ts`, including the
      dedup-while-pending case through the real ingest path.
      — _REQ-138–142_
- [x] 7. Decide and apply fixes for every failure from tasks 3–6. Amend
      `pager-protocol.md` if the protocol changes. Re-run everything.
      — _REQ-144_
- [x] 8. Add the property tests to the dev-regression hook with
      `SIGNAL99_PBT_RUNS=100`. — _REQ-145_
- [x] 9. Write `SPEC07-VERIFICATION.md`: every property, runs, result,
      counterexamples with seeds, decisions and fix commits; full
      `npm run build --workspaces && npm test --workspaces --if-present`
      output summary.
