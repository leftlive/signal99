import Foundation
import Testing
@testable import Signal99Pager

private let nestedPass = """
{"type":"signal","signal":{"id":"sig_1","receivedAt":"2026-11-28T10:00:00.000Z","link":"http://h/evidence/demo/d1/","triage":{"decision":"PASS","urgency_code":"911","pager_text":"PROD DOWN"}}}
"""

@Test func parsesNestedAndTopLevelTriage() {
    guard case .signal(let rec?, _) = StreamEvent.parse(event: "signal", data: nestedPass) else { Issue.record("no pass"); return }
    #expect(rec.signalId == "sig_1" && rec.code == "911" && rec.link == "http://h/evidence/demo/d1/")
    let top = #"{"type":"signal","triage":{"decision":"PASS","urgency_code":"200","pager_text":"BUILD GREEN"}}"#
    guard case .signal(let r2?, _) = StreamEvent.parse(event: "signal", data: top) else { Issue.record("no pass"); return }
    #expect(r2.code == "200")
}

@Test func dropIsSilent() {
    let drop = #"{"type":"signal","signal":{"id":"s","triage":{"decision":"DROP","reason":"x"}}}"#
    guard case .signal(let rec, _) = StreamEvent.parse(event: "signal", data: drop) else { Issue.record("bad"); return }
    #expect(rec == nil)
}

@Test func parsesInitPagesAndLiveness() {
    let d = #"{"type":"init","pages":[{"signalId":"a","code":"404","text":"BLOCKED","state":"acked","receivedAt":"2026-11-28T10:00:00Z"}],"liveness":{"serverNow":"2026-11-28T10:00:05Z","operator":{"instance":"x","lastSeenAt":"2026-11-28T10:00:00Z"}}}"#
    guard case .initial(let pages?, let live?) = StreamEvent.parse(event: "init", data: d) else { Issue.record("bad"); return }
    #expect(pages.count == 1 && pages[0].state == .acked && pages[0].isPending)
    #expect(live.hasOperator && live.serverNow.timeIntervalSince(live.operatorLastSeen!) == 5)
}

@Test func sseParserKeepsBlankLineDelimiter() {
    var p = SSEParser()
    var out: [(String, String)] = []
    for l in ["event: heartbeat", "data: {\"a\":1}", "", ": keepalive", "data: x", "data: y", ""] {
        if let e = p.ingest(line: l) { out.append(e) }
    }
    #expect(out.count == 2 && out[0].0 == "heartbeat" && out[1].1 == "x\ny")
}

@Test func backoffSteps() {
    #expect([1, 2, 3, 4, 9].map { SSEClient.backoff(attempt: $0) } == [1, 2, 5, 30, 30])
}

@MainActor @Test func storeRingsOncePerSignal() {
    let s = PageStore()
    let ev = StreamEvent.parse(event: "signal", data: nestedPass)!
    #expect(s.apply(ev) != nil)
    #expect(s.apply(ev) == nil)
    #expect(s.pending.count == 1)
    s.setLocal("sig_1", state: .resolved, resolution: "logged")
    #expect(s.pending.isEmpty)
}
