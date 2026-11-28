import AppKit
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var pager: PagerPanelController!
    private var status: StatusItemController!
    private let bridge = JSBridge()
    private let loader = ReceiverLoader()
    private let controller = PagerController()
    private let console = ConsoleWindowController()
    /// The one config snapshot all trust checks and writes use (ReceiverConfig).
    private var active = ReceiverConfig.fromSettings
    /// Strictly increasing, one step per applied config (launch, settings change).
    private var generationCounter: UInt64 = 0

    private func nextSnapshot() -> ReceiverConfig {
        generationCounter += 1
        var c = ReceiverConfig.fromSettings
        c.generation = generationCounter
        return c
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        bridge.onMessage = { [weak self] m, cfg, frame in
            guard let self else { return }
            // Document identity: only the loader's current, finished attempt may act
            // (writes and external opens alike); checked before any I/O.
            guard self.loader.isCurrentDocument(url: frame.url, generation: cfg.generation) else {
                Log.line("bridge \(m.kind) refused: not the current document")
                return
            }
            self.controller.handle(m, cfg: cfg)
        }
        bridge.config = { [weak self] in self?.active ?? ReceiverConfig.fromSettings }
        controller.config = { [weak self] in self?.active ?? ReceiverConfig.fromSettings }
        pager = PagerPanelController(configuration: makeConfiguration())
        pager.navGuard.config = { [weak self] in self?.active ?? ReceiverConfig.fromSettings }
        pager.navGuard.loader = loader
        controller.onReport = { [weak self] r in self?.loader.deliver(r) }
        loader.onPlaceholderReady = { [weak self] in
            guard let self else { return }
            self.loader.syncMarks(self.controller.localMarksReport(), generation: self.active.generation)
        }
        pager.show()
        reloadReceiver()
        controller.connect(active)

        status = StatusItemController()
        status.pending = { [weak self] in self?.controller.store.pending ?? [] }
        status.openEvidence = { [weak self] in self?.controller.openEvidence($0) }
        status.extraItems = { [weak self] in self?.extraMenuItems() ?? [] }
        controller.onChange = { [weak self] in self?.refreshStatus() }
        refreshStatus()
    }

    private func refreshStatus() {
        let pending = controller.store.pending
        status.update(status: MenuStatus.compute(standby: controller.monitor.standby, pending: pending), pending: pending.count)
    }

    private func makeConfiguration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        let ucc = WKUserContentController()
        ucc.add(bridge, name: JSBridge.handlerName)
        ucc.addUserScript(JSBridge.nativeReadyScript(active))
        config.userContentController = ucc
        return config
    }

    /// Takes a fresh config snapshot (next generation) first, so the old document,
    /// stream and in-flight results are no longer current.
    func reloadReceiver() {
        active = nextSnapshot()
        let ucc = pager.webView.configuration.userContentController
        ucc.removeAllUserScripts()
        ucc.addUserScript(JSBridge.nativeReadyScript(active))
        loader.load(into: pager.webView, config: active)
    }

    private func extraMenuItems() -> [NSMenuItem] {
        let open = NSMenuItem(title: "Open Console", action: #selector(openConsole), keyEquivalent: "")
        open.target = self
        let quit = NSMenuItem(title: "Quit", action: #selector(quit), keyEquivalent: "q")
        quit.target = self
        return [open, settingsMenuItem(), .separator(), quit]
    }

    private func settingsMenuItem() -> NSMenuItem {
        let parent = NSMenuItem(title: "Settings", action: nil, keyEquivalent: "")
        let sub = NSMenu(title: "Settings")
        let server = NSMenuItem(title: "Server: \(Settings.serverBase)…", action: #selector(editServer), keyEquivalent: "")
        let channel = NSMenuItem(title: "Channel: \(Settings.channelId)…", action: #selector(editChannel), keyEquivalent: "")
        let login = NSMenuItem(title: "Launch at login", action: #selector(toggleLogin), keyEquivalent: "")
        login.state = LoginItem.isOn ? .on : .off
        login.toolTip = "Status: \(LoginItem.describe(LoginItem.status))"
        for i in [server, channel, login] { i.target = self; sub.addItem(i) }
        parent.submenu = sub
        return parent
    }

    private func prompt(title: String, info: String, current: String) -> String? {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = info
        alert.addButton(withTitle: "Apply")
        alert.addButton(withTitle: "Cancel")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        field.stringValue = current
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        return alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil
    }

    @objc private func editServer() {
        guard let v = prompt(title: "Server base URL", info: "http(s) URL of the SIGNAL-99 server.", current: Settings.serverBase) else { return }
        guard let n = Settings.normalize(v) else { Log.line("settings: invalid server URL ignored"); return }
        Settings.serverBase = n
        applySettings()
    }

    @objc private func editChannel() {
        guard let v = prompt(title: "Channel ID", info: "Channel the pager listens on.", current: Settings.channelId) else { return }
        Settings.channelId = v
        applySettings()
    }

    @objc private func toggleLogin() { LoginItem.toggle() }

    /// Server or channel changed: reconnect SSE and reload both webviews (REQ-121).
    private func applySettings() {
        reloadReceiver()
        controller.connect(active)
        console.reloadIfCreated(base: active.serverBase, channel: active.channel)
        refreshStatus()
    }

    @objc private func openConsole() {
        console.show(base: Settings.serverBase, channel: Settings.channelId)
    }

    @objc private func quit() { NSApp.terminate(nil) }
}
