# Spec 06 — Native Mac Pager: Tasks

> Implementation order for Kiro after this spec lands. Each task:
> implement, `swift build` clean, verify on this machine, commit as
> `Spec 06: <what> (Kiro, REQ-xx)`. Do not edit `apps/web`,
> `apps/server`, `packages/*`, or `frontend-design`. Do not invent a
> SwiftUI LCD. Do not rebase onto `feat/spec05-trust-resume` or
> `ian/frontend-design`. Freeze target: **2026-11-30 evening**. If late:
> keep web + PiP; this app is extra.

> Spike to copy flags and SSE from (read-only):
> Worktree `mac-pager-spike`, under `apps/mac`.
> Product code lives in this repo at `apps/mac/**` once task 1 lands.

## Tasks

- [x] 1. Scaffold `apps/mac` as a Swift 6 / macOS 14 executable
      (`Package.swift`, `Info.plist` with `LSUIElement`,
      `NSAllowsLocalNetworking`, bundle id `live.left.signal99.pager`).
      Port **window flags only** from the spike `PagerPanel.swift`
      (level `.statusBar` raw 25, `.canJoinAllSpaces` +
      `.fullScreenAuxiliary`, borderless nonactivating panel, 320×220).
      Accessory policy, menu extra stub, Quit. **No SwiftUI LCD.**
      Empty `WKWebView` in the panel is enough. `swift build -c release`
      succeeds. Record the flag dump in the Mac README.
      — _REQ-108, REQ-111, REQ-124_
      — done in c3230dc, evidence: `apps/mac/README.md` (window flag dump) and `apps/mac/SPEC06-VERIFICATION.md` (a). Panel size later changed from 320×220 to 340×230, superseded by 78fde10.

- [x] 2. Bundled placeholder HTML + JS bridge (`Resources/pager-placeholder.html`,
      `JSBridge.swift`). Handler name `signal99`. Placeholder paints a
      minimal LCD (plain HTML/CSS, not native drawing) and posts
      `ack` / `snooze` / `log` / `openEvidence` (item #23: `ring` retired,
      native is the single sound owner; messages carry `gen`). Native injects
      `nativeReady {serverBase, channelId}` via `WKUserScript`. Load
      `{serverBase}/pager?ch={channelId}` when that URL returns 2xx,
      otherwise the placeholder. Switching the URL must not change
      panel flags, size, or menu extra.
      — _REQ-109, REQ-110, REQ-117_
      — done in 46cf8c6, evidence: `apps/mac/Resources/pager-placeholder.html`, `apps/mac/Tests/Signal99PagerTests/BridgeTests.swift`, `apps/mac/README.md` (Placeholder vs live `/pager`). Superseded in part: the `ring` message was retired by c9c7a0c, and the placeholder is now the D1 shell (78fde10).

- [x] 3. Native audio (`Beeper.swift`): square-wave PCM for 911 / 404 /
      200 / 001 per the spec 02 table. Unit-test the pattern table
      (frequencies, on/off durations, no files). Native rings from its own
      SSE with no user gesture (item #23: no bridge `ring`). SNOOZE: stop,
      timer 15 min (10 s on channel `demo`), re-ring same code.
      — _REQ-115, REQ-116, REQ-118_
      — done in d32c7fc, evidence: `apps/mac/Tests/Signal99PagerTests/BeeperTests.swift`, `apps/mac/SPEC06-VERIFICATION.md` (b, c). Bridge `ring` retired by c9c7a0c; native rings from its own SSE. Audio was checked by log and waveform tests, not by ear.

- [x] 4. Native SSE client (spike parser: do not use `bytes.lines`).
      Connect to `{base}/api/stream/{channelId}`, backoff 1→2→5→30 s.
      Accept nested `signal.triage` and top-level `triage`. Until a
      spec 05 server is local, point at `apps/mac/mock-sse-server.mjs`
      (`127.0.0.1:8788`). Pending list from PASS events; DROP silent.
      — _REQ-119, REQ-122_
      — done in 993868c, evidence: `apps/mac/Tests/Signal99PagerTests/StreamTests.swift`, `apps/mac/SPEC06-VERIFICATION.md` (d, backoff 1, 2, 5, 30 s).

- [x] 5. Disconnect detect (`Liveness.swift`): link lost when SSE not
      open or no event for 40 s; `OP STALE` when spec 05 `liveness` is
      present and operator age > 45 s. One 404 beep on enter, re-arm
      on ok; `OP NONE` does not beep. Works with the webview quiet.
      Menu extra: idle grey / pending amber / 911 red / strikethrough
      when lost or stale.
      — _REQ-112, REQ-119, REQ-120_
      — done in f59d276, evidence: `apps/mac/Tests/Signal99PagerTests/LivenessTests.swift`, `apps/mac/SPEC06-VERIFICATION.md` (d). The 40 s silence path is covered by unit tests, not waited out.

- [x] 6. Page API + keys. `ack` → `POST /api/pages/:ch/:id/ack`. `log`
      → `POST /api/pages/:ch/:id/resolve` `{ "resolution": "logged" }`.
      `snooze` stays local. 404 from those routes → local-only
      transition, still stop the beeper. When spec 05 `init.pages` /
      `page` events exist, they replace the session-local list.
      Evidence clicks: spec 04 allow-list, then `NSWorkspace.open`.
      — _REQ-113, REQ-118, REQ-122, REQ-123_
      — done in e396ac5, evidence: `apps/mac/Tests/Signal99PagerTests/EvidenceTests.swift`, `apps/mac/SPEC06-VERIFICATION.md` (c, local-only ACK/LOG against the mock), `apps/mac/README.md` (ACK/LOG results). The server ack/resolve path was covered by parser unit tests only in the verification log.

- [x] 7. Menu pending list (code, text, age) from the page store.
      Item click opens evidence in the default browser, never in a
      webview. Empty copy: `No pending pages`.
      — _REQ-113_
      — done in 4c8802d, evidence: `apps/mac/SPEC06-VERIFICATION.md` (f).

- [x] 8. Open Console: separate `NSWindow` content size **1280×720**,
      not resizable, not always-on-top, not letterboxed by native.
      Load `{serverBase}/?channel={channelId}`. App stays `.accessory`.
      Closing it leaves the pager panel running. Document in the Mac
      README that 1280×720 is 2× a 640×360 integer-scale grid.
      — _REQ-114_
      — done in 4c8802d, evidence: `apps/mac/SPEC06-VERIFICATION.md` (e: window 1280×752 including title bar, not resizable), `apps/mac/README.md` (Open Console).

- [x] 9. Settings submenu: server base URL, channel ID, launch at
      login (`SMAppService.mainApp`). Persist URL and channel in
      `UserDefaults`. Apply → reconnect SSE and reload both webviews.
      No directive editor, no Dan, no triage controls.
      — _REQ-121_
      — done in 18d8f0f, evidence: `apps/mac/README.md` (Settings), `apps/mac/SPEC06-VERIFICATION.md` (g, partial: the login-item toggle was not exercised). "No Dan" superseded by 64db667, which added the Show Dan checkbox.

- [x] 10. Mac README: build (`swift build` / wrap `.app`), right-click
      Open (no notarization, Apple Development only), mock on 8788 vs
      real server on 8787, placeholder vs live `/pager` swap, freeze
      fallback (web + PiP if this app misses 2026-11-30 evening).
      — _REQ-124_
      — done in 148a004, evidence: `apps/mac/README.md`.

- [ ] 11. Verification on this machine: (a) flag dump still level 25 +
      both collection behaviors; (b) mock PASS rings without a click;
      (c) ACK/SNOOZE/LOG through the bridge stop/restart audio;
      (d) kill mock → strikethrough + one 404 beep within 40 s;
      (e) Open Console is 1280×720 and does not resize; (f) pending
      item opens evidence in Safari/Chrome, pager webview stays on
      `/pager` or placeholder; (g) launch-at-login checkbox matches
      `SMAppService` status. Record in `apps/mac/README.md` (or
      `SPEC06-VERIFICATION.md` if the log is long).
      — _REQ-108–124_
      — Not done: `apps/mac/SPEC06-VERIFICATION.md` records (g) as PARTIAL (login-item toggle not exercised), and lists the `/pager` live route, spec 05 server paths, audio by ear and fullscreen overlay as not tested. The log predates the D1 shell (78fde10). Later records (`docs/verification/crew-0.2.1.md`, `docs/verification/onboarding.md`) cover native receive, ACK and install on real Macs, but contain no repeat of checks (a), (e) or (g).
