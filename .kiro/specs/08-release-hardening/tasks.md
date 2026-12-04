# Spec 08 — Release Hardening: Tasks

> Integration verification for the 0.2.2 product baseline. Items 1–12 record work carried forward from 0.2.1. Some checks
> were code reviews. Repeat release checks against the published source
> revision. See [design](design.md) for implementation details.

## Done in the candidate

- [x] 1. Ring reservation with confirmation and release on failed playback,
      in the server, the web receiver, the Crew background player and the
      macOS receiver. — done in `ed0f858`; evidence: `apps/server/src/pages.ts:152-177`,
      `page-routes.ts:94-108`, test `pages.test.ts:91`. Receivers verified by
      code reading; no Crew smoke case for failed playback.
      — _REQ-158, REQ-159, REQ-160; P1-5_
- [x] 2. `resolvePage` restores state when the state file cannot be written.
      — done in `ed0f858`; evidence: `pages.ts:190-210`, test
      `pages.test.ts:106`.
      — _REQ-161; P2-2_
- [x] 3. Queue recovery: jobs record their client, exhausted jobs get one
      more cycle when the same client is ready, other-client jobs wait for
      an explicit retry, and neither blocks new signals. — done in `ed0f858`;
      evidence: `apps/server/src/analysis-queue.ts:8-31, 79-148`,
      `index.ts:201-204`, test `analysis-recovery.test.ts:14` (the test
      mocks `effectiveMode`).
      — _REQ-155, REQ-156, REQ-157; P1-4_
- [x] 4. Upgrade keeps duty evidence and recovers from an interrupted swap.
      — done in `ed0f858`; evidence: `skills/signal99/scripts/start.mjs:317-326,
      360-382`. Verified by code reading; `scripts/onboarding-install-test.mjs`
      has no case for it.
      — _REQ-152, REQ-153, REQ-154; P1-3_
- [x] 5. Release packaging from one tracked commit: runtime, Skill and Crew
      archives share one `release.json`; a public release requires Mac apps
      for both architectures; the runtime copies `.kiro/settings/mcp.json`
      only; Mac release builds need a clean checkout. A Skill without
      `release.json` refuses to start. — done in `36b6802`; evidence:
      `scripts/package-onboarding.mjs:21-22, 38-56, 96-107`,
      `apps/mac/build-app.sh`, `start.mjs`.
      Verified by code reading and by earlier staging artifacts (manifest and
      SHA256SUMS read, archive member lists spot-checked). Those artifacts
      predate `027dd98`; see task 13.
      — _REQ-147, REQ-148, REQ-150, REQ-151 (input list); P1-1, P2-1_
- [x] 6. Install text points at the release page and names Crew 0.14.1 in
      `README.md`, `README.en.md` and the Showcase install card. — done in
      `bb9c4a2`; evidence: `README.md:30`, `README.en.md:9-11`,
      `ShowcaseSystemInstall.tsx:35`, `showcaseModel.ts:636`. See task 14 for publication.
      — _REQ-149; P1-1, P2-4_
- [x] 7. Agent shown as `Dead-Line Dan`; technical ID, MCP name and chat slot
      unchanged; the Agent prompt sends ordinary events to triage. — done in
      `bb9c4a2`; evidence: `crew-app/agents/signal99-pager-sender.json:2-4,
      29`. A search for the old name finds it nowhere outside historical
      verification records.
      — _REQ-162, REQ-163, REQ-165; T1_
- [x] 8. Crew first-use text and privacy wording updated in `README.md`,
      `README.en.md`, `crew-app/README.md` and the Showcase. — done in
      `bb9c4a2`; evidence: `README.md:30-33, 57`, `README.en.md:19`,
      `showcaseModel.ts:18-19`. No "98%" or "Open Pager Chat" in those
      files. `crew-app/FEATURE.md:5` is not updated (task 11).
      — _REQ-166 (partly), REQ-167; T5, P2-4, P2-5_
- [x] 9. Public Showcase runs offline; the live Strategy Lab needs a loopback
      host and a ready local Exchange, and its ACK and LOG call the real
      routes. — done in `bb9c4a2`; evidence:
      `apps/web/src/components/ShowcaseStrategyLab.tsx:34-37, 137-141`,
      `docs/onboarding-contributors.md`. The check is client-side only.
      — _REQ-171; P1-2_
- [x] 10. English interface: no Chinese text in `apps/web/src`,
      `apps/mac/Sources`, `apps/mac/Resources`, `crew-app/exchange.jsx` or the
      Agent file. The macOS menus were already English literals, so no
      bilingual table is built. — done in `027dd98` (Crew and web) and
      earlier (Mac); evidence: search for Chinese characters over those paths
      returns nothing (`design.md` section H). Verified by search, not by
      running the app.
      — _REQ-169, REQ-170; T7 (restated as English only)_

## Still open

- [x] 11. Describe explicit same-channel paging in [Crew features](../../../crew-app/FEATURE.md).
      — _REQ-166_
- [x] 12. Include the verification-status table in the [English README](../../../README.en.md).
      — _REQ-168_
- [ ] 13. Verify the 0.2.2 release artifacts from the frozen public source: main runtime, Skill and universal Mac ZIP, and the standalone Crew archive. Check checksums, embedded manifest revisions and archive contents.
- [ ] 14. Verify both public v0.2.2 release download sets and prefixed offline Showcase after publication.
- [ ] 15. Recheck the v0.2.1 to v0.2.2 upgrade using the published Crew archive. Existing isolated gateway evidence covers preservation of chat, channel, shift rules and ACKed pages. If a warm MCP process survives the chat reload, follow the one-line instruction to restart Crew. Interrupted runtime replacement and old receipt links require separate checks.
- [ ] 16. Record the test environment for native accounts, macOS first launch with Gatekeeper, arm64 execution, native Crew overlay and audio. The universal Mac archive is ad hoc signed and unnotarized.
- [ ] 17. Recheck CLI hooks and Crew session watch together on one Exchange. Fixtures cover same-channel CLI approval deduplication, CLI wait resolution and the Crew late-verdict pager gate. Earlier isolated gateway evidence covers the Crew wait and the same-server CLI hook fixture. A combined native CLI and signed-in Crew run remains open.
