import Testing
@testable import Signal99Pager

@Test func patternTableMatchesSpec02() {
    #expect(BeepTable.pattern(for: "911") == BeepPattern(frequency: 2400, onMs: 120, offMs: 80, count: 3))
    #expect(BeepTable.pattern(for: "404") == BeepPattern(frequency: 2800, onMs: 120, offMs: 120, count: 2))
    #expect(BeepTable.pattern(for: "200") == BeepPattern(frequency: 2000, onMs: 70, offMs: 100, count: 2))
    #expect(BeepTable.pattern(for: "001") == BeepPattern(frequency: 2000, onMs: 150, offMs: 0, count: 1))
    #expect(BeepTable.pattern(for: "123") == nil)
}

@Test func pcmIsSquareAndSized() {
    let p = BeepTable.pattern(for: "911")!
    let s = PCM.samples(for: p)
    #expect(p.durationMs == 3 * 120 + 2 * 80)
    #expect(abs(Double(s.count) - Double(p.durationMs) / 1000 * PCM.sampleRate) < 8)
    // Square: mid-pulse samples take only +amp or -amp.
    let mid = s[200..<1000]
    #expect(Set(mid).count == 2)
    // The off gap is silent.
    let gapStart = Int(0.120 * PCM.sampleRate) + 20
    #expect(s[gapStart..<gapStart + 500].allSatisfy { $0 == 0 })
    #expect(PCM.wav(for: p).count == 44 + s.count * 2)
}

@Test func snoozeIntervals() {
    #expect(SnoozeScheduler.interval(channel: "demo") == 10)
    #expect(SnoozeScheduler.interval(channel: "prod") == 900)
}
