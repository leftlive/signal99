import Foundation
import Testing
@testable import Signal99Pager

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private func page(_ code: String) -> PageRecord {
    PageRecord(signalId: "s" + code, code: code, text: "X", link: nil, receivedAt: t0, state: .ringing, resolution: nil)
}

@Test func linkLostWhenClosedOrSilent() {
    #expect(Liveness.standby(sseOpen: false, lastEvent: t0, live: nil, liveAt: nil, now: t0).link == .lost)
    #expect(Liveness.standby(sseOpen: true, lastEvent: t0, live: nil, liveAt: nil, now: t0.addingTimeInterval(40)).link == .ok)
    #expect(Liveness.standby(sseOpen: true, lastEvent: t0, live: nil, liveAt: nil, now: t0.addingTimeInterval(41)).link == .lost)
}

@Test func opStaleAfter45sOfServerClock() {
    let live = ServerLiveness(serverNow: t0, operatorLastSeen: t0.addingTimeInterval(-30), hasOperator: true)
    let fresh = Liveness.standby(sseOpen: true, lastEvent: t0, live: live, liveAt: t0, now: t0.addingTimeInterval(10))
    #expect(fresh.op == .fresh)
    // 30 s old at snapshot + 20 s elapsed = 50 s > 45 s
    let stale = Liveness.standby(sseOpen: true, lastEvent: t0.addingTimeInterval(20), live: live, liveAt: t0, now: t0.addingTimeInterval(20))
    #expect(stale.op == .stale && stale.alarm == .opStale)
}

@Test func opNoneNeverAlarms() {
    let live = ServerLiveness(serverNow: t0, operatorLastSeen: nil, hasOperator: false)
    let s = Liveness.standby(sseOpen: true, lastEvent: t0, live: live, liveAt: t0, now: t0)
    #expect(s.op == .none && s.alarm == .ok)
    let noLiveness = Liveness.standby(sseOpen: true, lastEvent: t0, live: nil, liveAt: nil, now: t0)
    #expect(noLiveness.alarm == .ok)
}

@Test func alarmGateBeepsOnceAndRearms() {
    var g = AlarmGate()
    #expect(g.observe(.ok) == false)
    #expect(g.observe(.linkLost) == true)
    #expect(g.observe(.linkLost) == false)
    #expect(g.observe(.opStale) == true)   // different alarm state
    #expect(g.observe(.opStale) == false)
    #expect(g.observe(.ok) == false)
    #expect(g.observe(.linkLost) == true)  // re-armed after recovery
}

@Test func menuStatusPriority() {
    let ok = Liveness.Standby(link: .ok, op: .none, opAge: nil)
    let lost = Liveness.Standby(link: .lost, op: .unknown, opAge: nil)
    #expect(MenuStatus.compute(standby: lost, pending: [page("911")]) == .struck)
    #expect(MenuStatus.compute(standby: ok, pending: [page("200"), page("911")]) == .red)
    #expect(MenuStatus.compute(standby: ok, pending: [page("404")]) == .amber)
    #expect(MenuStatus.compute(standby: ok, pending: []) == .grey)
}
