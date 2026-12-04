import Foundation

/// Spec 05 truthful standby, native side (REQ-119, REQ-120). Pure; no clocks inside.
enum Liveness {
    static let linkSilence: TimeInterval = 40
    static let opFresh: TimeInterval = 45

    enum Link: Equatable, Sendable { case ok, lost }
    enum Op: Equatable, Sendable { case fresh, stale, none, unknown }
    enum Alarm: Equatable, Sendable { case ok, linkLost, opStale }

    struct Standby: Equatable, Sendable {
        var link: Link
        var op: Op
        var opAge: TimeInterval?
        var alarm: Alarm {
            if link == .lost { return .linkLost }
            return op == .stale ? .opStale : .ok
        }
    }

    static func standby(sseOpen: Bool, lastEvent: Date?, live: ServerLiveness?, liveAt: Date?, now: Date) -> Standby {
        let linkOK = sseOpen && lastEvent.map { now.timeIntervalSince($0) <= linkSilence } == true
        guard linkOK else { return Standby(link: .lost, op: .unknown, opAge: nil) }
        guard let live, live.hasOperator, let liveAt else { return Standby(link: .ok, op: .none, opAge: nil) }
        // Presence ages use the server clock carried forward by local elapsed time.
        let serverNow = live.serverNow.addingTimeInterval(now.timeIntervalSince(liveAt))
        guard let seen = live.operatorLastSeen else { return Standby(link: .ok, op: .none, opAge: nil) }
        let age = max(0, serverNow.timeIntervalSince(seen))
        return Standby(link: .ok, op: age <= opFresh ? .fresh : .stale, opAge: age)
    }
}

/// Edge detector: one 404 on entering linkLost / opStale, re-armed by ok (REQ-120).
struct AlarmGate: Equatable, Sendable {
    private(set) var state: Liveness.Alarm = .ok

    /// Returns true exactly when a beep is due.
    mutating func observe(_ next: Liveness.Alarm) -> Bool {
        defer { state = next }
        return next != .ok && next != state
    }
}

/// Menu-extra appearance (REQ-112). First match wins.
enum MenuStatus: Equatable, Sendable {
    case struck, red, amber, grey

    static func compute(standby: Liveness.Standby, pending: [PageRecord]) -> MenuStatus {
        if standby.alarm != .ok { return .struck }
        if pending.contains(where: { $0.code == "911" }) { return .red }
        if !pending.isEmpty { return .amber }
        return .grey
    }
}

/// Owns the live inputs and ticks once a second. Works with the webview quiet.
@MainActor
final class LinkMonitor {
    private(set) var sseOpen = false
    private(set) var hasInitial = false
    private(set) var lastEvent: Date?
    private var live: ServerLiveness?
    private var liveAt: Date?
    private var gate = AlarmGate()
    private var startedAt = Date()
    private var everOpened = false
    private var timer: Timer?

    private(set) var standby = Liveness.Standby(link: .lost, op: .unknown, opAge: nil)
    var onBeep: (() -> Void)?
    var onChange: (() -> Void)?

    func start() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
    }

    /// New server/channel: forget presence and give the new link a fresh start.
    func reset() {
        sseOpen = false; hasInitial = false; lastEvent = nil; live = nil; liveAt = nil
        everOpened = false; startedAt = Date()
        tick()
    }

    func opened() { sseOpen = true; everOpened = true; lastEvent = Date(); tick() }
    func closed() { sseOpen = false; hasInitial = false; tick() }
    func activity() { lastEvent = Date() }

    func event(_ e: StreamEvent) {
        lastEvent = Date()
        if case .initial = e { hasInitial = true }
        switch e {
        case .initial(_, let l), .heartbeat(let l), .signal(_, let l):
            if let l { live = l; liveAt = Date() }
        default: break
        }
        tick()
    }

    func tick(now: Date = Date()) {
        let next = Liveness.standby(sseOpen: sseOpen, lastEvent: lastEvent, live: live, liveAt: liveAt, now: now)
        let changed = next != standby
        standby = next
        // No alarm at launch before the first connect, until the silence window passes.
        let armed = everOpened || now.timeIntervalSince(startedAt) > Liveness.linkSilence
        if armed {
            if gate.observe(next.alarm) { onBeep?() }
        }
        if changed { onChange?() }
    }
}
