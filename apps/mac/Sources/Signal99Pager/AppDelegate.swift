import AppKit
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var pager: PagerPanelController!
    private var dan: DanWindow?
    private var status: StatusItemController!
    private let bridge = JSBridge()
    private let loader = ReceiverLoader()
    private let controller = PagerController()
    private let console = ConsoleWindowController()
    private var consoleLink = Liveness.Link.lost
    /// The one config snapshot all trust checks and writes use (ReceiverConfig).
    private var active = ReceiverConfig.fromSettings
    /// Strictly increasing, one step per applied config (launch, settings change).
    private var generationCounter: UInt64 = 0
    private var installAttempt: String?

    private func nextSnapshot() -> ReceiverConfig {
        generationCounter += 1
        var c = ReceiverConfig.fromSettings
        c.generation = generationCounter
        return c
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        console.openSettings = { [weak self] button in
            self?.settingsMenuItem().submenu?.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.height), in: button)
        }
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
        controller.onReport = { [weak self] r in
            if r.result == .sent { self?.dan?.dismiss(r.signalId) }
            self?.loader.deliver(r)
        }
        loader.onPlaceholderReady = { [weak self] in
            guard let self else { return }
            self.loader.syncMarks(self.controller.localMarksReport(), generation: self.active.generation)
        }
        status = StatusItemController()
        status.pending = { [weak self] in self?.controller.store.pending ?? [] }
        status.openEvidence = { [weak self] in self?.controller.openEvidence($0) }
        status.extraItems = { [weak self] in self?.extraMenuItems() ?? [] }
        controller.onChange = { [weak self] in self?.refreshStatus() }
        controller.onFreshPage = { [weak self] page in self?.dan?.signal(page) }
        controller.onInitialChannel = { [weak self] channel in
            guard let self, self.active.channel == channel, let attempt = self.installAttempt else { return }
            UserDefaults.standard.set(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString"),
                                      forKey: "signal99.connectedInstallVersion")
            UserDefaults.standard.set(attempt, forKey: "signal99.connectedInstallAttempt")
        }
        installAttempt = UserDefaults.standard.string(forKey: "signal99.installAttempt")
        pager.show()
        reloadReceiver()
        controller.connect(active)
        refreshStatus()
        updateDanVisibility()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if let bundle = Bundle.main.bundleIdentifier {
            CFPreferencesAppSynchronize(bundle as CFString)
            let attempt = CFPreferencesCopyAppValue("signal99.installAttempt" as CFString, bundle as CFString) as? String
            if attempt != installAttempt {
                installAttempt = attempt
                Signal99PagerMain.noteInstallLaunch(attempt)
                applySettings()
                updateDanVisibility()
            }
        }
        pager.show()
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        dan?.close()
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        pager?.fitToScreens()
        dan?.fitToScreen()
    }

    private func updateDanVisibility() {
        guard Settings.showDan else {
            dan?.close()
            dan = nil
            return
        }
        guard dan == nil else { return }
        dan = DanWindow(resources: Bundle.main.resourceURL) { [weak self] in
            guard let self else { return }
            NSApp.activate(ignoringOtherApps: true)
            self.pager.show()
            self.pager.panel.makeKey()
        }
        dan?.show(alarm: controller.monitor.standby.alarm)
        refreshStatus()
    }

    private func refreshStatus() {
        let standby = controller.monitor.standby
        if consoleLink == .lost && standby.link == .ok { console.linkRestored(active) }
        consoleLink = standby.link
        dan?.setFault(standby.alarm)
        let pending = controller.store.pending.filter { !$0.demonstration }
        dan?.setBoard(.init(alarm: standby.alarm, ready: controller.monitor.hasInitial,
                            pending: pending.count, acked: pending.filter { $0.state == .acked }.count))
        if let dan {
            for page in controller.store.pages.values where page.state != .ringing {
                dan.dismiss(page.signalId)
            }
        }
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
        ucc.addUserScript(PagerDrag.script)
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
        let showDan = NSMenuItem(title: "Show Dan on desktop", action: #selector(toggleDan), keyEquivalent: "")
        showDan.state = Settings.showDan ? .on : .off
        for i in [server, channel, login, showDan] { i.target = self; sub.addItem(i) }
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

    @objc private func toggleDan() {
        Settings.showDan.toggle()
        updateDanVisibility()
    }

    @objc private func toggleLogin() { LoginItem.toggle() }

    /// Server or channel changed: reconnect SSE and reload both webviews (REQ-121).
    private func applySettings() {
        dan?.reset()
        reloadReceiver()
        controller.connect(active)
        console.settingsChanged(active)
        refreshStatus()
    }

    @objc private func openConsole() {
        console.show(active)
    }

    @objc private func quit() { NSApp.terminate(nil) }
}
