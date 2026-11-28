# Spec 06 — Native Mac Pager: Requirements

> A stay-resident macOS shell around SIGNAL-99. The pager LCD is a
> WKWebView of the same `/pager` receiver the judge page uses — not a
> SwiftUI-drawn copy of the hardware. Native owns window chrome, menu bar,
> launch-at-login, and an audio bridge that can ring without a user
> gesture. REQ numbering continues from spec 05 (REQ-90–107). Spec 05
> lives on GitHub `main` at `7682871` (`.kiro/specs/05-trust-resume`);
> this spec consumes that contract and does not re-open it.

## Background

- Spec 02's Document PiP is the browser stand-in. Safari and Firefox do
  not support it. The product form is a Mac menu-bar pager (progress
  pointer, 2026-11-27).
- A 2026-11-28 spike (`apps/mac` on worktree `mac-pager-spike`) proved
  the window flags: ring audible, panel follows Spaces, fullscreen overlay
  at `NSWindow.Level.statusBar` (raw 25). That spike **drew the LCD in
  SwiftUI**. This spec replaces that drawing with WKWebView and keeps the
  flags. The spike is provenance, not the source of truth.
- AGY V4 is server-instrument only right now. `/pager` (pixel-art
  receiver) does not exist yet. The Mac app must ship a bundled
  placeholder that speaks the same JS bridge, then swap the URL for the
  live route without touching native chrome.
- Spec 05 moved page state to the server (`GET/POST /api/pages/…`, SSE
  `init.pages` + `page` events). This worktree's local `main` is still
  spec 04. Until a spec 05 server is up locally, implementation tasks may
  use the spike mock at `apps/mac/mock-sse-server.mjs` as a stand-in.

## Glossary

- **Native shell**: the macOS process. It owns the panel, the console
  window, the menu extra, settings, login item, SSE liveness, and audio.
- **Receiver**: the HTML document shown in the pager WKWebView — live
  `{server}/pager?ch={channelId}` or the bundled placeholder.
- **JS bridge**: `WKScriptMessageHandler` named `signal99`. The only
  channel from the receiver to native (keys, ring requests, evidence
  URLs). Native never scrapes the DOM.
- **Judge / instrument**: the 16:9 web console. Logical canvas 1280×720,
  authored on a 640×360 integer-scale pixel grid at 2×. Native opens it
  in a fixed-size window; it does not reflow.
- **Page**: a PASS telegram with server-side state (spec 05). Pending =
  `ringing` or `acked`. Resolved = `done` or `logged`.
- **Telegram**: `<CODE> <TEXT>`, 5–40 characters (steering
  `pager-protocol`).

## Requirements

### Native / webview split

- **REQ-108**: THE MAC APP SHALL be a thin native shell. THE PAGER LCD
  APPEARANCE SHALL be rendered only inside a WKWebView. Native SHALL NOT
  redraw the LCD, the urgency lamp, the silkscreen, or the three keys in
  SwiftUI or Core Graphics. The spike's `PagerView.swift` SHALL NOT ship
  in the product.
- **REQ-109**: THE RECEIVER SHALL be the same `/pager` route the judge
  page uses for the hardware view, loaded as
  `{serverBase}/pager?ch={channelId}`. Native chrome (panel flags, size,
  menu extra, audio, settings) SHALL NOT change when that URL starts
  existing.
- **REQ-110**: UNTIL `/pager` exists, THE APP SHALL load a bundled
  placeholder HTML document that implements the same JS bridge contract
  (REQ-117). Switching from the placeholder to the live route SHALL be a
  URL change only (a constant or UserDefaults override). Native SHALL NOT
  grow a second drawing path to cover the gap.

### Pager floating window

- **REQ-111**: THE PAGER SHALL be an `NSPanel` of content size **320×220**
  points, `LSUIElement` / `NSApplication.ActivationPolicy.accessory` (no
  Dock icon). Exact window flags, proven by the 2026-11-28 spike and
  required here:

  | Flag | Value |
  |---|---|
  | `level` | `NSWindow.Level.statusBar` (rawValue **25**) |
  | `collectionBehavior` | `[.canJoinAllSpaces, .fullScreenAuxiliary]` |
  | `styleMask` | `[.borderless, .nonactivatingPanel]` |
  | `isFloatingPanel` | `true` |
  | `hidesOnDeactivate` | `false` |

  Native SHALL keep the panel stay-resident, always on top of normal and
  fullscreen apps, and present on every Space. THE PANEL SHALL be movable
  by its background. Closing the panel SHALL hide it; Quit in the menu
  extra SHALL terminate.

### Menu bar

- **REQ-112**: THE APP SHALL install an `NSStatusItem`. Its title or
  attributed title SHALL show channel status as:

  | Condition (first match wins) | Appearance |
  |---|---|
  | Link lost or operator stale (REQ-119, REQ-120) | idle glyph, **strikethrough** |
  | At least one pending page with code `911` | **red** (`--alert-911` `#EF4444`) |
  | At least one pending page, none `911` | **amber** (`--lcd-amber-on` `#F59E0B`) |
  | Otherwise (idle, link ok) | **grey** (`--muted` `#6B7280`) |

  No emoji. Monospaced title, e.g. `S99` plus a status mark.
- **REQ-113**: A LEFT CLICK on the status item SHALL open a menu whose
  first section is the **pending list** (code, telegram text, age). A
  click on one item SHALL open that page's evidence URL in the **default
  browser** (`NSWorkspace.shared.open`), never inside either WKWebView.
  Items without a `link` SHALL be listed but not open a URL. An empty
  list SHALL show `No pending pages`.
- **REQ-114**: THE MENU SHALL include **Open Console**. That item SHALL
  open a separate, **fixed-size** 1280×720-point WKWebView window loading
  the judge / instrument page (`{serverBase}/?channel={channelId}` until
  a dedicated instrument path exists). The window SHALL be 16:9, closable,
  not always-on-top, and SHALL NOT resize, zoom, or reflow. Larger
  physical screens SHALL NOT enlarge this window; letterboxing is a web
  app concern, not a native one. The app SHALL stay `.accessory` (no Dock
  icon) while the console is open.

### Native audio and the JS bridge

- **REQ-115**: THE APP SHALL synthesize 911 / 404 / 200 / 001 beep
  patterns in-process (AVAudioPlayer / AVAudioEngine of generated PCM).
  No audio files, no copyrighted samples. Patterns match spec 02:

  | Code | Pattern |
  |---|---|
  | 911 | Triple, 2400 Hz square, 120 ms on / 80 ms off |
  | 404 | Double, 2800 Hz square, 120 ms on / 120 ms off |
  | 200 | Double short, 2000 Hz, 70 ms on / 100 ms off |
  | 001 | Single, 2000 Hz, 150 ms |

  Key click is optional (3500 Hz, 20 ms). DROP is silence.
- **REQ-116**: BECAUSE WKWebView autoplay is blocked without a gesture,
  THE RECEIVER SHALL NOT play pager audio itself when hosted natively.
  Native SHALL be the single sound owner: it rings from its own SSE
  (REQ-119) for each new PASS signal, plus SNOOZE re-rings and the
  REQ-120 alarms, with no user gesture required after launch. The
  receiver SHALL NOT request rings (amended in item #23: an earlier
  `ring` bridge message made a relaunch re-ring already-pending pages
  from a second source).
- **REQ-117**: THE JS BRIDGE SHALL be `window.webkit.messageHandlers.signal99`
  with JSON bodies. Required messages from the receiver:

  | `type` | Fields | Native action |
  |---|---|---|
  | `ack` | `signalId` | POST ack (REQ-122); stop audio; cancel snooze |
  | `snooze` | `signalId` | local silence 15 min (10 s if channel is `demo`); re-ring the same code; no HTTP |
  | `log` | `signalId` | POST resolve `logged` (REQ-122); stop audio; cancel snooze |
  | `openEvidence` | `url` | open in default browser if the URL is an allowed evidence link (spec 04) |

  Unknown `type` values, including the retired `ring`, SHALL be ignored.
  Every message SHALL carry `gen`, the config generation from
  `nativeReady`; native SHALL refuse a message whose `gen` is not the
  current one, or that does not come from the main frame of the trusted
  receiver URL `{serverBase}/pager?ch={channelId}` (item #23). Native
  injects a one-shot `nativeReady` config (`serverBase`, `channelId`,
  `generation`) via `WKUserScript`, only into that document, so the
  placeholder knows where it is. The live `/pager`
  route uses the same handler name so the swap in REQ-110 does not fork
  the bridge.
- **REQ-118**: ACK, SNOOZE, and LOG in the receiver SHALL go through the
  bridge (REQ-117), not through in-page `fetch`, when the document is
  hosted natively. In a normal browser the same `/pager` document MAY
  POST itself (spec 05). Native POSTs SHALL use the same HTTP APIs the
  web console uses (REQ-122). Spec 05 ACK is idempotent; native SHALL
  still be the single writer from this process so the beeper stops.

### Disconnect detect

- **REQ-119**: THE NATIVE SHELL SHALL subscribe to
  `GET /api/stream/{channelId}` itself (separate from the receiver's
  EventSource). It SHALL treat the link as lost when the stream is not
  open, or when no SSE event (including `heartbeat`) has arrived for
  **40 seconds** (spec 05 REQ-97). Operator stale SHALL use spec 05's
  45-second freshness on `liveness.operator` when that field is present.
- **REQ-120**: ON THE TRANSITION into `LINK LOST` or `OP STALE`, native
  SHALL play one 404 pattern even if the webview is quiet or has never
  received a gesture. It SHALL NOT repeat while the state persists, and
  SHALL re-arm only after the state has recovered to ok. `OP NONE`
  (never seen) SHALL NOT alarm. Native SHALL apply this even when the
  receiver's JS has stalled.

### Settings

- **REQ-121**: SETTINGS SHALL be exactly three values, persisted in
  `UserDefaults`:

  | Key | Default |
  |---|---|
  | Server base URL | `http://127.0.0.1:8787` |
  | Channel ID | `demo` |
  | Launch at login | off |

  Launch at login SHALL use `SMAppService.mainApp`. THE MAC CLIENT SHALL
  NOT edit shift instructions, Dan animation, triage rules, or any other
  server/web setting. Changing server or channel SHALL reconnect SSE and
  reload both WKWebViews.

### APIs the shell consumes

- **REQ-122**: THE SHELL SHALL speak the live stream contract
  `GET /api/stream/:channelId` (`init`, `signal`, `heartbeat`; reconnect
  backoff 1 s → 2 s → 5 s, max 30 s — spec 01 REQ-05/07, spec 02 REQ-45).
  WHEN spec 05 pager-state endpoints are present, it SHALL also use:

  | Method | Path | Use |
  |---|---|---|
  | GET | `/api/pages/:channelId` | pending list restore |
  | POST | `/api/pages/:channelId/:signalId/ack` | ACK |
  | POST | `/api/pages/:channelId/:signalId/resolve` | LOG body `{ "resolution": "logged" }` |

  and SHALL honor SSE `init.pages`, `page` events, and `liveness` /
  `health` on `init` / `heartbeat` / `signal` (spec 05 REQ-90–92, 96–98,
  107). WHEN those endpoints 404 or the local server is spec 04-only,
  native SHALL still ring from PASS `signal` events, keep a local pending
  list from this session, and treat ACK/LOG as local (stop audio; do not
  claim a server write). Tasks MAY point the app at
  `apps/mac/mock-sse-server.mjs` until a spec 05 server is up.
- **REQ-123**: EVIDENCE URLS native opens SHALL pass the same safety
  check the web console uses (spec 04 REQ-75): http(s), and `/evidence/`
  only under the configured channel. Anything else SHALL NOT be opened.

### Distribution

- **REQ-124**: THIS MACHINE has only an Apple Development certificate.
  THE APP SHALL be ad-hoc or Development-signed. THE MAC README SHALL
  tell the operator to **right-click → Open** the first time, or to
  build from source. Notarization and Developer ID are out of scope.
  `LSMinimumSystemVersion` SHALL be 14.0 (spike baseline).

## Non-goals (this spec)

- WidgetKit (optional later, read-only glance of pending count / last
  telegram). Not in this freeze.
- Notarization, Developer ID, App Store, sandbox entitlements beyond
  what WKWebView + loopback HTTP need.
- Dan scene, V4 instrument visuals, `/pager` pixel art — those belong to
  AGY / CODEX. This spec only hosts the document they produce.
- Editing `apps/web`, `apps/server`, `packages/mcp-server`,
  `packages/duty`, or `frontend-design` except as read-only contract.
- Shift-directive editor, Chaos Simulator, Noise Graveyard, and triage
  controls on the Mac client (they live on the console page).
- Rewriting the spike as the product. Reuse its window flags, SSE client
  shape, and mock; replace the SwiftUI LCD.

## Freeze

Target: **2026-11-30 evening**. If the native app is late, the submission
keeps **web + Document PiP**; the Mac app is extra, not a blocker.
