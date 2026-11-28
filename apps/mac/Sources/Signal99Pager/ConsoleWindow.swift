import AppKit
import WebKit

/// Open Console (REQ-114): a fixed 1280x720 WKWebView window. 1280x720 is 2x the
/// 640x360 integer-scale grid the web instrument is authored on. Native never
/// scales, letterboxes, or reflows; larger screens do not enlarge it.
@MainActor
final class ConsoleWindowController: NSObject, NSWindowDelegate {
    static let contentSize = NSSize(width: 1280, height: 720)

    private(set) var window: NSWindow?
    private var webView: WKWebView?

    var isOpen: Bool { window?.isVisible ?? false }

    func show(base: String, channel: String) {
        if window == nil { build() }
        load(base: base, channel: channel)
        guard let window else { return }
        window.makeKeyAndOrderFront(nil)
        // Accessory apps are not frontmost by default; the policy stays .accessory.
        NSApp.activate(ignoringOtherApps: true)
    }

    /// Settings changed: reload if the window exists (REQ-121).
    func reloadIfCreated(base: String, channel: String) {
        guard window != nil else { return }
        load(base: base, channel: channel)
    }

    private func load(base: String, channel: String) {
        guard let url = Settings.consoleURL(base: base, channel: channel) else { return }
        webView?.load(URLRequest(url: url))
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

        let web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: WKWebViewConfiguration())
        web.autoresizingMask = []  // fixed; never reflowed by native
        w.contentView = web
        w.center()
        window = w
        webView = web
    }

    /// Fixed frame constraint, in case a caller tries to resize.
    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize { sender.frame.size }
}
