import Testing
@testable import Signal99Pager

@Test func bridgeParsesKnownTypes() {
    // Single sound owner: `ring` is not part of the bridge any more (item #23).
    #expect(BridgeMessage.parse(["type": "ring", "code": "911"]) == nil)
    #expect(BridgeMessage.parse(["type": "ack", "signalId": "s1"]) == .ack(signalId: "s1"))
    #expect(BridgeMessage.parse(["type": "snooze", "signalId": "s1"]) == .snooze(signalId: "s1"))
    #expect(BridgeMessage.parse(["type": "log", "signalId": "s1"]) == .log(signalId: "s1"))
    #expect(BridgeMessage.parse("{\"type\":\"openEvidence\",\"url\":\"http://x/evidence/demo/\"}") == .openEvidence(url: "http://x/evidence/demo/"))
}

@Test func bridgeIgnoresUnknownAndMalformed() {
    #expect(BridgeMessage.parse(["type": "nope"]) == nil)
    #expect(BridgeMessage.parse(["type": "ack"]) == nil)
    #expect(BridgeMessage.parse(42) == nil)
}

@Test func settingsUrls() {
    #expect(Settings.normalize("http://127.0.0.1:8787/") == "http://127.0.0.1:8787")
    #expect(Settings.normalize("ftp://x") == nil)
    #expect(Settings.pagerURL(base: "http://h:1", channel: "demo")?.absoluteString == "http://h:1/pager?ch=demo")
    #expect(Settings.consoleURL(base: "http://h:1", channel: "demo")?.absoluteString == "http://h:1/?channel=demo&console=1")
}

@Test func bridgeLogLabelHasNoUrlOrText() {
    #expect(BridgeMessage.ack(signalId: "s1").kind == "ack id=s1")
    #expect(BridgeMessage.openEvidence(url: "http://x/evidence/demo/?q=secret").kind == "openEvidence")
}

@MainActor @Test func pagerWebViewTakesFirstClick() {
    #expect(PagerWebView(frame: .zero).acceptsFirstMouse(for: nil))
}

@Test func bridgeGenerationIsEchoedAndRequired() {
    #expect(BridgeMessage.generation(["type": "ack", "signalId": "s1", "gen": 3]) == 3)
    #expect(BridgeMessage.generation("{\"type\":\"ack\",\"signalId\":\"s1\",\"gen\":7}") == 7)
    #expect(BridgeMessage.generation(["type": "ack", "signalId": "s1"]) == nil)
    #expect(BridgeMessage.generation(["type": "ack", "gen": "3"]) == nil)
    #expect(BridgeMessage.generation(["type": "ack", "gen": 1.5]) == nil)
    #expect(BridgeMessage.generation(["type": "ack", "gen": -1]) == nil)
}
