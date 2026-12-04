import AppKit
import JavaScriptCore

/// Runs the existing Dan queue in a local JavaScript context with no WebKit or network APIs.
@MainActor
final class DanPlayer {
    typealias Draw = (String, Int, String, String, String) -> Void

    private let context = JSContext()!
    private var timers: [Int: (timer: Timer, callback: JSValue)] = [:]
    private var nextTimer = 0

    init(script: String, draw: @escaping Draw,
         reducedMotion: @escaping () -> Bool = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }) {
        let frame: @convention(block) (String, Int, String, String, String) -> Void = draw
        let reduced: @convention(block) () -> Bool = reducedMotion
        let schedule: @convention(block) (JSValue, Double) -> Int = { [weak self] callback, ms in
            MainActor.assumeIsolated { self?.schedule(callback, ms: ms) ?? 0 }
        }
        let cancel: @convention(block) (Int) -> Void = { [weak self] id in
            MainActor.assumeIsolated { self?.cancel(id) }
        }
        context.exceptionHandler = { _, error in Log.line("Dan script error: \(error?.toString() ?? "unknown")") }
        context.setObject(frame, forKeyedSubscript: "nativeFrame" as NSString)
        context.setObject(reduced, forKeyedSubscript: "nativeReducedMotion" as NSString)
        context.setObject(schedule, forKeyedSubscript: "setTimeout" as NSString)
        context.setObject(cancel, forKeyedSubscript: "clearTimeout" as NSString)
        context.evaluateScript(script)
    }

    func start() {
        context.objectForKeyedSubscript("danStart").call(withArguments: [])
    }

    func signal(_ id: String, code: String) {
        context.objectForKeyedSubscript("danSignal").call(withArguments: [id, code])
    }

    func setFault(_ alarm: Liveness.Alarm) {
        let fault = switch alarm {
        case .ok: ""
        case .linkLost: "lost"
        case .opStale: "stale"
        }
        context.objectForKeyedSubscript("danFault").call(withArguments: [fault])
    }

    func activity() { context.objectForKeyedSubscript("danActivity").call(withArguments: []) }
    func updateMotion() { context.objectForKeyedSubscript("danUpdateMotion").call(withArguments: []) }
    func dismiss(_ id: String) { context.objectForKeyedSubscript("danDismiss").call(withArguments: [id]) }

    func stop() {
        for pending in timers.values { pending.timer.invalidate() }
        timers.removeAll()
    }

    private func schedule(_ callback: JSValue, ms: Double) -> Int {
        nextTimer += 1
        let id = nextTimer
        // The timer closure captures only the ID, not the JS value. Keeping callbacks
        // here also allows stop() to release them immediately.
        let timer = Timer(timeInterval: ms / 1_000, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.fire(id) }
        }
        timers[id] = (timer, callback)
        RunLoop.main.add(timer, forMode: .common)
        return id
    }

    private func cancel(_ id: Int) {
        timers.removeValue(forKey: id)?.timer.invalidate()
    }

    private func fire(_ id: Int) {
        timers.removeValue(forKey: id)?.callback.call(withArguments: [])
    }
}
