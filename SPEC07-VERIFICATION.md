# Spec 07 verification

The property tests exercise telegram normalization, the 40-character total including the urgency code, and pending-page serialization and deduplication.

Run the workspace build and tests from the repository root with Node.js 24. The Spec 07 property suites are `apps/server/src/__tests__/sanitizer.property.test.ts`, `apps/server/src/__tests__/pages.property.test.ts`, and `packages/duty/src/__tests__/state.property.test.ts`.
