import AppKit
import AVFoundation
import Foundation

/// One beep pattern: `count` square-wave pulses (REQ-115, spec 02 table).
struct BeepPattern: Equatable, Sendable {
    let frequency: Double
    let onMs: Int
    let offMs: Int
    let count: Int

    /// Whole pattern length. The trailing gap is not played.
    var durationMs: Int { count * onMs + max(0, count - 1) * offMs }
}

enum BeepTable {
    static let codes = ["911", "404", "200", "001"]

    static func pattern(for code: String) -> BeepPattern? {
        switch code {
        case "911": BeepPattern(frequency: 2400, onMs: 120, offMs: 80, count: 3)
        case "404": BeepPattern(frequency: 2800, onMs: 120, offMs: 120, count: 2)
        case "200": BeepPattern(frequency: 2000, onMs: 70, offMs: 100, count: 2)
        case "001": BeepPattern(frequency: 2000, onMs: 150, offMs: 0, count: 1)
        default: nil
        }
    }
}

/// In-process PCM synthesis. No audio files, no samples.
enum PCM {
    static let sampleRate = 22_050.0

    static func samples(for p: BeepPattern) -> [Int16] {
        let rate = sampleRate
        var out: [Int16] = []
        let amp = Int16(Double(Int16.max) * 0.35)
        let halfPeriod = rate / p.frequency / 2
        for n in 0..<p.count {
            let onSamples = Int(Double(p.onMs) / 1000 * rate)
            for i in 0..<onSamples {
                // Square wave. A 1 ms ramp at each end avoids clicks.
                let high = Int(Double(i) / halfPeriod) % 2 == 0
                let ramp = min(1.0, Double(min(i, onSamples - 1 - i)) / (rate * 0.001))
                out.append(Int16(Double(high ? amp : -amp) * ramp))
            }
            if n < p.count - 1 {
                out.append(contentsOf: [Int16](repeating: 0, count: Int(Double(p.offMs) / 1000 * rate)))
            }
        }
        return out
    }

    static func wav(for p: BeepPattern) -> Data {
        let s = samples(for: p)
        var data = Data()
        func ascii(_ t: String) { data.append(contentsOf: t.utf8) }
        func u16(_ v: UInt16) { var le = v.littleEndian; data.append(Data(bytes: &le, count: 2)) }
        func u32(_ v: UInt32) { var le = v.littleEndian; data.append(Data(bytes: &le, count: 4)) }
        let size = s.count * 2
        ascii("RIFF"); u32(UInt32(36 + size)); ascii("WAVE"); ascii("fmt ")
        u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate) * 2); u16(2); u16(16)
        ascii("data"); u32(UInt32(size))
        s.withUnsafeBytes { data.append(contentsOf: $0) }
        return data
    }
}

/// Who the pattern in the shared player belongs to (item #23 review).
enum SoundOwner: Equatable, Sendable {
    case signal(String)  // a page ring or its snooze re-ring
    case alarm           // REQ-120 link-lost / operator-stale alarm
}

/// Plays the patterns immediately; WKWebView gesture rules do not apply (REQ-116).
///
/// Ownership follows the actual player (item #23 review):
/// - `owner` changes only when a new controlled playback really starts
///   (`AVAudioPlayer` created and `play()` returned true). The new player then
///   replaces the old one, so an alarm that takes over the player becomes the owner.
/// - Duplicate suppression, a player that can't be created, or `play()` returning
///   false keep the previous player and owner untouched. The `NSSound.beep()`
///   fallback is uncontrolled and owns nothing.
/// - `stop(owner:)` stops only when that owner holds the player; `stop()` stops
///   everything and clears the owner.
@MainActor
final class Beeper {
    private var player: AVAudioPlayer?
    private(set) var owner: SoundOwner?
    private var lastRing: (code: String, at: Date)?
    /// Native SSE and the receiver both report the same PASS; collapse them.
    static let dedupWindow: TimeInterval = 1.0

    private(set) var playCount = 0

    /// - Parameter force: skip the duplicate-suppression window (snooze re-ring, alarms).
    /// - Returns: true only if a new controlled playback started (and `owner` changed).
    @discardableResult
    func ring(code: String, owner newOwner: SoundOwner, force: Bool = false, fallback: Bool = true) -> Bool {
        guard let pattern = BeepTable.pattern(for: code) else { return false }
        let now = Date()
        if !force, let last = lastRing, last.code == code, now.timeIntervalSince(last.at) < Self.dedupWindow { return false }
        let p: AVAudioPlayer
        do {
            p = try AVAudioPlayer(data: PCM.wav(for: pattern))
        } catch {
            if fallback { NSSound.beep() }  // uncontrolled fallback: player and owner unchanged
            Log.line("ring fallback beep code=\(code)")
            return false
        }
        p.volume = 0.9
        p.prepareToPlay()
        guard p.play() else {
            Log.line("ring code=\(code) play=false")  // nothing started: keep the old player and owner
            return false
        }
        player?.stop()
        player = p
        owner = newOwner
        lastRing = (code, now)
        playCount += 1
        Log.line("ring code=\(code) play=true")
        return true
    }

    /// Stop only if `who` owns the current playback.
    func stop(owner who: SoundOwner) {
        guard owner == who else { return }
        stop()
    }

    func stop() {
        player?.stop()
        player = nil
        owner = nil
    }
}

/// SNOOZE timers: 15 min, 10 s on channel `demo` (REQ-117). One per signal.
@MainActor
final class SnoozeScheduler {
    private var timers: [String: Timer] = [:]
    var onFire: ((_ signalId: String) -> Void)?

    nonisolated static func interval(channel: String) -> TimeInterval { channel == "demo" ? 10 : 15 * 60 }

    func start(signalId: String, channel: String) {
        cancel(signalId: signalId)
        let t = Timer.scheduledTimer(withTimeInterval: Self.interval(channel: channel), repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.timers[signalId] = nil
                self?.onFire?(signalId)
            }
        }
        timers[signalId] = t
    }

    func cancel(signalId: String) {
        timers.removeValue(forKey: signalId)?.invalidate()
    }

    func cancelAll() {
        timers.values.forEach { $0.invalidate() }
        timers.removeAll()
    }

    var pendingCount: Int { timers.count }
    var signalIds: [String] { Array(timers.keys) }
}
