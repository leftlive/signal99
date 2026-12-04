import AppKit

struct DanBoard: Equatable {
    var alarm: Liveness.Alarm = .linkLost
    var ready = false
    var pending = 0
    var acked = 0

    var heading: String {
        switch alarm {
        case .linkLost: "LINK LOST"
        case .opStale: "OP STALE"
        case .ok: "PENDING"
        }
    }

    var count: String {
        guard ready, alarm != .linkLost else { return "—" }
        return acked == 0 ? "\(pending)" : "\(pending) / \(acked) ACK"
    }

    var accessibility: String {
        guard ready, alarm != .linkLost else { return heading }
        return "\(heading), \(pending) pending, \(acked) acknowledged"
    }
}

@MainActor
private final class DanPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class DanWindow {
    private let panel: NSPanel
    private let sprite: DanSpriteView
    private let assets: DanSprites
    private let script: String
    private var player: DanPlayer!
    private var mouseTimer: Timer?
    private var motionObserver: NSObjectProtocol?
    private var prepare: Task<Void, Never>?
    private var requested: (file: String, index: Int, action: String, phase: String, id: String)?
    private var lastTrace: (phase: String, action: String, id: String)?

    init?(resources: URL?, openReceiver: @escaping () -> Void) {
        guard let directory = resources?.appendingPathComponent("Dan", isDirectory: true),
              let script = try? String(contentsOf: directory.appendingPathComponent("player.js"), encoding: .utf8) else {
            Log.line("Dan resources unavailable")
            return nil
        }
        self.script = script
        assets = DanSprites(directory: directory)
        let rect = NSRect(x: 0, y: 0, width: DanSprites.side, height: DanSprites.side)
        sprite = DanSpriteView(frame: rect)
        sprite.openReceiver = openReceiver
        panel = DanPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        sprite.onActivity = { [weak self] in self?.player.activity() }
        panel.title = "Dan"
        panel.contentView = sprite
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.hasShadow = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.isReleasedWhenClosed = false
        if let screen = Self.screen(at: NSEvent.mouseLocation) {
            panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.maxX - rect.width - 16, y: screen.visibleFrame.minY + 16))
        }
        fitToScreen()
    }

    func show(alarm: Liveness.Alarm) {
        reset()
        prepare = Task { [weak self, assets] in
            await assets.prepare()
            guard !Task.isCancelled else { return }
            self?.present()
        }
        motionObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.player.updateMotion() }
        }
        player.setFault(alarm)
        panel.orderFrontRegardless()
        let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateMouseTarget() }
        }
        mouseTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func reset() {
        player?.stop()
        lastTrace = nil
        player = DanPlayer(script: script) { [weak self] file, index, action, phase, id in
            self?.draw(file: file, index: index, action: action, phase: phase, id: id)
        }
        player.start()
    }

    func close() {
        mouseTimer?.invalidate()
        mouseTimer = nil
        prepare?.cancel()
        if let motionObserver { NSWorkspace.shared.notificationCenter.removeObserver(motionObserver) }
        motionObserver = nil
        requested = nil
        player.stop()
        panel.close()
    }

    func setFault(_ alarm: Liveness.Alarm) { player.setFault(alarm) }

    func setBoard(_ board: DanBoard) {
        guard sprite.board != board else { return }
        sprite.board = board
        Log.line("Dan board \(board.heading) count=\(board.count)")
    }

    func dismiss(_ id: String) { player.dismiss(id) }

    func signal(_ page: PageRecord) { player.signal(page.signalId, code: page.code) }

    func fitToScreen() {
        guard let screen = panel.screen ?? Self.screen(at: NSEvent.mouseLocation) else { return }
        panel.setFrameOrigin(Self.clamp(panel.frame, to: screen.visibleFrame))
    }

    fileprivate static func screen(at point: NSPoint) -> NSScreen? {
        NSScreen.screens.first { $0.frame.contains(point) } ?? NSScreen.main
    }

    static func clamp(_ frame: NSRect, to bounds: NSRect) -> NSPoint {
        NSPoint(x: max(bounds.minX, min(frame.minX, bounds.maxX - frame.width)),
                y: max(bounds.minY, min(frame.minY, bounds.maxY - frame.height)))
    }

    private func draw(file: String, index: Int, action: String, phase: String, id: String) {
        requested = (file, index, action, phase, id)
        present()
    }

    private func present() {
        guard let next = requested, let frame = assets.frame(file: next.file, index: next.index) else { return }
        sprite.frameImage = frame
        sprite.setAccessibilityLabel("Dan. Open Receiver")
        updateMouseTarget()
        let trace = (phase: next.phase, action: next.action, id: next.id)
        if lastTrace.map({ $0 != trace }) ?? true {
            Log.line("Dan phase=\(next.phase) action=\(next.action) id=\(next.id) frame=\(next.index)")
            lastTrace = trace
        }
    }

    private func updateMouseTarget() {
        let local = panel.convertPoint(fromScreen: NSEvent.mouseLocation)
        let ignore = !sprite.isTracking && !sprite.containsPixel(local)
        if panel.ignoresMouseEvents != ignore { panel.ignoresMouseEvents = ignore }
    }
}

@MainActor
private final class DanSpriteView: NSView {
    var frameImage: DanFrameImage? { didSet { needsDisplay = true } }
    var onActivity: (() -> Void)?
    var openReceiver: (() -> Void)?
    var board = DanBoard() {
        didSet {
            setAccessibilityValue(board.accessibility)
            needsDisplay = true
        }
    }
    private var startMouse: NSPoint?
    private var startOrigin = NSPoint.zero
    private var dragged = false
    var isTracking: Bool { startMouse != nil }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setAccessibilityRole(.button)
        setAccessibilityElement(true)
        setAccessibilityValue(board.accessibility)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func accessibilityPerformPress() -> Bool {
        onActivity?()
        openReceiver?()
        return true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let frameImage, let context = NSGraphicsContext.current?.cgContext else { return }
        context.clear(bounds)
        context.interpolationQuality = .none
        context.draw(frameImage.image, in: bounds)
        let headingColor: NSColor = switch board.alarm {
        case .linkLost: NSColor(srgbRed: 1, green: 0.64, blue: 0.58, alpha: 1)
        case .opStale: NSColor(srgbRed: 1, green: 0.79, blue: 0.46, alpha: 1)
        case .ok: NSColor(srgbRed: 0.79, green: 0.88, blue: 0.74, alpha: 1)
        }
        drawChalk(board.heading, y: 120, size: 6, color: headingColor)
        drawChalk(board.count, y: 112, size: 7, color: NSColor(white: 0.88, alpha: 1))
    }

    private func drawChalk(_ text: String, y: CGFloat, size: CGFloat, color: NSColor) {
        let interior = NSRect(x: 86, y: 111, width: 36, height: 19)
        let fitted = min(size, interior.width / CGFloat(max(1, text.count)) / 0.62)
        let chalk = NSAttributedString(string: text, attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: fitted, weight: .semibold),
            .foregroundColor: color,
        ])
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(rect: interior).addClip()
        chalk.draw(at: NSPoint(x: floor(interior.midX - chalk.size().width / 2), y: y))
        NSGraphicsContext.restoreGraphicsState()
    }

    func containsPixel(_ point: NSPoint) -> Bool {
        guard bounds.contains(point), let frameImage else { return false }
        let side = DanSprites.side
        let row = side - 1 - Int(point.y)
        return frameImage.rgba[(row * side + Int(point.x)) * 4 + 3] > 0
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        guard containsPixel(convert(event.locationInWindow, from: nil)), let window else { return }
        onActivity?()
        startMouse = window.convertPoint(toScreen: event.locationInWindow)
        startOrigin = window.frame.origin
        dragged = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let startMouse, let window else { return }
        let point = NSEvent.mouseLocation
        let dx = point.x - startMouse.x
        let dy = point.y - startMouse.y
        guard dragged || hypot(dx, dy) >= 4 else { return }
        dragged = true
        var frame = window.frame
        frame.origin = NSPoint(x: startOrigin.x + dx, y: startOrigin.y + dy)
        if let screen = DanWindow.screen(at: point) { frame.origin = DanWindow.clamp(frame, to: screen.visibleFrame) }
        window.setFrameOrigin(frame.origin)
    }

    override func mouseUp(with event: NSEvent) {
        guard startMouse != nil else { return }
        startMouse = nil
        if !dragged { openReceiver?() }
    }
}
