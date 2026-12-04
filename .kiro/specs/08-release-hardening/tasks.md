# Spec 08 — Release Hardening: Tasks

> Integration verification for the 0.2.1 product baseline. Some checks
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
      `ShowcaseSystemInstall.tsx:35`, `showcaseModel.ts:636`. The release
      page itself is empty today (task 14).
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
- [ ] 13. Rebuild the five release assets from the final merge commit. The
      staged artifacts name revision `36b6802` and lack the `027dd98` English
      interface. After the build: check `SHA256SUMS`, the revision in each
      embedded `release.json`, and list the archive members for local paths
      and `.kiro/settings/cli.json`.
      — _REQ-146, REQ-151 (archive check); P1-1, P2-1_
- [ ] 14. Publish: update the GitHub repository and create the Release that
      the manifest URLs point at
      (`github.com/leftlive/signal99/releases/download/v0.2.1/`), with the
      Showcase deployed as the static offline site. Nothing is pushed; the
      public repository has no Release.
      — _REQ-146, REQ-149, REQ-171; P1-1, P1-2_
- [ ] 15. Upgrade check from 0.2.1 in an isolated Crew gateway: compare chat
      history, channel and shift rules before and after, and open an earlier
      receipt's evidence link. Also exercise one interrupted runtime upgrade.
      Not run on the candidate; the code does not touch the chat slot.
      — _REQ-164, REQ-152, REQ-154; T1, P1-3_
- [ ] 16. Rerun the integrated package with real accounts and Gatekeeper:
      Kiro Crew with the real gateway, the unnotarized Mac ZIP first-launch
      path on Apple Silicon and Intel, Claude Code and Codex CLI accounts
      and native `PermissionRequest` events. Record each as real machine or
      stand-in. The Mac release is ad-hoc signed and not notarized. Items
      still pending from the earlier gateway run: real Crew
      natural-language chat, listening by ear, pointer pass-through over a
      wallpaper.
      — _REQ-172; P1-1_
