# SIGNAL-99 Mac Pager (Spec 06)

Menu-bar pager. Thin AppKit shell: the LCD, lamps and five keys are drawn only by a
WKWebView (never natively). Native owns the panel, menu extra, audio, SSE liveness,
settings and the login item. Requires macOS 14, Swift 6.

The transparent D1 receiver uses a 340 × 230 point window and the same 1200 × 812
shell and hit regions as Web and Crew. The bundled page uses the live event stream
when the HTML route is unavailable. When the server is unreachable it shows link
loss and continues probing. Both fallback cases use the CSS and PNG embedded
from the signed app's resources, so the shell loads without HTTP.

## Build and run

```sh
npm ci                        # run at repo root with Node 24
cd apps/mac
swift build -c release        # compile check
swift test                    # native unit tests
./build-app.sh                # -> dist/Signal99Pager.app (ad-hoc signed)
open dist/Signal99Pager.app   # or run dist/Signal99Pager.app/Contents/MacOS/Signal99Pager to see logs on stderr
```

No Dock icon (`LSUIElement`). Look for `S99` in the menu bar. Logs hold ids and decisions only.

## First launch (no notarization)

This machine has only an Apple Development certificate, so the app is ad-hoc signed.
Gatekeeper may refuse a copy that came from elsewhere: **right-click the .app, then Open**,
or build from source as above. Notarization and Developer ID are out of scope.
Launch at login uses `SMAppService.mainApp` and only works reliably from a copy in
`/Applications`; from `dist/` the checkbox stays off if macOS refuses.

## Servers: mock on 8788, real on 8787

- Default server is `http://127.0.0.1:8787` (the real SIGNAL-99 server). On the dev
  machine 8787 may already be another process.
- `node mock-sse-server.mjs` serves `/api/stream/:ch` on **8788** (init, one PASS after 1.5 s,
  heartbeats). Env: `PORT`, `HEARTBEAT_MS`, `AUTO_PAGE=0`. Extra page:
  `curl -X POST 127.0.0.1:8788/api/page -d '{"code":"911","text":"PROD DOWN","link":"http://127.0.0.1:8788/evidence/demo/d1/"}'`
- Point the app at it: menu `S99` > Settings > Server, or
  `defaults write live.left.signal99.pager signal99.serverBaseURL http://127.0.0.1:8788`.
- The mock has no `/api/pages/*`, so ACK/LOG are local-only (audio stops, nothing claims a
  server write). A spec 05 server stores them.

## Placeholder vs live `/pager`

On launch and on every settings change the app takes one config snapshot
(`ReceiverConfig {serverBase, channel}`) and GETs `{server}/pager?ch={channel}`. The live
route needs 2xx **and** the `X-Signal99-Receiver: 1` header the SIGNAL-99 server sets on
`/pager`, so an unrelated service on the port is not shown. Otherwise the app loads
`Resources/pager-placeholder.html` with base URL `{server}/pager?ch=` (same origin, same
`signal99` bridge). Switching is a URL change only: panel flags, size, menu extra and audio
do not change.

Live readiness and recovery (item #23 review): each load is one attempt: a fresh 128-bit
random token added to the URL as `rx=`, its `WKNavigation`, kind and config generation. The
attempt is registered before the load starts. Every callback first proves ownership by an
exact path + query match, token included, and only then updates the attempt. Callbacks for any other navigation or generation are ignored.
The probe must see the marker and a final URL, after redirects, that is still the receiver
URL. The phase is `loadingLive` until this attempt's main-frame response passes the same
marker check and this navigation's `didFinish` arrives within 10 s; only then is it `live`.
Only the one main-frame load the loader started for its current attempt is allowed. A reload
or a script navigation, even to the same URL, is cancelled as unregistered, and only the
first main-frame response after that load counts. Consecutive real live failures continue the
backoff (5, 10, 30, 60 s); a ready live document or a settings change resets it. A bad response, a load error, the timeout, or a
web-process exit falls back to the placeholder. While on the placeholder the app re-probes
after 5 s, 10 s, 30 s, then every 60 s. A settings change restarts the cycle.

Trust (item #23 review): one rule for bridge messages, navigation, and the source of link
clicks. The frame must be the main frame showing `{server}/pager?ch={channel}` of the
current snapshot, with the server's security origin. Subframes and other URLs are cancelled.
Link clicks open in the default browser only from that frame and through the evidence guard.
`/evidence/` links must be on the configured server (loopback names are one host).
`nativeReady` config is set only in that document.

JS bridge (`window.webkit.messageHandlers.signal99`, JSON): `ack {signalId}`,
`snooze {signalId}`, `log {signalId}`, `openEvidence {url}`, each with `gen`, the
generation from `nativeReady`. Each applied config gets a strictly increasing generation.
A message is accepted only from the trusted frame **and** with the current `gen`, and it is
handled under the snapshot captured at receipt. It must also come from the loader's current,
finished document (same tokenized attempt URL and generation); that applies to writes and to
`openEvidence`. Link clicks are bound to the current document the same way. The generation
is checked again right before each POST. The native SSE stream and every POST result
carry their generation too, and anything stale is dropped. Unknown types are ignored.
`ring` was removed: native is the only sound owner and rings from its own SSE for new signals
only (never on `init`). This deviates from Spec 06 REQ-117, which still lists `ring`.
Native injects `window.__signal99Native = {type:"nativeReady", serverBase, channelId}`.

ACK/LOG results (item #23 review):

| Result | When | Local mark |
|---|---|---|
| confirmed | 2xx with `{"page"}` for that id | dropped; server record adopted |
| local-only | 404 from a server that never showed page state (spec 04) | kept, never retried |
| not-found | 404 `{"error":"not_found"}` | dropped, page removed |
| pending-sync | no answer, 408/429/5xx, 2xx without a page, bare 404 from a page-capable server | kept, retried |
| retries-exhausted | `pending-sync` on the 5th POST | kept, no more automatic retries |
| rejected | other 4xx | dropped |

Retry rule: at most one POST in flight per page. A press while one is in flight is answered
`busy`, and the fallback LCD disables ACK/LOG for that page until native answers. Automatic retries run only when an `init`
arrives (stream connect or reconnect) from a server with page routes. A mark gets at most 5
POSTs counting the user's press. When retries are exhausted, the fallback LCD shows
`SYNC STOPPED - PRESS AGAIN` and keeps that action's key enabled; pressing it is a manual retry
that restarts the count at 1. A 2xx that arrives after its page was removed is ignored, so
it never brings the page back. Marks for pages
absent from the server's `init` are dropped. Native sends each result to the fallback LCD
(`window.__signal99Result`) and, when that document is ready, its current marks
(`window.__signal99Sync`). Both go only into the current, finished, trusted placeholder.

Page state (item #23 review): `PageStore` keeps the server's records (`init.pages`, `page`
events, and the page returned by our own ACK/LOG POST) separate from local marks the server
has not confirmed (unreachable server, or a spec 04 server without page routes). The menu
shows those as "acked locally, not synced"; they are re-sent on the next `init` and dropped
once the server reaches them. The lifecycle is one-way (ringing -> acked -> resolved) and
resolved is terminal. A page ACKed or resolved on another host loses its native snooze and
stops its sound. ACK, LOG, RETRY and SNOOZE act on their target page only. They
cancel that page's snooze and stop playback only if `Beeper.owner` is that page. `Beeper`
sets `owner` (`.signal(id)` or `.alarm`) only when a new playback really starts, so an alarm
that takes over the player owns it. A suppressed duplicate, a player that can't be created, or
`play() == false` keeps the previous player and owner. The global `stop()` clears both. The fallback LCD follows the same rules. It also shows spec 04 `signal`
events as local ringing records. A key press sets nothing by itself: the LCD shows `(SENT)` only
when native reports it started a POST (user press or automatic retry), then the reported result:
`(LOCAL)`, `(PENDING SYNC)`, `(SYNC STOPPED - PRESS AGAIN)`, or `BUSY` / `ACK REJECTED` /
`LOG REJECTED` for 5 s. A page that leaves the list (LOG confirmed, spec 04 local-only LOG,
not found) is removed from the pending order. The next older pending page shows, and a 5 s
footer receipt names what happened. Order: real pending pages first (newest first), then LOGs
that are in flight or retryable. A failed or exhausted LOG never hides a page that still needs
attention. A separate `RETRY n` key in the footer retries the newest `pending-sync` or
`retries-exhausted` write (ACK or LOG) even while another page is on the LCD. Spec 04
local-only marks are never in that queue.

## Window flag dump (task 1, this machine)

```
level=.statusBar rawValue=25 collectionBehavior=[.canJoinAllSpaces, .fullScreenAuxiliary]
styleMask=[.borderless, .nonactivatingPanel] isFloatingPanel=true hidesOnDeactivate=false size=340x230
CGWindowList: owner=S99 Pager layer=25 bounds 340x230
```
Check any time: `swift scripts/dump-windows.swift` while the app runs.

## Open Console

Fixed 1280x720 content (16:9), loading `{server}/?channel={channel}`. 1280x720 is exactly
2x the 640x360 integer-scale grid the web instrument is authored on, so native never scales,
letterboxes or reflows. Not resizable, not always-on-top. The app stays `.accessory`.

## Settings

The S99 menu has a Settings submenu for server URL, channel ID, launch at login, and
**Show Dan on desktop**. Changing the server or channel reconnects SSE and reloads the
Receiver and Console. Launch at login reports `SMAppService.mainApp` status.

Dan appears as a transparent floating panel. Drag the sprite to move it or click it to
bring forward the existing Receiver. The checkbox applies immediately and persists in
`UserDefaults` under `signal99.showDan`, which defaults to off. Dan plays the shared
160 × 160 sprite sequence for new pages from the native Receiver stream and shows its
link state. The app loads the animation and images from the bundle when Dan is shown.
Dan itself is silent.

To package a separate candidate without sharing the installed pager's preferences, use
a new output path and bundle identifier.

```sh
SIGNAL99_BUNDLE_ID=live.left.signal99.pager.dancandidate \
  SIGNAL99_APP_OUTPUT="$PWD/dist/Signal99Pager-Dan.app" ./build-app.sh
```

## Alarm behaviour

Link lost = stream not open or silent for 40 s. OP STALE = spec 05 `liveness.operator`
older than 45 s (server clock). One 404 beep on entering either, re-armed after recovery.
OP NONE never beeps. Before the first successful connect, the alarm waits 40 s so launching
without a server does not beep immediately.

## Freeze fallback

Target 2026-11-30 evening. If this app is late or fails on the demo machine, the submission
is the web console with Document PiP; this app is extra.

## Known blockers / limits

- `/pager` now exists on `feat/pager-mac-integration` (item #23, docs/pager-integration). The trust,
  readiness, config, recovery and state rules above were added after that run and have not been
  built or run (static review only).
- No spec 05 server was run locally, so `init.pages`, `page` events, `liveness` and the
  server ACK/resolve path are covered by parser unit tests only.
- Audio is verified as `AVAudioPlayer.play() == true` plus waveform unit tests, not by ear.
- Launch-at-login toggle was not exercised (would register a login item on this machine).
