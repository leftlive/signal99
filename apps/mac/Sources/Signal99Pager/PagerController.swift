import AppKit

/// A real result of a native ACK/LOG, reported back to the trusted fallback LCD.
struct ActionReport: Equatable, Sendable {
    enum Result: String, Sendable {
        case sent               // native started a POST for this action (user press or automatic retry)
        case confirmed          // server stored it; `state` is the server's
        case localOnly = "local-only"         // spec 04 server: local mark only
        case pendingSync = "pending-sync"     // transient failure, queued for retry
        case retriesExhausted = "retries-exhausted"
        case rejected           // server refused (4xx); mark dropped
        case notFound = "not-found"           // server has no such page; mark dropped
        case skipped            // nothing to send (server already past this state)
        case busy               // a write for this page is still in flight; press ignored
    }

    var signalId: String
    var action: String  // "ack" | "log"
    var result: Result
    var state: String?  // server state when confirmed or skipped
    var generation: UInt64
}

/// Routes receiver messages and stream events to audio, state, and the menu.
///
/// Item #23 review:
/// - Every entry point captures the config snapshot (with its generation) at
///   receipt: bridge messages come with the snapshot they were accepted under,
///   the native SSE stream is tagged with the generation it was opened for, and
///   each POST carries its snapshot. A result whose generation is no longer
///   current is dropped.
/// - Retry rule for local marks (the queue is `store.local`): at most one POST
///   in flight per page; automatic retries happen only when an `init` arrives
///   (stream connect or reconnect) from a server that has page routes; a mark gets
///   at most `maxAttempts` POSTs counting the user's press, after which it stays
///   local as `retries-exhausted` until the user presses the key again (manual
///   retry: ACK stays available on the fallback LCD for an exhausted ACK mark, LOG
///   for an exhausted LOG mark; the count restarts at 1) or the server reaches that
///   state on its own. Marks whose page the server no longer has (absent from
///   `init`, or `not_found`) are dropped, and a late 2xx for such a page is ignored.
/// - A press for a page whose write is still in flight is answered `busy`.
@MainActor
final class PagerController {
    nonisolated static let maxAttempts = 5

    let beeper = Beeper()
    private var soundPresence: Task<Void, Never>?
    let snooze = SnoozeScheduler()
    private var lastRingCode: String?
    /// Code per signal, so SNOOZE re-rings the right pattern.
    private var codeBySignal: [String: String] = [:]
    /// One POST in flight per page.
    private var inFlight: Set<String> = []

    let store = PageStore()
    private var sse: SSEClient?
    /// Generation the current native stream was opened for.
    private var streamGeneration: UInt64?
    let monitor = LinkMonitor()
    var onFreshPage: ((PageRecord) -> Void)?
    var onChange: (() -> Void)?
    var onInitialChannel: ((String) -> Void)?
    /// Real ACK/LOG results for the fallback LCD (AppDelegate forwards to the loader).
    var onReport: ((ActionReport) -> Void)?

    /// The active config snapshot (ReceiverConfig).
    var config: () -> ReceiverConfig = { ReceiverConfig.fromSettings }

    /// (Re)connect the native stream for this snapshot. Resets the session-local list.
    func connect(_ cfg: ReceiverConfig) {
        sse?.stop()
        store.reset()
        inFlight.removeAll()
        snooze.cancelAll()
        beeper.stop()
        monitor.reset()
        streamGeneration = cfg.generation
        onChange?()
        let channel = cfg.channel
        guard let url = URL(string: cfg.serverBase + "/api/stream/" + (channel.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? channel)) else { return }
        let client = SSEClient(url: url)
        let gen = cfg.generation
        client.onOpen = { [weak self] in Task { @MainActor in if self?.streamGeneration == gen { self?.monitor.opened() } } }
        client.onClosed = { [weak self] in Task { @MainActor in if self?.streamGeneration == gen { self?.monitor.closed() } } }
        client.onActivity = { [weak self] in Task { @MainActor in if self?.streamGeneration == gen { self?.monitor.activity() } } }
        client.onEvent = { [weak self] ev in Task { @MainActor in self?.receive(ev, generation: gen) } }
        soundPresence?.cancel()
        let api = PageAPI(base: cfg.serverBase, channel: channel)
        soundPresence = Task {
            while !Task.isCancelled {
                await api.soundPresence()
                try? await Task.sleep(for: .seconds(5))
            }
        }
        sse = client
        client.start()
        Log.line("sse connect \(url.path) gen=\(gen)")
    }

    func receive(_ event: StreamEvent, generation: UInt64) {
        // An event from a stream opened under an earlier apply (late delivery).
        guard generation == streamGeneration, generation == config().generation else { return }
        monitor.event(event)
        if let fresh = store.apply(event) {
            remember(signalId: fresh.signalId, code: fresh.code)
            lastRingCode = fresh.code
            let cfg = config()
            Task { [weak self] in
                let api = PageAPI(base: cfg.serverBase, channel: cfg.channel)
                for attempt in 0..<2 {
                    guard let self, self.streamGeneration == generation, self.isRinging(fresh.signalId) else { return }
                    let grant = await api.requestRing(signalId: fresh.signalId)
                    guard grant.play else { return }
                    let current = self.streamGeneration == generation && self.isRinging(fresh.signalId)
                    let played = current && self.beeper.ring(code: fresh.code, owner: .signal(fresh.signalId), fallback: grant.reservation == nil)
                    guard let reservation = grant.reservation else { return }
                    await api.confirmRing(signalId: fresh.signalId, reservation: reservation, played: played)
                    if played || !current || attempt == 1 { return }
                    try? await Task.sleep(for: .seconds(1))
                }
            }
            onFreshPage?(fresh)
            Log.line("page id=\(fresh.signalId) code=\(fresh.code)")
        }
        settleNonRinging()
        if case .initial = event {
            resendUnsynced()
            onInitialChannel?(config().channel)
        }
        onChange?()
    }

    /// Automatic retry, only on `init` from a server with page routes.
    private func resendUnsynced() {
        guard store.serverAuthoritative else { return }
        let cfg = config()
        for (id, mark) in store.local where mark.result != .localOnly && mark.result != .retriesExhausted {
            let action: Action = mark.state == .resolved ? .log : .ack
            send(id, action, cfg: cfg, userPress: false)
        }
    }

    /// Server state wins: a page ACKed or resolved anywhere (web tab, console,
    /// evidence card) loses its local snooze and stops its sound here.
    private func settleNonRinging() {
        for id in snooze.signalIds where !isRinging(id) {
            snooze.cancel(signalId: id)
            Log.line("snooze cancelled id=\(id) state=\(store.page(id)?.state.rawValue ?? "unknown")")
        }
        if case .signal(let id)? = beeper.owner, !isRinging(id) {
            beeper.stop(owner: .signal(id))
        }
    }

    /// Effective state (including unsynced local marks): drives sound and SNOOZE.
    /// Unknown ids count as ringing only before the store is server-authoritative
    /// (spec 04 server, session-local list).
    private func isRinging(_ id: String) -> Bool {
        guard let p = store.page(id) else { return !store.serverAuthoritative }
        return p.state == .ringing
    }

    /// Server state only: decides whether an ACK/LOG POST is still needed.
    private func serverState(_ id: String) -> PageState? { store.authoritative[id]?.state }

    init() {
        monitor.onBeep = { [weak self] in
            self?.beeper.ring(code: "404", owner: .alarm, force: true)  // takes over the player and its ownership
            Log.line("alarm 404 state=\(String(describing: self?.monitor.standby.alarm))")
        }
        monitor.onChange = { [weak self] in self?.onChange?() }
        monitor.start()
        snooze.onFire = { [weak self] id in
            guard let self, let code = self.codeBySignal[id] ?? self.lastRingCode else { return }
            // Re-ring only if the server still says ringing (no ACK/LOG elsewhere meanwhile).
            guard self.isRinging(id) else {
                Log.line("snooze fire skipped id=\(id) state=\(self.store.page(id)?.state.rawValue ?? "unknown")")
                return
            }
            self.beeper.ring(code: code, owner: .signal(id), force: true)
        }
    }

    /// `cfg` is the snapshot the bridge accepted the message under.
    func handle(_ message: BridgeMessage, cfg: ReceiverConfig) {
        guard cfg == config() else { Log.line("bridge \(message.kind) dropped: stale gen=\(cfg.generation)"); return }
        Log.line("bridge \(message.kind) gen=\(cfg.generation)")  // ids/types only, never content
        switch message {
        case .ack(let id):
            stopAudio(id)
            if inFlight.contains(id) { report(id, .ack, .busy, state: nil, cfg: cfg); return }
            if let st = serverState(id), st != .ringing {
                Log.line("ack id=\(id) skipped state=\(st.rawValue)")
                report(id, .ack, .skipped, state: st, cfg: cfg)
                return
            }
            send(id, .ack, cfg: cfg, userPress: true)
        case .log(let id):
            stopAudio(id)
            if inFlight.contains(id) { report(id, .log, .busy, state: nil, cfg: cfg); return }
            if serverState(id) == .resolved {
                Log.line("log id=\(id) skipped state=resolved")
                report(id, .log, .skipped, state: .resolved, cfg: cfg)
                return
            }
            send(id, .log, cfg: cfg, userPress: true)
        case .snooze(let id):
            // Local only: no HTTP, the page stays pending. Never snooze a page the
            // server no longer calls ringing (it would re-ring an ACKed page).
            // A skipped SNOOZE touches no sound; an accepted one silences only this page.
            guard isRinging(id) else { Log.line("snooze id=\(id) skipped state=\(store.page(id)?.state.rawValue ?? "unknown")"); return }
            stopSound(of: id)
            snooze.start(signalId: id, channel: cfg.channel)
        case .openEvidence(let url):
            openEvidence(url, cfg: cfg)
        }
    }

    /// ACK/LOG for `id` (including busy, skipped or later-rejected presses and
    /// RETRY from another page on the fallback LCD): cancel only `id`'s snooze,
    /// and stop playback only if the player's current owner is `.signal(id)`
    /// (Beeper tracks the owner of the real player). Another page's ring, a
    /// snooze re-ring of another page, and REQ-120 alarms keep playing.
    private func stopAudio(_ id: String) {
        stopSound(of: id)
        snooze.cancel(signalId: id)
    }

    private func stopSound(of id: String) {
        beeper.stop(owner: .signal(id))
    }

    enum Action: String { case ack, log }

    /// Queue (local mark) + POST, one in flight per page.
    private func send(_ id: String, _ action: Action, cfg: ReceiverConfig, userPress: Bool) {
        guard cfg == config() else { Log.line("\(action.rawValue) id=\(id) not sent: stale gen=\(cfg.generation)"); return }
        guard !inFlight.contains(id) else { Log.line("\(action.rawValue) id=\(id) already in flight"); return }
        // A user press restarts the count; an automatic retry continues it.
        let attempts = userPress ? 1 : (store.local[id]?.attempts ?? 0) + 1
        guard attempts <= Self.maxAttempts else { return }
        markLocal(id, action, result: .sent, attempts: attempts)  // in flight
        inFlight.insert(id)
        // The fallback LCD shows SENT only from this report, for user presses and
        // automatic retries alike, so its in-flight state matches native's.
        report(id, action, .sent, state: nil, cfg: cfg)
        let hasPages = store.serverAuthoritative
        Task { await self.resolve(id, action: action, cfg: cfg, attempts: attempts, serverHasPages: hasPages) }
    }

    private func resolve(_ id: String, action: Action, cfg: ReceiverConfig, attempts: Int, serverHasPages: Bool) async {
        // Re-check the generation right before the network I/O (the Task may start late).
        guard cfg == config() else { Log.line("\(action.rawValue) id=\(id) not sent: stale gen=\(cfg.generation)"); return }
        let api = PageAPI(base: cfg.serverBase, channel: cfg.channel)
        let r = action == .ack ? await api.ack(signalId: id, serverHasPages: serverHasPages) : await api.log(signalId: id, serverHasPages: serverHasPages)
        // The config was re-applied while the POST was in flight: the store was reset
        // for the new snapshot, so this result belongs to nothing current.
        guard cfg == config() else { Log.line("\(action.rawValue) id=\(id) result dropped: stale gen=\(cfg.generation)"); return }
        inFlight.remove(id)
        let name = action.rawValue
        switch r.outcome {
        case .server:
            // A late response must not bring back a page removed meanwhile
            // (absent from a newer `init`, or `not_found` on another path).
            guard store.authoritative[id] != nil else {
                Log.line("\(name) id=\(id) server answered for a removed page; ignored")
                report(id, action, .notFound, state: nil, cfg: cfg)
                break
            }
            if let page = r.page { store.applyServer(page) }  // adopt the server's record (may already be resolved)
            store.dropLocal(id)  // the server answered for this page; its state is now authoritative
            Log.line("\(name) id=\(id) server state=\(r.page?.state.rawValue ?? "-")")
            report(id, action, .confirmed, state: r.page?.state, cfg: cfg)
        case .legacyLocalOnly:
            store.updateLocal(id, result: .localOnly, attempts: attempts)
            Log.line("\(name) id=\(id) local-only (no page routes)")
            report(id, action, .localOnly, state: nil, cfg: cfg)
        case .notFound:
            store.removeAuthoritatively(id)
            Log.line("\(name) id=\(id) not_found, dropped")
            report(id, action, .notFound, state: nil, cfg: cfg)
        case .transient(let status):
            let exhausted = attempts >= Self.maxAttempts
            store.updateLocal(id, result: exhausted ? .retriesExhausted : .pendingSync, attempts: attempts)
            Log.line("\(name) id=\(id) transient status=\(status) attempt=\(attempts)/\(Self.maxAttempts)")
            report(id, action, exhausted ? .retriesExhausted : .pendingSync, state: nil, cfg: cfg)
        case .rejected(let status):
            store.dropLocal(id)
            Log.line("\(name) id=\(id) rejected status=\(status)")
            report(id, action, .rejected, state: serverState(id), cfg: cfg)
        }
        settleNonRinging()
        onChange?()
    }

    private func markLocal(_ id: String, _ action: Action, result: SyncResult, attempts: Int) {
        if action == .ack {
            store.setLocal(id, state: .acked, result: result, attempts: attempts)
        } else {
            store.setLocal(id, state: .resolved, resolution: "logged", result: result, attempts: attempts)
        }
    }

    private func report(_ id: String, _ action: Action, _ result: ActionReport.Result, state: PageState?, cfg: ReceiverConfig) {
        onReport?(ActionReport(signalId: id, action: action.rawValue, result: result, state: state?.rawValue, generation: cfg.generation))
    }

    /// Local marks for the fallback LCD when its document becomes ready.
    func localMarksReport() -> [[String: Any]] {
        store.local.map { id, m in
            ["signalId": id, "action": m.state == .resolved ? "log" : "ack", "state": m.state.rawValue,
             "result": m.result.rawValue, "attempts": m.attempts, "maxAttempts": Self.maxAttempts]
        }
    }

    /// Default browser only, never a webview (REQ-113, REQ-123).
    func openEvidence(_ raw: String, cfg: ReceiverConfig? = nil) {
        guard let url = Evidence.allowedURL(raw, config: cfg ?? config()) else {
            Log.line("evidence url refused")
            return
        }
        let opened = NSWorkspace.shared.open(url)
        Log.line("evidence open path=\(url.path) ok=\(opened)")
    }

    func remember(signalId: String, code: String) { codeBySignal[signalId] = code }
}
