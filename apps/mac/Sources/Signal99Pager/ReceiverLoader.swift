import Foundation
import WebKit

/// Picks the receiver document: live `{server}/pager?ch=` or the bundled
/// placeholder (REQ-109, REQ-110). Only the URL changes.
///
/// One rule set for both documents (item #23 review):
/// - Sound: native owns it and rings from its own SSE for new signals only.
///   Neither document asks native to ring (the bridge has no `ring`).
/// - Every load is one `Attempt`: a fresh random token in its URL (`rx=`), the
///   `WKNavigation` it started, its kind (live / placeholder) and the config
///   generation. The attempt is registered before the load starts. Each callback
///   first proves ownership (exact path + query with the token) and only then
///   updates claim or admission; `didFinish` and failures must also match the
///   `WKNavigation`. A late callback for an older navigation, token or
///   generation is ignored.
/// - Live means ready: the probe passes (2xx + `X-Signal99-Receiver: 1`, and
///   the final URL after redirects is still the receiver URL), the main-frame
///   response of *this* attempt passes the same check, and *this* navigation
///   finishes within `readyTimeoutSec`.
/// - A bad response, a load error, the timeout or a web-process exit falls back
///   to the placeholder and restarts probing: 5 s, 10 s, 30 s, then every 60 s.
///   A placeholder that itself fails to load is retried once per probe cycle
///   (no tight loop). A settings change (new generation) restarts everything.
/// - The fallback LCD gets native's real ACK/LOG results (`deliver`) and, when
///   its document is ready, the current local marks (`onPlaceholderReady`).
@MainActor
final class ReceiverLoader {
    enum Kind: Equatable, Sendable { case live, placeholder }

    enum Phase: Equatable {
        case idle
        case placeholder
        case loadingLive(URL)
        case live(URL)
    }

    struct Attempt {
        let id: Int
        let kind: Kind
        /// Receiver URL plus `rx=<token>`: a fresh 128-bit random token per
        /// controlled load. The token makes this attempt's document identity
        /// verifiable on every callback (navigation action, response, bridge
        /// frame, link-click source) by exact path + query match. The server and
        /// the web receiver ignore `rx`.
        let url: URL
        let token: String
        let generation: UInt64
        /// Set right after `load` / `loadHTMLString` returns; `didFinish` and failures must match it.
        var navigation: WKNavigation?
        /// The one main-frame navigation action this attempt started has been seen.
        /// Any other main-frame navigation (a reload, a script `location = same URL`)
        /// is unregistered and cancelled (`claimNavigation`).
        var actionClaimed = false
        /// The first main-frame response after the claim was seen. A second one
        /// (or one before the claim) can't approve this attempt.
        var responseSeen = false
        var responseApproved = false
        var finished = false
    }

    private(set) var phase: Phase = .idle
    var usingLive: Bool { if case .live = phase { return true } else { return false } }
    private(set) var attempt: Attempt?
    private var attemptCounter = 0
    /// Consecutive real live-load failures (bad response, load error, timeout,
    /// process exit). Backoff continues from here instead of restarting at 5 s;
    /// reset when a live document becomes ready or the config changes.
    private(set) var failureStreak = 0

    private var loggedFallback = false
    private var retry: Task<Void, Never>?
    private var readyTimer: Task<Void, Never>?
    private var target: (webView: WKWebView, config: ReceiverConfig)?
    /// Called when the placeholder document of the current attempt finished loading.
    var onPlaceholderReady: (() -> Void)?

    nonisolated static let retryDelaysSec: [UInt64] = [5, 10, 30, 60]
    nonisolated static let readyTimeoutSec: UInt64 = 10
    nonisolated static let receiverHeader = "X-Signal99-Receiver"

    nonisolated static func retryDelay(attempt: Int) -> UInt64 {
        retryDelaysSec[min(max(attempt, 0), retryDelaysSec.count - 1)]
    }

    /// 2xx and the server's receiver marker; an unrelated service on the port fails closed.
    nonisolated static func isLiveReceiver(status: Int, header: String?) -> Bool {
        (200...299).contains(status) && header == "1"
    }

    /// Probe result: marker present and the final URL (after any redirect) is still the receiver URL.
    nonisolated static func probeAccepts(status: Int, header: String?, finalURL: URL?, config: ReceiverConfig) -> Bool {
        isLiveReceiver(status: status, header: header) && ReceiverTrust.isReceiverURL(finalURL, config: config)
    }

    /// Ready rule per load lifecycle (item #23, real-device finding on daefa3e).
    /// Both kinds need: `didFinish` for this attempt's own `WKNavigation` (checked by
    /// the caller), the main frame showing this attempt's tokenized receiver URL of
    /// the current config.
    /// - live (remote HTTP document): also the approved main-frame response
    ///   (2xx + `X-Signal99-Receiver: 1`), so an unverified server document never acts.
    /// - placeholder (bundled HTML from our own `loadHTMLString`): no network
    ///   response exists, and WebKit does not call the response policy for it, so
    ///   the WKNavigation identity plus the token URL is the proof.
    nonisolated static func readyAllowed(kind: Kind, responseApproved: Bool, finishedURL: URL?, attemptURL: URL, config: ReceiverConfig) -> Bool {
        guard sameDocumentURL(finishedURL, attemptURL), ReceiverTrust.isReceiverURL(finishedURL, config: config) else { return false }
        switch kind {
        case .live: return responseApproved
        case .placeholder: return true
        }
    }

    /// Main-frame response policy for the current attempt.
    /// - live: an HTTP response for the trusted URL that passes `isLiveReceiver`.
    /// - placeholder: a non-HTTP response (`loadHTMLString`) for the trusted base URL.
    nonisolated static func responseAllowed(kind: Kind?, isMainFrame: Bool, url: URL?, httpStatus: Int?, marker: String?, config: ReceiverConfig) -> Bool {
        guard isMainFrame, let kind, ReceiverTrust.isReceiverURL(url, config: config) else { return false }
        switch kind {
        case .live:
            guard let httpStatus else { return false }
            return isLiveReceiver(status: httpStatus, header: marker)
        case .placeholder:
            return httpStatus == nil
        }
    }

    static func placeholderHTML() -> String? {
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        let source = [
            (cwd.appendingPathComponent("Resources"), cwd.appendingPathComponent("../../apps/web/public/assets/pager")),
            (cwd.appendingPathComponent("apps/mac/Resources"), cwd.appendingPathComponent("apps/web/public/assets/pager")),
        ]
        let bundled = Bundle.main.resourceURL.map { [($0, $0.appendingPathComponent("Pager"))] } ?? []
        for (resource, assets) in bundled + source {
            guard let html = try? String(contentsOf: resource.appendingPathComponent("pager-placeholder.html"), encoding: .utf8),
                  let css = try? String(contentsOf: assets.appendingPathComponent("d1.css"), encoding: .utf8),
                  let png = try? Data(contentsOf: assets.appendingPathComponent("d1.png")) else { continue }
            // Inline the packaged assets so the document keeps the server origin
            // it needs for SSE and bridge authorization, even with no HTTP route.
            return html.replacingOccurrences(of: "/* PAGER_D1_CSS */", with:
                css.replacingOccurrences(of: "./d1.png", with: "data:image/png;base64," + png.base64EncodedString()))
        }
        return nil
    }

    var config: ReceiverConfig? { target?.config }

    private func isCurrent(_ gen: UInt64) -> Bool { target?.config.generation == gen }

    func load(into webView: WKWebView, config: ReceiverConfig) {
        cancelTimers()
        attempt = nil
        failureStreak = 0
        phase = .idle
        target = (webView, config)
        let gen = config.generation
        guard let liveURL = config.receiverURL else {
            fallBack(reason: "no receiver URL", liveFailure: false)
            return
        }
        Task { [weak self] in
            let ok = await Self.probe(liveURL, config: config)
            guard let self, self.isCurrent(gen) else { return }
            if ok { self.startLive(liveURL) } else { self.fallBack(reason: "probe failed", liveFailure: false) }
        }
    }

    // MARK: navigation guard callbacks (all keyed to the current attempt)

    /// Main-frame navigation action: allowed once, for the attempt we started,
    /// to exactly its URL. Everything else is an unregistered load.
    func claimNavigation(url: URL?) -> Bool {
        guard var a = attempt, !a.actionClaimed, isCurrent(a.generation), Self.sameDocumentURL(url, a.url) else { return false }
        a.actionClaimed = true
        attempt = a
        return true
    }

    /// Path and query equal (the receiver URL always carries `?ch=`).
    nonisolated static func sameDocumentURL(_ a: URL?, _ b: URL) -> Bool {
        guard let a else { return false }
        return a.path == b.path && (a.query ?? "") == (b.query ?? "")
    }

    /// The document that may act right now: the current attempt, finished, same
    /// generation, and the frame shows that attempt's URL.
    func isCurrentDocument(url: URL?, generation: UInt64) -> Bool {
        guard let a = attempt, a.finished, a.generation == generation, isCurrent(generation) else { return false }
        return Self.sameDocumentURL(url, a.url)
    }

    /// The response policy can't name its `WKNavigation`, so it is matched by
    /// URL and kind against the current attempt and recorded on it; `didFinish`
    /// then requires the same navigation object *and* an approved response.
    func decideResponse(isMainFrame: Bool, url: URL?, httpStatus: Int?, marker: String?) -> Bool {
        guard let config, var a = attempt, a.generation == config.generation else { return false }
        // Ownership first: a response that isn't for this attempt's tokenized URL
        // (or not for the main frame) is refused and leaves the attempt untouched.
        guard isMainFrame, Self.sameDocumentURL(url, a.url) else {
            Log.line("receiver response refused: not this attempt main=\(isMainFrame)")
            return false
        }
        // Then admission: only the first response after this attempt's own claimed action.
        let first = a.actionClaimed && !a.responseSeen
        a.responseSeen = true
        let ok = first
            && Self.responseAllowed(kind: a.kind, isMainFrame: true, url: url, httpStatus: httpStatus, marker: marker, config: config)
        if ok { a.responseApproved = true }
        attempt = a
        if !ok, isMainFrame {
            Log.line("receiver \(a.kind) response refused first=\(first) status=\(httpStatus.map(String.init) ?? "-") marker=\(marker ?? "-")")
            if a.kind == .live { fallBack(reason: "bad live response", liveFailure: true) }
        }
        return ok
    }

    func didFinish(_ navigation: WKNavigation?, url: URL?) {
        guard var a = attempt, let config, a.generation == config.generation,
              let navigation, navigation === a.navigation
        else { return }  // late callback from an older navigation
        guard Self.readyAllowed(kind: a.kind, responseApproved: a.responseApproved, finishedURL: url, attemptURL: a.url, config: config) else {
            Log.line("receiver \(a.kind) finished but not ready: approved=\(a.responseApproved) url-match=\(Self.sameDocumentURL(url, a.url))")
            if a.kind == .live { fallBack(reason: "live finished unapproved", liveFailure: true) }
            return
        }
        a.finished = true
        attempt = a
        switch a.kind {
        case .live:
            readyTimer?.cancel()
            readyTimer = nil
            failureStreak = 0
            phase = .live(a.url)
            Log.line("receiver live ready \(a.url.path) gen=\(a.generation)")
        case .placeholder:
            Log.line("receiver placeholder ready gen=\(a.generation)")
            onPlaceholderReady?()
        }
    }

    /// Load error for `navigation` (nil = web process exit, which hits the current attempt).
    func failed(_ navigation: WKNavigation?, processExited: Bool) {
        guard let a = attempt, isCurrent(a.generation) else { return }
        if !processExited {
            guard let navigation, navigation === a.navigation else { return }  // late, older navigation
        }
        switch a.kind {
        case .live:
            fallBack(reason: processExited ? "live web process exited" : "live load failed", liveFailure: true)
        case .placeholder:
            // Don't reload the placeholder in a loop: a dead process reloads it once;
            // a load error waits for the next probe cycle (scheduleRetry is running).
            if processExited, let t = target { loadPlaceholder(t.webView, config: t.config) }
        }
    }

    /// Native's real ACK/LOG result, only into the current, finished, trusted placeholder.
    func deliver(_ report: ActionReport) {
        guard let a = attempt, a.kind == .placeholder, a.finished, isCurrent(report.generation), a.generation == report.generation,
              let web = target?.webView
        else { return }
        var payload: [String: Any] = ["signalId": report.signalId, "action": report.action, "result": report.result.rawValue, "gen": report.generation]
        if let st = report.state { payload["state"] = st }
        callPlaceholder("__signal99Result", payload, web)
    }

    /// Current local marks, sent when the placeholder document is ready.
    func syncMarks(_ marks: [[String: Any]], generation: UInt64) {
        guard let a = attempt, a.kind == .placeholder, a.finished, a.generation == generation, isCurrent(generation),
              let web = target?.webView
        else { return }
        callPlaceholder("__signal99Sync", ["gen": generation, "marks": marks], web)
    }

    /// The payload is JSON-encoded by JSONSerialization, never string-built.
    private func callPlaceholder(_ fn: String, _ payload: [String: Any], _ web: WKWebView) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload), let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.\(fn) && window.\(fn)(\(json));", completionHandler: nil)
    }

    // MARK: internals

    /// 128 random bits, hex. `SystemRandomNumberGenerator` is cryptographically secure on Apple platforms.
    nonisolated static func newToken() -> String {
        var g = SystemRandomNumberGenerator()
        return (0..<2).map { _ in String(format: "%016llx", g.next() as UInt64) }.joined()
    }

    /// `base` with `rx=<token>` added (any existing `rx` replaced).
    nonisolated static func tokenized(_ base: URL, token: String) -> URL? {
        guard var c = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        var items = (c.queryItems ?? []).filter { $0.name != "rx" }
        items.append(URLQueryItem(name: "rx", value: token))
        c.queryItems = items
        return c.url
    }

    /// Register the attempt *before* starting the load, so the navigation-action
    /// callback always finds it; the `WKNavigation` is attached right after.
    private func beginAttempt(_ kind: Kind, base: URL) -> URL? {
        let token = Self.newToken()
        guard let url = Self.tokenized(base, token: token) else { return nil }
        attemptCounter += 1
        attempt = Attempt(id: attemptCounter, kind: kind, url: url, token: token, generation: target?.config.generation ?? 0, navigation: nil)
        return url
    }

    private func attach(_ navigation: WKNavigation?) {
        attempt?.navigation = navigation
    }

    private func startLive(_ base: URL) {
        guard let t = target, isCurrent(t.config.generation) else { return }  // check before I/O
        cancelTimers()
        guard let url = beginAttempt(.live, base: base) else { return }
        phase = .loadingLive(url)
        let nav = t.webView.load(URLRequest(url: url))
        attach(nav)
        let attemptId = attemptCounter
        Log.line("receiver live loading \(url.path) gen=\(t.config.generation)")
        readyTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.readyTimeoutSec * 1_000_000_000)
            guard !Task.isCancelled, let self, self.attempt?.id == attemptId, case .loadingLive = self.phase else { return }
            self.fallBack(reason: "live not ready in \(Self.readyTimeoutSec)s", liveFailure: true)
        }
    }

    /// `liveFailure`: a live document actually failed (not just a failed probe).
    /// Consecutive failures continue the backoff (5, 10, 30, 60 s) instead of restarting it.
    private func fallBack(reason: String, liveFailure: Bool) {
        guard let t = target else { return }
        let step = failureStreak
        if liveFailure { failureStreak += 1 }
        Log.line("receiver fallback: \(reason) streak=\(failureStreak)")
        cancelTimers()
        loadPlaceholder(t.webView, config: t.config)
        scheduleRetry(gen: t.config.generation, attempt: liveFailure ? step : 0)
    }

    private func cancelTimers() {
        retry?.cancel()
        retry = nil
        readyTimer?.cancel()
        readyTimer = nil
    }

    private func scheduleRetry(gen: UInt64, attempt n: Int) {
        guard let t = target, let liveURL = t.config.receiverURL else { return }
        let cfg = t.config
        let delay = Self.retryDelay(attempt: n)
        retry = Task { [weak self] in
            try? await Task.sleep(nanoseconds: delay * 1_000_000_000)
            guard !Task.isCancelled else { return }
            let ok = await Self.probe(liveURL, config: cfg)
            guard let self, self.isCurrent(gen), self.phase == .placeholder else { return }
            if ok {
                Log.line("receiver live route answered after attempt \(n + 1)")
                self.startLive(liveURL)
            } else {
                // A placeholder whose load failed gets one reload per cycle.
                if let a = self.attempt, a.kind == .placeholder, !a.finished, let t = self.target {
                    self.loadPlaceholder(t.webView, config: t.config)
                }
                self.scheduleRetry(gen: gen, attempt: n + 1)
            }
        }
    }

    private static func probe(_ url: URL, config: ReceiverConfig) async -> Bool {
        var req = URLRequest(url: url)
        req.timeoutInterval = 3
        req.httpMethod = "GET"
        guard let (_, resp) = try? await URLSession.shared.data(for: req), let http = resp as? HTTPURLResponse else { return false }
        return probeAccepts(status: http.statusCode, header: http.value(forHTTPHeaderField: receiverHeader), finalURL: http.url, config: config)
    }

    private func loadPlaceholder(_ webView: WKWebView, config: ReceiverConfig) {
        phase = .placeholder
        if !loggedFallback { Log.line("receiver /pager unavailable, using bundled placeholder"); loggedFallback = true }
        guard let html = Self.placeholderHTML(), let base = config.receiverURL else {
            Log.line("placeholder missing from bundle")
            return
        }
        // baseURL = {server}/pager?ch=…&rx=<token>: same origin for the placeholder's
        // EventSource, and the only document URL the navigation guard and bridge trust.
        guard let url = beginAttempt(.placeholder, base: base) else { return }
        let nav = webView.loadHTMLString(html, baseURL: url)
        attach(nav)
    }
}
