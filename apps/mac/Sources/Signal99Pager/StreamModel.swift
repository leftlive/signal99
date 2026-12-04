import Foundation

enum ISO {
    nonisolated(unsafe) private static let frac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    nonisolated(unsafe) private static let plain = ISO8601DateFormatter()
    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return frac.date(from: s) ?? plain.date(from: s)
    }
}

enum PageState: String, Sendable {
    case ringing, acked, resolved

    /// Server lifecycle is one-way (spec 05 pages.ts): ringing -> acked -> resolved.
    var rank: Int {
        switch self {
        case .ringing: 0
        case .acked: 1
        case .resolved: 2
        }
    }
}

/// A PASS telegram with page state (spec 05 PageRecord, or session-local).
struct PageRecord: Equatable, Sendable {
    var signalId: String
    var code: String
    var text: String
    var link: String?
    var receivedAt: Date
    var state: PageState
    var resolution: String?
    /// false: this state is a local transition not (yet) confirmed by the server
    /// (unreachable server, or a spec 04 server without page routes). See PageStore.
    var synced: Bool = true

    var demonstration: Bool = false

    var isPending: Bool { state != .resolved }
}

/// Spec 05 `liveness` block. Only the operator presence matters to native.
struct ServerLiveness: Equatable, Sendable {
    var serverNow: Date
    var operatorLastSeen: Date?
    var hasOperator: Bool
}

enum StreamEvent: Equatable, Sendable {
    case initial(pages: [PageRecord]?, liveness: ServerLiveness?)
    case signal(PageRecord?, liveness: ServerLiveness?)
    case heartbeat(liveness: ServerLiveness?)
    case page(PageRecord)
    case other(String)

    /// Parses one SSE `data:` payload. `event` is the SSE event name, used when `type` is absent.
    static func parse(event: String, data: String) -> StreamEvent? {
        guard let json = (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any] else { return nil }
        let type = (json["type"] as? String) ?? event
        let live = liveness(json["liveness"])
        switch type {
        case "init":
            let pages = (json["pages"] as? [[String: Any]])?.compactMap(pageRecord)
            return .initial(pages: pages, liveness: live)
        case "heartbeat":
            return .heartbeat(liveness: live)
        case "signal":
            return .signal(passRecord(from: json), liveness: live)
        case "page":
            if let p = (json["page"] as? [String: Any]).flatMap(pageRecord) { return .page(p) }
            return .other("page")
        default:
            return .other(type)
        }
    }

    /// Accepts nested `signal.triage` (live server) and a top-level `triage` (older docs). PASS only.
    static func passRecord(from json: [String: Any]) -> PageRecord? {
        let signal = json["signal"] as? [String: Any]
        guard let triage = (signal?["triage"] as? [String: Any]) ?? (json["triage"] as? [String: Any]),
              (triage["decision"] as? String)?.uppercased() == "PASS",
              let code = triage["urgency_code"] as? String, Telegram.codes.contains(code)
        else { return nil }
        let text = (triage["pager_text"] as? String) ?? ""
        let id = (signal?["id"] as? String) ?? (json["id"] as? String) ?? "local_\(UUID().uuidString)"
        let received = ISO.date((signal?["receivedAt"] as? String) ?? (json["receivedAt"] as? String)) ?? Date()
        return PageRecord(signalId: id, code: code, text: text, link: (signal?["link"] as? String) ?? (json["link"] as? String),
                          receivedAt: received, state: .ringing, resolution: nil)
    }

    static func pageRecord(_ j: [String: Any]) -> PageRecord? {
        guard let id = j["signalId"] as? String, let code = j["code"] as? String, Telegram.codes.contains(code) else { return nil }
        let state = PageState(rawValue: (j["state"] as? String) ?? "") ?? .ringing
        return PageRecord(signalId: id, code: code, text: (j["text"] as? String) ?? "", link: j["link"] as? String,
                          receivedAt: ISO.date(j["receivedAt"] as? String) ?? Date(), state: state,
                          resolution: j["resolution"] as? String, demonstration: j["demonstration"] as? Bool == true)
    }

    static func liveness(_ any: Any?) -> ServerLiveness? {
        guard let j = any as? [String: Any], let now = ISO.date(j["serverNow"] as? String) else { return nil }
        let op = j["operator"] as? [String: Any]
        return ServerLiveness(serverNow: now, operatorLastSeen: ISO.date(op?["lastSeenAt"] as? String), hasOperator: op != nil)
    }
}
