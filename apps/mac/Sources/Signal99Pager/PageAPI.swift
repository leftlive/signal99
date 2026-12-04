import Foundation

/// Spec 05 page endpoints (REQ-118, REQ-122).
///
/// Item #23 review: a result is classified from the server's capability and the
/// structured body, not the status code alone.
/// - `server`: 2xx with `{"page": …}` for the same id. The page is adopted as authoritative.
/// - `legacyLocalOnly`: 404 from a server that has never shown page state
///   (spec 04, no page routes). The local mark is all there is; never retried.
/// - `notFound`: 404 with `{"error":"not_found"}`. The spec 05 server says this
///   page does not exist in this channel. Authoritative: drop the queued mark.
/// - `transient`: no HTTP answer, 408/429/5xx, a 2xx without a usable page, or a
///   404 without the structured body from a server known to have page routes.
///   The mark stays queued for a later retry.
/// - `rejected(status)`: any other 4xx (e.g. 400 bad id). Not retried; the mark is dropped.
struct PageAPI: Sendable {
    enum Outcome: Equatable, Sendable {
        case server
        case legacyLocalOnly
        case notFound
        case transient(Int)  // 0 = no HTTP answer
        case rejected(Int)
    }

    struct Response: Equatable, Sendable {
        var outcome: Outcome
        var page: PageRecord?
    }

    var base: String
    var channel: String
    var session: URLSession = .shared

    private func url(_ id: String, _ action: String) -> URL? {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))
        guard let c = channel.addingPercentEncoding(withAllowedCharacters: allowed),
              let i = id.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "\(base)/api/pages/\(c)/\(i)/\(action)")
    }

    /// `serverHasPages`: the native stream has seen `init.pages` or a `page` event from this server.
    static func classify(status: Int, body: Data?, signalId: String, serverHasPages: Bool) -> Response {
        switch status {
        case 200...299:
            if let p = body.flatMap({ page(from: $0, signalId: signalId) }) { return Response(outcome: .server, page: p) }
            return Response(outcome: .transient(status), page: nil)
        case 404:
            if errorCode(body) == "not_found" { return Response(outcome: .notFound, page: nil) }
            return Response(outcome: serverHasPages ? .transient(404) : .legacyLocalOnly, page: nil)
        case 0, 408, 429, 500...599:
            return Response(outcome: .transient(status), page: nil)
        default:
            return Response(outcome: .rejected(status), page: nil)
        }
    }

    static func errorCode(_ body: Data?) -> String? {
        guard let body, let j = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else { return nil }
        return j["error"] as? String
    }

    /// `{"page": {...}}` from the spec 05 routes. Must be the page we asked about.
    static func page(from data: Data, signalId: String) -> PageRecord? {
        guard let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let p = (j["page"] as? [String: Any]).flatMap(StreamEvent.pageRecord),
              p.signalId == signalId
        else { return nil }
        return p
    }

    func ack(signalId: String, serverHasPages: Bool) async -> Response {
        await post(url(signalId, "ack"), signalId: signalId, body: nil, serverHasPages: serverHasPages)
    }

    /// LOG key is always `logged`, never `done`.
    func log(signalId: String, serverHasPages: Bool) async -> Response {
        await post(url(signalId, "resolve"), signalId: signalId, body: ["resolution": "logged"], serverHasPages: serverHasPages)
    }

    func soundPresence() async {
        guard let endpoint = URL(string: "\(base)/api/pages/\(channel)/sound-presence") else { return }
        _ = try? await sendSoundRequest(endpoint)
    }

    struct RingGrant: Sendable {
        let play: Bool
        let reservation: String?
    }

    func requestRing(signalId: String) async -> RingGrant {
        guard let endpoint = url(signalId, "ring"),
              let (data, _) = try? await sendSoundRequest(endpoint, body: ["client": "mac", "confirm": true]),
              let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return RingGrant(play: false, reservation: nil)
        }
        return RingGrant(play: value["play"] as? Bool == true, reservation: value["reservation"] as? String)
    }

    func confirmRing(signalId: String, reservation: String, played: Bool) async {
        guard let endpoint = url(signalId, "ring") else { return }
        _ = try? await sendSoundRequest(endpoint, body: ["client": "mac", "reservation": reservation, "played": played])
    }

    private func sendSoundRequest(_ endpoint: URL, body: [String: Any] = ["client": "mac"]) async throws -> (Data, URLResponse) {
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 3
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await session.data(for: request)
    }

    private func post(_ url: URL?, signalId: String, body: [String: String]?, serverHasPages: Bool) async -> Response {
        guard let url else { return Response(outcome: .rejected(0), page: nil) }  // id can't form a URL
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 5
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (data, resp) = try await session.data(for: req)
            return Self.classify(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, body: data, signalId: signalId, serverHasPages: serverHasPages)
        } catch {
            return Response(outcome: .transient(0), page: nil)
        }
    }
}
