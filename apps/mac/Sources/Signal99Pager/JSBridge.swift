import Foundation
import WebKit

/// Receiver → native messages (REQ-117). Unknown types parse to nil and are ignored.
///
/// Single sound owner (item #23): native rings from its own SSE for new signals
/// only. A receiver document never asks native to ring, so `ring` is no longer
/// part of the bridge; a legacy `{"type":"ring"}` parses to nil like any unknown type.
enum BridgeMessage: Equatable, Sendable {
    case ack(signalId: String)
    case snooze(signalId: String)
    case log(signalId: String)
    case openEvidence(url: String)

    static func parse(_ body: Any) -> BridgeMessage? {
        var obj = body as? [String: Any]
        if obj == nil, let s = body as? String, let d = s.data(using: .utf8) {
            obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
        }
        guard let obj, let type = obj["type"] as? String else { return nil }
        func str(_ k: String) -> String? {
            guard let v = obj[k] as? String, !v.isEmpty, v.count <= 2048 else { return nil }
            return v
        }
        switch type {
        case "ack": return str("signalId").map { .ack(signalId: $0) }
        case "snooze": return str("signalId").map { .snooze(signalId: $0) }
        case "log": return str("signalId").map { .log(signalId: $0) }
        case "openEvidence": return str("url").map { .openEvidence(url: $0) }
        default: return nil
        }
    }

    /// The `gen` field the receiver echoes from `nativeReady` (see ReceiverConfig.generation).
    /// Missing or non-integer means "no generation", which the bridge refuses.
    static func generation(_ body: Any) -> UInt64? {
        var obj = body as? [String: Any]
        if obj == nil, let s = body as? String, let d = s.data(using: .utf8) {
            obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
        }
        guard let n = obj?["gen"] as? NSNumber, n.int64Value >= 0, n.doubleValue == Double(n.int64Value) else { return nil }
        return UInt64(n.int64Value)
    }

    /// Log label: type plus signal id, no telegram text or URL query.
    var kind: String {
        switch self {
        case .ack(let id): "ack id=\(id)"
        case .snooze(let id): "snooze id=\(id)"
        case .log(let id): "log id=\(id)"
        case .openEvidence: "openEvidence"
        }
    }
}

/// The one configuration boundary (item #23 review). AppDelegate takes a
/// snapshot each time it applies settings, with a strictly increasing
/// `generation`. The bridge, the navigation guard, the evidence guard, the page
/// API, SNOOZE, the native SSE and every async callback capture the snapshot
/// when they start and drop their result if the generation has moved on, so
/// nothing loaded or started under an old server, channel or apply can act
/// under the new one. The receiver document gets the generation in
/// `nativeReady` and echoes it as `gen` in every bridge message.
struct ReceiverConfig: Equatable, Sendable {
    var serverBase: String
    var channel: String
    var generation: UInt64 = 0

    static var fromSettings: ReceiverConfig { ReceiverConfig(serverBase: Settings.serverBase, channel: Settings.channelId) }

    /// Same server and channel, ignoring generation (for trust checks on URLs).
    func sameTarget(_ o: ReceiverConfig) -> Bool { serverBase == o.serverBase && channel == o.channel }

    var receiverURL: URL? { Settings.pagerURL(base: serverBase, channel: channel) }
}

/// What WebKit tells us about a frame, as plain values (testable, Sendable).
struct FrameFacts: Equatable, Sendable {
    var isMainFrame: Bool
    var url: URL?
    var originScheme: String
    var originHost: String
    var originPort: Int  // 0 means the scheme default

    init(isMainFrame: Bool, url: URL?, originScheme: String, originHost: String, originPort: Int) {
        self.isMainFrame = isMainFrame
        self.url = url
        self.originScheme = originScheme
        self.originHost = originHost
        self.originPort = originPort
    }

    /// WebKit delivers frame info on the main thread; its properties are main-actor isolated.
    @MainActor init(_ frame: WKFrameInfo) {
        let o = frame.securityOrigin
        self.init(isMainFrame: frame.isMainFrame, url: frame.request.url, originScheme: o.protocol, originHost: o.host, originPort: o.port)
    }
}

/// Which documents may drive native. One rule for bridge messages, navigation,
/// and link clicks: the main frame showing `{serverBase}/pager?ch={channel}` of
/// the *current* config, on the server's origin. The bundled placeholder is
/// loaded with that URL as its base, so it passes too. Everything else fails closed.
enum ReceiverTrust {
    static func receiverPath(serverBase: String) -> String? {
        guard let base = URL(string: serverBase) else { return nil }
        var p = base.path
        while p.hasSuffix("/") { p.removeLast() }
        return p + "/pager"
    }

    static func effectivePort(_ u: URL) -> Int? {
        if let p = u.port { return p }
        switch u.scheme?.lowercased() {
        case "http": return 80
        case "https": return 443
        default: return nil
        }
    }

    static let loopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1", "[::1]"]

    /// Same scheme, host and effective port. `loopbackEquivalent` treats
    /// localhost / 127.0.0.1 / ::1 as one host; used only for evidence links,
    /// because the duty CLI writes `localhost` while the app may be set to 127.0.0.1.
    static func sameOrigin(_ a: URL, _ b: URL, loopbackEquivalent: Bool = false) -> Bool {
        guard let sa = a.scheme?.lowercased(), let sb = b.scheme?.lowercased(), sa == sb,
              let ha = a.host?.lowercased(), let hb = b.host?.lowercased()
        else { return false }
        let hostOK = ha == hb || (loopbackEquivalent && loopbackHosts.contains(ha) && loopbackHosts.contains(hb))
        return hostOK && effectivePort(a) == effectivePort(b)
    }

    /// The URL is the receiver document of this config: server origin, `/pager`, `ch` = channel.
    static func isReceiverURL(_ url: URL?, config: ReceiverConfig) -> Bool {
        guard let url, let base = URL(string: config.serverBase), let path = receiverPath(serverBase: config.serverBase),
              sameOrigin(url, base), url.path == path
        else { return false }
        let ch = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "ch" })?.value
        return ch == config.channel
    }

    static func isServerOrigin(scheme: String, host: String, port: Int, config: ReceiverConfig) -> Bool {
        guard let base = URL(string: config.serverBase) else { return false }
        var c = URLComponents()
        c.scheme = scheme
        c.host = host
        if port != 0 { c.port = port }
        guard let u = c.url else { return false }
        return sameOrigin(u, base)
    }

    /// Bridge messages, and the source of link clicks, must come from this frame.
    static func allows(_ f: FrameFacts, config: ReceiverConfig) -> Bool {
        f.isMainFrame
            && isReceiverURL(f.url, config: config)
            && isServerOrigin(scheme: f.originScheme, host: f.originHost, port: f.originPort, config: config)
    }
}

/// WKScriptMessageHandler named `signal99`. Native never scrapes the DOM.
final class JSBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "signal99"
    /// Gets the message, the config snapshot it was accepted under, and the
    /// sending frame (AppDelegate also binds it to the loader's current document).
    var onMessage: (@MainActor (BridgeMessage, ReceiverConfig, FrameFacts) -> Void)?
    /// The active config snapshot (see ReceiverConfig).
    var config: @MainActor () -> ReceiverConfig = { ReceiverConfig.fromSettings }

    /// Pure acceptance rule: trusted frame for this config, and the echoed
    /// generation equals the config's (a message from a document of an earlier apply is refused).
    nonisolated static func accepts(_ f: FrameFacts, gen: UInt64?, config: ReceiverConfig) -> Bool {
        ReceiverTrust.allows(f, config: config) && gen == config.generation
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // WKScriptMessageHandler callbacks run on the main thread.
        let facts = MainActor.assumeIsolated { FrameFacts(message.frameInfo) }
        let parsed = BridgeMessage.parse(message.body)  // Sendable values; body is not
        let gen = BridgeMessage.generation(message.body)
        let handler = onMessage
        let current = config
        Task { @MainActor in
            let cfg = current()  // captured once, at receipt
            guard Self.accepts(facts, gen: gen, config: cfg) else {
                Log.line("bridge refused: main=\(facts.isMainFrame) path=\(facts.url?.path ?? "-") gen=\(gen.map(String.init) ?? "-") current=\(cfg.generation)")
                return
            }
            guard let parsed else { return }
            handler?(parsed, cfg, facts)
        }
    }

    /// One-shot `nativeReady` config at document start (REQ-117), only in the
    /// receiver document of this config. Native re-checks every message anyway.
    static func nativeReadyScript(_ config: ReceiverConfig) -> WKUserScript {
        let cfg: [String: Any] = ["type": "nativeReady", "serverBase": config.serverBase, "channelId": config.channel, "generation": config.generation]
        let json = (try? JSONSerialization.data(withJSONObject: cfg)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        let expect: [String] = [ReceiverTrust.receiverPath(serverBase: config.serverBase) ?? "/pager", config.channel]
        let expectJSON = (try? JSONSerialization.data(withJSONObject: expect)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        let src = """
        (function () {
          var e = \(expectJSON);
          if (window.top !== window || location.pathname !== e[0]) return;
          if (new URLSearchParams(location.search).get('ch') !== e[1]) return;
          window.__signal99Native = \(json);
          document.addEventListener('DOMContentLoaded', function () {
            window.postMessage(window.__signal99Native, location.origin);
          });
        })();
        """
        return WKUserScript(source: src, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }
}
