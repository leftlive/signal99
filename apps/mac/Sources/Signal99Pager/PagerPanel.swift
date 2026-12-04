import AppKit
import WebKit

/// Pager surface. The LCD is drawn only by the WKWebView content (REQ-108).
final class PagerPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

/// Pager keys must work on the first click even when the panel is not key
/// (item #23: the first click was swallowed to focus the panel).
final class PagerWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Window flags proven by the 2026-11-28 spike (REQ-111). Do not lower the level.
enum PagerPanelFlags {
    static let level: NSWindow.Level = .statusBar  // rawValue 25
    static let collectionBehavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    static let styleMask: NSWindow.StyleMask = [.borderless, .nonactivatingPanel]
    static let size = NSSize(width: 340, height: 230)

    static var description: String {
        "level=.statusBar rawValue=\(level.rawValue) collectionBehavior=[.canJoinAllSpaces, .fullScreenAuxiliary] styleMask=[.borderless, .nonactivatingPanel] isFloatingPanel=true hidesOnDeactivate=false size=340x230"
    }
}

/// Keeps the pager webview on the receiver document of the *current* config
/// (`{serverBase}/pager?ch={channel}`, main frame; the placeholder uses that
/// URL as its base). Item #23 review:
/// - Link clicks and new-window requests open in the default browser only when
///   they come from that trusted frame and pass the evidence guard.
/// - Subframes and any other main-frame URL (script or server redirects) are cancelled.
/// - Main-frame responses go through `ReceiverLoader.decideResponse`; a live
///   document counts as ready only on `didFinish` (see ReceiverLoader).
@MainActor
final class PagerNavigationGuard: NSObject, WKNavigationDelegate {
    var config: () -> ReceiverConfig = { ReceiverConfig.fromSettings }
    weak var loader: ReceiverLoader?

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        let cfg = config()
        if action.navigationType == .linkActivated || action.targetFrame == nil {
            let source = FrameFacts(action.sourceFrame)
            // Bound to the current document: the loader's current, finished attempt.
            if let raw = action.request.url?.absoluteString,
               loader?.isCurrentDocument(url: source.url, generation: cfg.generation) == true,
               let url = Self.externalOpen(source: source, raw: raw, config: cfg) {
                NSWorkspace.shared.open(url)
            } else {
                Log.line("external link refused source-main=\(source.isMainFrame)")
            }
            return .cancel
        }
        let isMain = action.targetFrame?.isMainFrame == true
        guard Self.policy(isMainFrame: isMain, url: action.request.url, config: cfg) == .allow else { return .cancel }
        // Only the one load the loader registered for its current attempt.
        guard loader?.claimNavigation(url: action.request.url) == true else {
            Log.line("navigation refused: unregistered load path=\(action.request.url?.path ?? "-")")
            return .cancel
        }
        return .allow
    }

    /// Same trusted source as the bridge, then the evidence guard.
    nonisolated static func externalOpen(source: FrameFacts, raw: String, config: ReceiverConfig) -> URL? {
        guard ReceiverTrust.allows(source, config: config) else { return nil }
        return Evidence.allowedURL(raw, config: config)
    }

    nonisolated static func policy(isMainFrame: Bool, url: URL?, config: ReceiverConfig) -> WKNavigationActionPolicy {
        guard isMainFrame, ReceiverTrust.isReceiverURL(url, config: config) else {
            Log.line("navigation refused main=\(isMainFrame) path=\(url?.path ?? "-")")
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame else { return .cancel }  // the receiver has no subframes
        let http = response.response as? HTTPURLResponse
        let ok = loader?.decideResponse(
            isMainFrame: true,
            url: response.response.url,
            httpStatus: http?.statusCode,
            marker: http?.value(forHTTPHeaderField: ReceiverLoader.receiverHeader)
        ) ?? false
        return ok ? .allow : .cancel
    }

    /// Finish and failure callbacks carry their `WKNavigation`; the loader acts
    /// only when it is the current attempt's navigation (late ones are ignored).
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loader?.didFinish(navigation, url: webView.url)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        reportFailure(navigation, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        reportFailure(navigation, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.line("receiver web process terminated")
        loader?.failed(nil, processExited: true)
    }

    /// Our own policy cancels (and superseded loads) are not failures of the live route.
    nonisolated static func isRealFailure(_ error: Error) -> Bool {
        let e = error as NSError
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return false }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return false }  // frame load interrupted by policy change
        return true
    }

    private func reportFailure(_ navigation: WKNavigation?, _ error: Error) {
        guard Self.isRealFailure(error) else { return }
        let e = error as NSError
        Log.line("receiver load failed domain=\(e.domain) code=\(e.code)")
        loader?.failed(navigation, processExited: false)
    }
}

@MainActor
final class PagerPanelController {
    static let positionKey = "signal99.pagerPosition"
    let panel: PagerPanel
    let webView: WKWebView
    let navGuard = PagerNavigationGuard()
    private let drag = PagerDrag()
    private var dragOrigin: NSPoint?
    private var didDrag = false

    init(configuration: WKWebViewConfiguration) {
        let rect = NSRect(origin: .zero, size: PagerPanelFlags.size)
        let panel = PagerPanel(contentRect: rect, styleMask: PagerPanelFlags.styleMask, backing: .buffered, defer: false)
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.level = PagerPanelFlags.level
        panel.collectionBehavior = PagerPanelFlags.collectionBehavior
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.animationBehavior = .utilityWindow

        let web = PagerWebView(frame: rect, configuration: configuration)
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = navGuard
        web.autoresizingMask = [.width, .height]
        panel.contentView = web

        self.panel = panel
        self.webView = web
        configuration.userContentController.add(drag, contentWorld: .defaultClient, name: PagerDrag.name)
        drag.move = { [weak self] phase, delta in self?.move(phase, delta: delta) }
        if let saved = UserDefaults.standard.array(forKey: Self.positionKey) as? [Double],
           saved.count == 2, saved.allSatisfy(\.isFinite) {
            panel.setFrameOrigin(NSPoint(x: saved[0], y: saved[1]))
            fitToScreens()
        } else {
            placeTopRight()
        }
        Log.line("window flags \(PagerPanelFlags.description)")
    }

    func show() {
        panel.orderFrontRegardless()
        Log.line("window shown frame=\(NSStringFromRect(panel.frame)) level=\(panel.level.rawValue) behavior=\(panel.collectionBehavior.rawValue) onActiveSpace=\(panel.isOnActiveSpace)")
    }

    func hide() { panel.orderOut(nil) }

    func fitToScreens() {
        let frame = panel.frame
        let bounds = NSScreen.screens.map(\.visibleFrame)
        if let origin = Self.visibleOrigin(frame, in: bounds) { panel.setFrameOrigin(origin) }
    }

    static func visibleOrigin(_ frame: NSRect, in bounds: [NSRect]) -> NSPoint? {
        func intersectionArea(_ bound: NSRect) -> CGFloat {
            let overlap = frame.intersection(bound)
            return overlap.isNull ? 0 : overlap.width * overlap.height
        }
        func distance(_ bound: NSRect) -> CGFloat {
            let dx = max(bound.minX - frame.midX, frame.midX - bound.maxX, 0)
            let dy = max(bound.minY - frame.midY, frame.midY - bound.maxY, 0)
            return hypot(dx, dy)
        }
        let screen = bounds.max { a, b in
            let area = intersectionArea(a), other = intersectionArea(b)
            return area == other ? distance(a) > distance(b) : area < other
        }
        guard let screen else { return nil }
        return NSPoint(x: max(screen.minX, min(frame.minX, screen.maxX - frame.width)),
                       y: max(screen.minY, min(frame.minY, screen.maxY - frame.height)))
    }

    private func move(_ phase: String, delta: NSPoint) {
        if phase == "start" {
            dragOrigin = panel.frame.origin
            didDrag = false
            return
        }
        guard let origin = dragOrigin else { return }
        if phase == "move" || (phase == "end" && (didDrag || hypot(delta.x, delta.y) >= 4)) {
            panel.setFrameOrigin(NSPoint(x: origin.x + delta.x, y: origin.y + delta.y))
            didDrag = true
        }
        if phase == "end" || phase == "cancel" {
            dragOrigin = nil
            guard didDrag else { return }
            fitToScreens()
            let origin = panel.frame.origin
            UserDefaults.standard.set([Double(origin.x), Double(origin.y)], forKey: Self.positionKey)
        }
    }

    private func placeTopRight() {
        guard let screen = NSScreen.main ?? NSScreen.screens.first else { return }
        let v = screen.visibleFrame
        let origin = NSPoint(x: v.maxX - PagerPanelFlags.size.width - 20, y: v.maxY - PagerPanelFlags.size.height - 12)
        panel.setFrame(NSRect(origin: origin, size: PagerPanelFlags.size), display: true)
    }
}
