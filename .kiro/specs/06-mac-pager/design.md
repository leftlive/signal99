# Spec 06 — Native Mac Pager: Design

## Why this shape

The Mac app is the product form of the pager. Spec 02's Document PiP is a
browser stand-in; the spike proved a 320×220 `NSPanel` can sit on every
Space and over fullscreen at level 25. Two ways to fill that panel:

1. **Draw the LCD in AppKit / SwiftUI** (what the spike did). Fast to
   prove window flags. Every pixel of the hardware look then forks from
   the web receiver. Dan, V4 instrument, and `/pager` pixel art would
   have to be redrawn in Swift.
2. **Native is chrome only. WKWebView loads the same `/pager` document
   the judge page uses for the receiver.** Window flags, menu extra,
   login item, and audio stay native. Appearance stays one HTML/CSS
   source. WKWebView will not autoplay, so native still has to own the
   beeper.

Chosen: (2). The spike's flags and SSE client are reused. Its
`PagerView.swift` LCD is deleted. Until AGY/CODEX ship `/pager`, a
bundled placeholder speaks the same JS bridge so Kiro can finish the
shell without waiting on pixel art.

This spec does **not** rebase onto `feat/spec05-trust-resume` or
`ian/frontend-design`. It reads spec 05 from GitHub `main` `7682871`
and the live `GET /api/stream/:ch` contract. Implementation against a
spec 04-only local server uses the spike mock as a stand-in.

## Provenance (spike, 2026-11-28)

Spike worktree `mac-pager-spike`, under `apps/mac`.
Owner confirmed: ring audible; window follows Spaces; fullscreen probe
passed at level 25.

Exact flags, copied from `Sources/Signal99Pager/PagerPanel.swift` and
required by REQ-111:

```
level            = NSWindow.Level.statusBar   // rawValue 25
collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
styleMask        = [.borderless, .nonactivatingPanel]
isFloatingPanel  = true
hidesOnDeactivate = false
LSUIElement      = true
activationPolicy = .accessory
content size     = 320 × 220
```

CGWindowList on this machine listed `S99 Pager` at layer 25 over
`FullscreenProbe` (2560×1440, `.fullScreenPrimary`, layer 0). Do not
lower the level to `.floating` (3): that failed the overlay requirement
in the spike notes.

## Surfaces

```
┌─ menu extra (NSStatusItem) ──────────────────────────────┐
│  S99   grey | amber | red | strikethrough                │
│  ┌ pending 911 STRIPE…     → default browser             │
│  ├ pending 200 BUILD GREEN → default browser             │
│  ├ Open Console            → 1280×720 instrument window  │
│  ├ Settings: URL / channel / launch at login             │
│  └ Quit                                                  │
└──────────────────────────────────────────────────────────┘

┌ pager NSPanel 320×220, level 25, all Spaces ┐
│  WKWebView                                  │
│   live:  {base}/pager?ch={channelId}        │
│   else:  bundled pager-placeholder.html     │
│  JS bridge: ring / ack / snooze / log /     │
│             openEvidence                    │
└─────────────────────────────────────────────┘

┌ console NSWindow 1280×720, not on-top, not resizable ┐
│  WKWebView  {base}/?channel={channelId}              │
│  16:9. Logical canvas 1280×720 = 640×360 grid @ 2×.  │
│  Native never reflows. Web app letterboxes if needed.│
└──────────────────────────────────────────────────────┘
```

The 640×360 grid is a **web** contract (V4 instrument). Spec 06 honors
it by locking the Open Console content size at exactly 2× that grid
(1280×720). Native does not scale, letterbox, or reflow. If the web app
later mounts the instrument at another path, only the URL string
changes.

## Component tree (Swift 6, macOS 14, AppKit)

```
apps/mac/
  Package.swift                 # executable Signal99Pager, macOS 14
  Info.plist                    # LSUIElement, ATS local-network
  README.md                     # right-click Open; build from source
  Resources/
    pager-placeholder.html      # same JS bridge as live /pager
  Sources/Signal99Pager/
    Entry.swift                 # @main, accessory policy
    AppDelegate.swift           # wires panel, status, SSE, settings
    PagerPanel.swift            # flags from the spike; hosts WKWebView
    ConsoleWindow.swift         # fixed 1280×720 WKWebView
    StatusItem.swift            # colours, pending menu, Open Console
    Settings.swift              # UserDefaults: URL, channel, login
    LoginItem.swift             # SMAppService.mainApp
    SSEClient.swift             # EventSource; backoff 1→2→5→30
    Liveness.swift              # 40 s silence, 45 s operator freshness
    Beeper.swift                # PCM square patterns, no files
    JSBridge.swift              # WKScriptMessageHandler "signal99"
    PageAPI.swift               # GET/POST /api/pages; 404 → local-only
    Evidence.swift              # spec 04 link allow-list
    Telegram.swift              # 5–40 char display helper
  mock-sse-server.mjs           # stand-in until spec 05 server is local
```

Reuse from the spike, do not rewrite as truth: `PagerPanel` flags,
`SSEClient` byte parser (blank-line delimited; `bytes.lines` drops
separators), `Beeper` WAV builder (extend to four square patterns),
`mock-sse-server.mjs`. Delete `PagerView.swift`. Change the bundle id
from `live.left.signal99.pager-spike` to `live.left.signal99.pager`.

No WidgetKit target in this spec.

## Native / webview split

```
                    ┌──────── native shell ─────────┐
 PASS SSE ─────────►│ SSEClient  → pending list     │
 heartbeat ────────►│ Liveness   → menu + alarm     │
                    │ Beeper     ← own SSE (only)   │
                    │ PageAPI    ← JSBridge.ack/log │
                    │ NSWorkspace← JSBridge.openEvi │
                    └──────────────┬────────────────┘
                                   │ WKWebView
                                   ▼
                    /pager or placeholder
                    (LCD, lamp, ACK/SNOOZE/LOG)
                    EventSource for its own paint
```

Two EventSource connections (native + receiver) are intentional.
Architecture-guards forbid polling, not a second subscriber. Native
must ring `LINK LOST` / `OP STALE` when the webview is quiet or hung
(REQ-120). The receiver must paint the LCD from the same SSE the
browser `/pager` will use, so swapping the URL does not invent a native
injection protocol.

The receiver **does not** `fetch` ACK/LOG while hosted natively. It
posts to `signal99`. Native performs the HTTP write so the beeper and
the menu list cannot desync from a fetch the shell never saw.

SNOOZE has no spec 05 endpoint (web console is local, 15 min / 10 s
demo). Native stops audio, starts a timer, re-rings the same code. The
page stays `snoozed` on its own state machine.

## Item #23 amendments (single sound owner, trust, results)

- Native is the only sound owner. `ring` was removed from the bridge: native rings from its
  own SSE for new PASS signals, SNOOZE re-rings and REQ-120 alarms. Neither receiver
  document asks it to ring.
- Every applied config (launch, settings change) is a `ReceiverConfig` snapshot with a
  strictly increasing `generation`. The bridge, navigation, evidence guard, page API,
  SNOOZE, native SSE and async POST results all check it. `nativeReady` carries
  `generation`, and receivers echo it as `gen`.
- Bridge messages and link-click sources must come from the main frame of
  `{serverBase}/pager?ch={channelId}` on the server origin.
- The live route counts as ready only after the probe (marker header and final URL), the
  main-frame response of the same navigation attempt, and that navigation's `didFinish`.
- Native reports real ACK/LOG results to the trusted fallback LCD through
  `window.__signal99Result`, and sends its local marks through `window.__signal99Sync`
  when that document is ready. Details are in `apps/mac/README.md` and
  `docs/pager-integration/README.md`.

## JS bridge contract

Handler name: `signal99`. Payload: one JSON object, `type` required.

Page → native:

```json
{ "type": "ack",  "signalId": "sig_…", "gen": 3 }
{ "type": "snooze", "signalId": "sig_…", "gen": 3 }
{ "type": "log",  "signalId": "sig_…", "gen": 3 }
{ "type": "openEvidence", "url": "http://127.0.0.1:8787/evidence/demo/duty-1/", "gen": 3 }
```

Native → page (WKUserScript at document start, once):

```json
{ "type": "nativeReady", "serverBase": "http://127.0.0.1:8787", "channelId": "demo", "generation": 3 }
```

Native → fallback LCD (item #23, `evaluateJavaScript`, JSON-encoded, only into the current,
finished, trusted placeholder):

```json
window.__signal99Result({ "signalId": "sig_…", "action": "ack", "result": "confirmed|local-only|pending-sync|retries-exhausted|rejected|not-found|skipped", "state": "acked", "gen": 3 })
window.__signal99Sync({ "gen": 3, "marks": [{ "signalId": "sig_…", "state": "acked", "result": "pending-sync", "attempts": 2 }] })
```

The placeholder uses `nativeReady` plus either the mock SSE or a tiny
in-page demo so Kiro can exercise keys without `/pager`. The live route
reads `?ch=` and uses `nativeReady` only for `generation` (it must echo `gen`).

`openEvidence`: native runs spec 04 `safeEvidenceHref` (http(s),
`/evidence/{configuredChannel}/…`). Fail closed — no open.

## APIs

### Stream (spec 01, additive spec 05)

`GET {serverBase}/api/stream/{channelId}`

| Event | Native use |
|---|---|
| `init` | snapshot; `pages` → pending menu (if present); mark link ok |
| `signal` | PASS → pending; DROP ignored for menu/audio (receiver paints graveyard only if it wants) |
| `heartbeat` | refresh last-event time; `liveness` / `health` when present |
| `page` | upsert pending/resolved (spec 05) |

Nested `signal.triage` (live server) and top-level `triage` (older
docs) both count. Heartbeat every 15 s; silence > 40 s → `LINK LOST`.

### Page state (spec 05, GitHub `7682871`)

```
POST /api/pages/:ch/:id/ack                  → ringing → acked (still pending)
POST /api/pages/:ch/:id/resolve              { "resolution": "logged" | "done" }
GET  /api/pages/:ch                          same list as init.pages
```

LOG from the pager key is `logged`, never `done`. `done` is the
console / evidence-card action; the Mac pending menu opens evidence in
the browser, it does not mark handled.

When these routes 404, PageAPI records a local-only transition for this
process and does not pretend the server stored it. The mock may stay on
`init` / `signal` / `heartbeat` plus `POST /api/page` from the spike;
extending it with `pages` is optional and must not block the shell.

Default base URL `http://127.0.0.1:8787`. Spike mock is `:8788`. This
machine's `:8787` may already be another process; the README must say
so. ATS: `NSAllowsLocalNetworking` (or an exception for loopback HTTP).

## Audio

Native synthesizes PCM (spike WAV path is fine) as **square** waves
matching spec 02, not the spike's single 2000 Hz sine.

| Event | Sound |
|---|---|
| 911 PASS | Triple 2400 Hz, 120 / 80 ms |
| 404 PASS | Double 2800 Hz, 120 / 120 ms |
| 200 PASS | Double short 2000 Hz, 70 / 100 ms |
| 001 PASS | Single 2000 Hz, 150 ms |
| LINK LOST / OP STALE enter | One 404 (spec 05 REQ-99), re-arm on ok |
| DROP | Silence |
| SNOOZE fire | Same code as the snoozed telegram |

`AVAudioPlayer.play()` after launch is enough; do not wait for a click.
A mute setting is not in REQ-121; v1 always rings (the pager is the
notification surface). Do not add OS notifications (steering: no
banners).

## Settings and login item

UserDefaults:

- `signal99.serverBaseURL`
- `signal99.channelId`
- login item is `SMAppService.mainApp` status, not a bool we invent

Menu extra holds a short Settings submenu (two text fields + a checkbox),
not a preferences window that could grow a directive editor. Applying
URL or channel reloads the pager webview, the console webview, and the
SSE client.

## Failure modes

| Failure | Behavior |
|---|---|
| `/pager` 404 | load bundled placeholder; log once; chrome unchanged |
| Spec 05 `/api/pages` 404 | local-only ACK/LOG; pending from this session's PASS events |
| SSE drop | menu strikethrough; 404 beep on the transition; backoff reconnect; last telegram stays in the webview |
| Receiver JS hung | native still alarms on 40 s silence |
| Bad evidence URL | ignore; pager webview does not navigate |
| Launch-at-login denied | checkbox reflects actual `SMAppService` status; no dialog loop |
| Unsigned binary Gatekeeper | README: right-click Open |
| Console window closed | pager panel and menu extra keep running |
| Channel GC (6 h idle) | next PASS recreates the channel; pending list rebuilds from `init` |

## Out of this process

| Owner | What |
|---|---|
| AGY / CODEX | Dan, V4 instrument look, `/pager` pixel art |
| Spec 05 server | page store, presence, `init.pages` |
| Spec 02 web | PiP fallback if this app misses 2026-11-30 evening |

Kiro implementing this spec edits `apps/mac/**` and the Mac README only.
It does not patch web, server, mcp, or frontend-design.
