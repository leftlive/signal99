import AppKit
import WebKit

/// Open Console (REQ-114): a fixed 1280x720 WKWebView window. 1280x720 is 2x the
/// 640x360 integer-scale grid the web instrument is authored on. Native never
/// scales, letterboxes, or reflows; larger screens do not enlarge it.
@MainActor
final class ConsoleWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate {
    static let contentSize = NSSize(width: 1280, height: 720)

    private(set) var window: NSWindow?
    private var webView: WKWebView?
    private var content: NSView!
    private var overlay: NSStackView!
    private var headline: NSTextField!
    private var endpoint: NSTextField!
    private var detail: NSTextField!
    private var retry: NSButton!
    private var target: ReceiverConfig?
    private var loadTimeout: Task<Void, Never>?
    private var recovery: Task<Void, Never>?
    private var navigation: WKNavigation?
    private enum State { case idle, loading, ready, offline }
    private var state = State.idle
    var openSettings: ((NSView) -> Void)?

    var isOpen: Bool { window?.isVisible ?? false }

    func show(_ config: ReceiverConfig) {
        if window == nil { build() }
        guard let window else { return }
        window.makeKeyAndOrderFront(nil)
        // Accessory apps are not frontmost by default; the policy stays .accessory.
        NSApp.activate(ignoringOtherApps: true)
        if target != config || state == .idle || state == .offline { load(config) }
    }

    /// Apply settings immediately to a visible Console, or on its next open.
    func settingsChanged(_ config: ReceiverConfig) {
        guard isOpen else {
            stop()
            target = nil
            state = .idle
            return
        }
        load(config)
    }

    func linkRestored(_ config: ReceiverConfig) {
        guard isOpen, state == .offline, target == config else { return }
        load(config, automatic: true)
    }

    @objc private func retryLoad() {
        if let target { load(target) }
    }

    @objc private func showSettings(_ sender: NSButton) { openSettings?(sender) }

    private func stop() {
        loadTimeout?.cancel()
        recovery?.cancel()
        webView?.navigationDelegate = nil
        webView?.stopLoading()
        navigation = nil
    }

    private func load(_ config: ReceiverConfig, automatic: Bool = false) {
        stop()
        target = config
        state = .loading
        if !automatic { headline.stringValue = "Connecting to Console"; detail.stringValue = "Loading the exchange…" }
        endpoint.stringValue = "\(config.serverBase)  ·  Channel \(config.channel)"
        overlay.isHidden = false
        retry.isEnabled = false
        guard let url = Settings.consoleURL(base: config.serverBase, channel: config.channel) else {
            fail("The configured Console address is invalid.")
            return
        }
        // Each attempt owns its delegates, including the HTTP response callback
        // which WebKit does not associate with a WKNavigation.
        webView?.removeFromSuperview()
        let web = WKWebView(frame: content.bounds, configuration: WKWebViewConfiguration())
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        web.isHidden = true
        content.addSubview(web, positioned: .below, relativeTo: overlay)
        webView = web
        navigation = web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
        loadTimeout = Task { [weak self, weak web] in
            try? await Task.sleep(for: .seconds(16))
            guard !Task.isCancelled, let self, let web, web === self.webView, self.state == .loading else { return }
            self.fail("The Console took too long to respond.")
        }
    }

    private func fail(_ message: String) {
        stop()
        state = .offline
        headline.stringValue = "Console unavailable"
        detail.stringValue = message
        webView?.isHidden = true
        overlay.isHidden = false
        retry.isEnabled = true
        recovery = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            guard !Task.isCancelled, let self, let target = self.target else { return }
            self.linkRestored(target)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard webView === self.webView else { return .cancel }
        guard response.isForMainFrame else { return .allow }
        if let http = response.response as? HTTPURLResponse, http.statusCode != 200 {
            fail("The server returned HTTP \(http.statusCode).")
            return .cancel
        }
        if state == .loading, response.response.mimeType != "text/html" {
            fail("The address responded without an HTML Console page.")
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if webView === self.webView, state == .ready { self.navigation = navigation }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView, let navigation, navigation === self.navigation else { return }
        self.navigation = nil
        guard state == .loading else { return }
        loadTimeout?.cancel()
        state = .ready
        webView.isHidden = false
        overlay.isHidden = true
    }

    private func failed(_ webView: WKWebView, _ navigation: WKNavigation?, _ error: Error) {
        guard webView === self.webView, let navigation, navigation === self.navigation,
              PagerNavigationGuard.isRealFailure(error) else { return }
        fail(error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(webView, navigation, error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(webView, navigation, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, state == .loading || state == .ready else { return }
        fail("The Console web process stopped.")
    }

    private func build() {
        let size = Self.contentSize
        // No .resizable: the zoom button is disabled and edges do not drag.
        let w = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                         styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        w.title = "SIGNAL-99 Console"
        w.isReleasedWhenClosed = false
        w.level = .normal  // not always-on-top
        w.collectionBehavior = [.fullScreenNone]
        w.contentMinSize = size
        w.contentMaxSize = size
        w.setContentSize(size)
        w.delegate = self
        w.backgroundColor = NSColor(srgbRed: 0x0B / 255, green: 0x0C / 255, blue: 0x0E / 255, alpha: 1)

        w.appearance = NSAppearance(named: .darkAqua)
        content = NSView(frame: NSRect(origin: .zero, size: size))
        headline = NSTextField(labelWithString: "")
        headline.font = .monospacedSystemFont(ofSize: 22, weight: .semibold)
        endpoint = NSTextField(labelWithString: "")
        endpoint.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        endpoint.isSelectable = true
        endpoint.lineBreakMode = .byTruncatingMiddle
        detail = NSTextField(wrappingLabelWithString: "")
        detail.alignment = .center
        detail.textColor = .secondaryLabelColor
        retry = NSButton(title: "Retry", target: self, action: #selector(retryLoad))
        let settings = NSButton(title: "Settings…", target: self, action: #selector(showSettings))
        let buttons = NSStackView(views: [retry, settings])
        buttons.spacing = 12
        overlay = NSStackView(views: [headline, endpoint, detail, buttons])
        overlay.orientation = .vertical
        overlay.alignment = .centerX
        overlay.spacing = 12
        overlay.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(overlay)
        NSLayoutConstraint.activate([
            overlay.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            overlay.centerYAnchor.constraint(equalTo: content.centerYAnchor),
            endpoint.widthAnchor.constraint(lessThanOrEqualToConstant: 920),
            detail.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
        ])
        w.contentView = content
        w.center()
        window = w
    }

    func windowWillClose(_ notification: Notification) {
        if state != .ready {
            stop()
            state = .idle
        }
    }

    /// Fixed frame constraint, in case a caller tries to resize.
    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize { sender.frame.size }
}
