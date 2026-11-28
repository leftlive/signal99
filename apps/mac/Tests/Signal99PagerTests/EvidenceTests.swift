import Foundation
import Testing
@testable import Signal99Pager

@Test func evidenceAllowList() {
    let demo = ReceiverConfig(serverBase: "http://127.0.0.1:8787", channel: "demo")
    #expect(Evidence.allowedURL("http://127.0.0.1:8787/evidence/demo/duty-1/", config: demo) != nil)
    // Loopback names are one host for evidence (the duty CLI writes localhost).
    #expect(Evidence.allowedURL("http://localhost:8787/evidence/demo/duty-1/#ready", config: demo) != nil)
    #expect(Evidence.allowedURL("https://github.com/x/y/pull/1", config: demo) != nil)
    #expect(Evidence.allowedURL("http://127.0.0.1:8787/evidence/other/duty-1/", config: demo) == nil)
    // /evidence/ on another server or port is refused (item #23 review).
    #expect(Evidence.allowedURL("http://h/evidence/demo/duty-1/", config: demo) == nil)
    #expect(Evidence.allowedURL("http://127.0.0.1:9999/evidence/demo/duty-1/", config: demo) == nil)
    #expect(Evidence.allowedURL("http://127.0.0.1:8787/evidence/", config: demo) == nil)
    #expect(Evidence.allowedURL("http://127.0.0.1:8787/evidence/demo/../other/x", config: demo) == nil)
    #expect(Evidence.allowedURL("javascript:alert(1)", config: demo) == nil)
    #expect(Evidence.allowedURL("file:///etc/passwd", config: demo) == nil)
    #expect(Evidence.allowedURL("", config: demo) == nil)
}

@Test func pageApiOutcomes() {
    let page = Data(#"{"page":{"signalId":"s1","code":"200","text":"X","state":"resolved","resolution":"logged","receivedAt":"2026-11-28T09:22:10.140Z"}}"#.utf8)
    let notFound = Data(#"{"error":"not_found","message":"no such page in this channel"}"#.utf8)
    let c = { (st: Int, b: Data?, has: Bool) in PageAPI.classify(status: st, body: b, signalId: "s1", serverHasPages: has).outcome }
    #expect(c(200, page, true) == .server)
    #expect(PageAPI.classify(status: 200, body: page, signalId: "s1", serverHasPages: true).page?.state == .resolved)
    #expect(c(200, page, true) == .server)
    #expect(PageAPI.classify(status: 200, body: page, signalId: "other", serverHasPages: true).outcome == .transient(200))  // not our page
    #expect(c(200, Data("{}".utf8), true) == .transient(200))
    // 404: structured not_found is authoritative; a bare 404 is legacy only without page routes.
    #expect(c(404, notFound, true) == .notFound)
    #expect(c(404, notFound, false) == .notFound)
    #expect(c(404, Data("404 Not Found".utf8), false) == .legacyLocalOnly)
    #expect(c(404, Data("404 Not Found".utf8), true) == .transient(404))
    #expect(c(0, nil, true) == .transient(0))
    #expect(c(503, nil, true) == .transient(503))
    #expect(c(429, nil, true) == .transient(429))
    #expect(c(400, nil, true) == .rejected(400))
    #expect(PageAPI.errorCode(notFound) == "not_found")
}

@Test func pendingMenuRows() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let p = PageRecord(signalId: "s", code: "911", text: "Stripe webhook 504 timeout on prod!!", link: nil,
                       receivedAt: now.addingTimeInterval(-125), state: .ringing, resolution: nil)
    #expect(PendingMenu.title(for: p, now: now) == "911 STRIPE WEBHOOK 504 TIMEOUT ON PROD  2m")
    #expect(PendingMenu.age(5) == "5s" && PendingMenu.age(7300) == "2h")
    #expect(PendingMenu.emptyTitle == "No pending pages")
}
