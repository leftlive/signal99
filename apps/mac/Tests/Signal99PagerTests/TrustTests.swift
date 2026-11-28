import Foundation
import Testing
import WebKit
@testable import Signal99Pager

// Item #23 review: one config boundary, trusted receiver frame, live readiness,
// authoritative vs unsynced page state.

private let cfg = ReceiverConfig(serverBase: "http://127.0.0.1:8799", channel: "duty")

private func frame(_ url: String?, main: Bool = true, host: String = "127.0.0.1", port: Int = 8799) -> FrameFacts {
    FrameFacts(isMainFrame: main, url: url.flatMap(URL.init(string:)), originScheme: "http", originHost: host, originPort: port)
}

@Test func receiverURLIsServerOriginPagerPathAndCurrentChannel() {
    #expect(ReceiverTrust.isReceiverURL(URL(string: "http://127.0.0.1:8799/pager?ch=duty"), config: cfg))
    #expect(!ReceiverTrust.isReceiverURL(URL(string: "http://127.0.0.1:8799/pager?ch=demo"), config: cfg))  // old channel
    #expect(!ReceiverTrust.isReceiverURL(URL(string: "http://127.0.0.1:8799/pager"), config: cfg))
    #expect(!ReceiverTrust.isReceiverURL(URL(string: "http://127.0.0.1:8799/?channel=duty"), config: cfg))
    #expect(!ReceiverTrust.isReceiverURL(URL(string: "http://127.0.0.1:8798/pager?ch=duty"), config: cfg))
    #expect(!ReceiverTrust.isReceiverURL(URL(string: "https://127.0.0.1:8799/pager?ch=duty"), config: cfg))
    #expect(!ReceiverTrust.isReceiverURL(URL(string: "http://localhost:8799/pager?ch=duty"), config: cfg))  // strict host for documents
    #expect(!ReceiverTrust.isReceiverURL(nil, config: cfg))
    let prefixed = ReceiverConfig(serverBase: "https://h.example/s99", channel: "demo")
    #expect(ReceiverTrust.isReceiverURL(URL(string: "https://h.example:443/s99/pager?ch=demo"), config: prefixed))
}

@Test func bridgeAndLinkSourceShareOneRule() {
    #expect(ReceiverTrust.allows(frame("http://127.0.0.1:8799/pager?ch=duty"), config: cfg))
    #expect(!ReceiverTrust.allows(frame("http://127.0.0.1:8799/pager?ch=duty", main: false), config: cfg))
    #expect(!ReceiverTrust.allows(frame("http://127.0.0.1:8799/pager?ch=duty", host: "evil.example", port: 0), config: cfg))
    #expect(!ReceiverTrust.allows(frame("http://127.0.0.1:8799/pager?ch=demo"), config: cfg))
    let ok = "http://localhost:8799/evidence/duty/slug-fix-17/#ready"
    #expect(PagerNavigationGuard.externalOpen(source: frame("http://127.0.0.1:8799/pager?ch=duty"), raw: ok, config: cfg) != nil)
    #expect(PagerNavigationGuard.externalOpen(source: frame("http://127.0.0.1:8799/pager?ch=duty", main: false), raw: ok, config: cfg) == nil)
    #expect(PagerNavigationGuard.externalOpen(source: frame("http://127.0.0.1:8799/pager?ch=duty"), raw: "http://h/evidence/duty/x/", config: cfg) == nil)
}

@Test func navigationPolicyCancelsSubframesAndForeignDocuments() {
    let pager = URL(string: "http://127.0.0.1:8799/pager?ch=duty")
    #expect(PagerNavigationGuard.policy(isMainFrame: true, url: pager, config: cfg) == .allow)
    #expect(PagerNavigationGuard.policy(isMainFrame: false, url: pager, config: cfg) == .cancel)
    #expect(PagerNavigationGuard.policy(isMainFrame: true, url: URL(string: "http://evil.example/pager?ch=duty"), config: cfg) == .cancel)
    #expect(PagerNavigationGuard.policy(isMainFrame: true, url: URL(string: "http://127.0.0.1:8799/"), config: cfg) == .cancel)
}

@Test func ownCancelsAreNotLiveFailures() {
    #expect(!PagerNavigationGuard.isRealFailure(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
    #expect(!PagerNavigationGuard.isRealFailure(NSError(domain: "WebKitErrorDomain", code: 102)))
    #expect(PagerNavigationGuard.isRealFailure(NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotConnectToHost)))
}

@Test func liveIsReadyOnlyForATrustedMarkedMainDocument() {
    let url = URL(string: "http://127.0.0.1:8799/pager?ch=duty")!
    let r = { (k: ReceiverLoader.Kind?, main: Bool, u: URL?, st: Int?, m: String?) in
        ReceiverLoader.responseAllowed(kind: k, isMainFrame: main, url: u, httpStatus: st, marker: m, config: cfg)
    }
    #expect(r(.live, true, url, 200, "1"))
    #expect(!r(.live, true, url, 200, nil))
    #expect(!r(.live, true, url, 500, "1"))
    #expect(!r(.live, false, url, 200, "1"))
    #expect(!r(.live, true, url, nil, nil))
    #expect(!r(.live, true, URL(string: "http://127.0.0.1:8799/other?ch=duty"), 200, "1"))
    // Placeholder (loadHTMLString): non-HTTP response for the trusted base URL only.
    #expect(r(.placeholder, true, url, nil, nil))
    #expect(!r(.placeholder, true, url, 200, "1"))
    #expect(!r(nil, true, url, 200, "1"))  // no current attempt
}

@Test func probeChecksTheFinalURLAfterRedirects() {
    let url = URL(string: "http://127.0.0.1:8799/pager?ch=duty")
    #expect(ReceiverLoader.probeAccepts(status: 200, header: "1", finalURL: url, config: cfg))
    #expect(!ReceiverLoader.probeAccepts(status: 200, header: "1", finalURL: URL(string: "http://evil.example/pager?ch=duty"), config: cfg))
    #expect(!ReceiverLoader.probeAccepts(status: 200, header: "1", finalURL: URL(string: "http://127.0.0.1:8799/login"), config: cfg))
    #expect(!ReceiverLoader.probeAccepts(status: 200, header: nil, finalURL: url, config: cfg))
}

@Test func bridgeRequiresTheCurrentGeneration() {
    var g = cfg
    g.generation = 4
    let f = frame("http://127.0.0.1:8799/pager?ch=duty")
    #expect(JSBridge.accepts(f, gen: 4, config: g))
    #expect(!JSBridge.accepts(f, gen: 3, config: g))   // document of an older apply
    #expect(!JSBridge.accepts(f, gen: nil, config: g)) // no generation echoed
    #expect(!JSBridge.accepts(frame("http://127.0.0.1:8799/pager?ch=duty", main: false), gen: 4, config: g))
    var h = g
    h.generation = 5
    #expect(g != h && g.sameTarget(h))
}

@Test func liveReceiverNeedsMarkerAndRetryBacksOff() {
    #expect(ReceiverLoader.isLiveReceiver(status: 200, header: "1"))
    #expect(!ReceiverLoader.isLiveReceiver(status: 200, header: nil))  // unrelated service on the port
    #expect(!ReceiverLoader.isLiveReceiver(status: 404, header: "1"))
    #expect(ReceiverLoader.retryDelaysSec == [5, 10, 30, 60])
    #expect(ReceiverLoader.retryDelay(attempt: 0) == 5)
    #expect(ReceiverLoader.retryDelay(attempt: 99) == 60)
    #expect(ReceiverLoader.readyTimeoutSec == 10)
    #expect(PagerController.maxAttempts == 5)
}

private func rec(_ id: String, _ state: PageState) -> PageRecord {
    PageRecord(signalId: id, code: "200", text: "X", link: nil, receivedAt: Date(timeIntervalSince1970: 0), state: state, resolution: nil)
}

@Test func pageStateNeverMovesBackwards() {
    #expect(PageStore.merge(rec("a", .acked), rec("a", .ringing)).state == .acked)
    #expect(PageStore.merge(rec("a", .resolved), rec("a", .acked)).state == .resolved)
    #expect(PageStore.merge(rec("a", .ringing), rec("a", .acked)).state == .acked)
    #expect(PageStore.merge(nil, rec("a", .ringing)).state == .ringing)
}

@MainActor @Test func storeKeepsTerminalStateAcrossLateEvents() {
    let s = PageStore()
    _ = s.apply(.initial(pages: [rec("a", .ringing)], liveness: nil))
    _ = s.apply(.page(rec("a", .resolved)))
    _ = s.apply(.page(rec("a", .acked)))  // late, out of order
    #expect(s.page("a")?.state == .resolved)
    _ = s.apply(.initial(pages: [rec("a", .acked)], liveness: nil))  // stale snapshot
    #expect(s.page("a")?.state == .resolved)
    s.setLocal("a", state: .acked)  // our own late result
    #expect(s.page("a")?.state == .resolved)
    #expect(!s.isUnsynced("a"))
}

@MainActor @Test func unsyncedLocalMarkIsSeparateUntilServerConfirms() {
    let s = PageStore()
    _ = s.apply(.initial(pages: [rec("a", .ringing)], liveness: nil))
    s.setLocal("a", state: .acked, result: .pendingSync, attempts: 1)  // POST failed transiently
    #expect(s.page("a")?.state == .acked)
    #expect(s.page("a")?.synced == false)
    #expect(s.authoritative["a"]?.state == .ringing)  // server view unchanged
    #expect(s.local["a"]?.result == .pendingSync)
    _ = s.apply(.initial(pages: [rec("a", .ringing)], liveness: nil))  // reconnect: server still ringing
    #expect(s.isUnsynced("a"))
    s.updateLocal("a", result: .retriesExhausted, attempts: 5)
    #expect(s.local["a"]?.attempts == 5)
    s.applyServer(rec("a", .acked))  // the server caught up
    #expect(!s.isUnsynced("a"))
    #expect(s.page("a")?.synced == true)
    s.applyServer(rec("a", .resolved))  // LOG elsewhere
    #expect(s.pending.isEmpty)
}

@MainActor @Test func queuedMarkWithoutAServerPageIsDropped() {
    let s = PageStore()
    _ = s.apply(.initial(pages: [rec("a", .ringing), rec("b", .ringing)], liveness: nil))
    s.setLocal("a", state: .acked)
    s.setLocal("b", state: .acked)
    _ = s.apply(.initial(pages: [rec("b", .ringing)], liveness: nil))  // "a" is gone on the server
    #expect(s.local["a"] == nil)
    #expect(s.local["b"] != nil)
    s.removeAuthoritatively("b")  // POST answered not_found
    #expect(s.local["b"] == nil && s.page("b") == nil)
}

@MainActor @Test func spec04SignalOnlyServerKeepsLocalState() {
    let s = PageStore()
    _ = s.apply(.initial(pages: nil, liveness: nil))  // spec 04: no pages in init
    #expect(!s.serverAuthoritative)
    _ = s.apply(.signal(rec("a", .ringing), liveness: nil))
    s.setLocal("a", state: .acked, result: .localOnly)
    #expect(s.page("a")?.state == .acked)
    #expect(s.page("a")?.synced == false)
    #expect(s.local["a"]?.result == .localOnly)
}

@Test func documentIdentityIsPathAndQuery() {
    let u = URL(string: "http://127.0.0.1:8799/pager?ch=duty")!
    #expect(ReceiverLoader.sameDocumentURL(URL(string: "http://127.0.0.1:8799/pager?ch=duty"), u))
    #expect(!ReceiverLoader.sameDocumentURL(URL(string: "http://127.0.0.1:8799/pager?ch=demo"), u))
    #expect(!ReceiverLoader.sameDocumentURL(URL(string: "http://127.0.0.1:8799/pager"), u))
    #expect(!ReceiverLoader.sameDocumentURL(nil, u))
}

@Test func attemptTokenIsFreshAndInTheURL() {
    let a = ReceiverLoader.newToken()
    let b = ReceiverLoader.newToken()
    #expect(a.count == 32 && a != b)
    let base = URL(string: "http://127.0.0.1:8799/pager?ch=duty")!
    let u = ReceiverLoader.tokenized(base, token: a)!
    #expect(ReceiverTrust.isReceiverURL(u, config: cfg))  // still the trusted receiver URL
    #expect(ReceiverLoader.sameDocumentURL(u, u))
    #expect(!ReceiverLoader.sameDocumentURL(base, u))  // untokenized load is not this attempt
    #expect(!ReceiverLoader.sameDocumentURL(ReceiverLoader.tokenized(base, token: b), u))  // another attempt
    #expect(ReceiverLoader.tokenized(u, token: b)?.query?.components(separatedBy: "rx=").count == 2)  // replaced, not duplicated
}

@Test func readyRuleFollowsEachLoadLifecycle() {
    let base = URL(string: "http://127.0.0.1:8799/pager?ch=duty")!
    let u = ReceiverLoader.tokenized(base, token: "t1")!
    let other = ReceiverLoader.tokenized(base, token: "t2")!
    // Live needs the approved response.
    #expect(ReceiverLoader.readyAllowed(kind: .live, responseApproved: true, finishedURL: u, attemptURL: u, config: cfg))
    #expect(!ReceiverLoader.readyAllowed(kind: .live, responseApproved: false, finishedURL: u, attemptURL: u, config: cfg))
    // Placeholder has no response policy call; navigation identity + token URL suffice.
    #expect(ReceiverLoader.readyAllowed(kind: .placeholder, responseApproved: false, finishedURL: u, attemptURL: u, config: cfg))
    #expect(!ReceiverLoader.readyAllowed(kind: .placeholder, responseApproved: false, finishedURL: other, attemptURL: u, config: cfg))
    #expect(!ReceiverLoader.readyAllowed(kind: .placeholder, responseApproved: false, finishedURL: nil, attemptURL: u, config: cfg))
    let wrongChannel = ReceiverLoader.tokenized(URL(string: "http://127.0.0.1:8799/pager?ch=demo")!, token: "t1")!
    #expect(!ReceiverLoader.readyAllowed(kind: .placeholder, responseApproved: false, finishedURL: wrongChannel, attemptURL: wrongChannel, config: cfg))
}
