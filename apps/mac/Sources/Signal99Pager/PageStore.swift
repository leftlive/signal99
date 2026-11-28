import Foundation

/// Pending/resolved pages the shell knows about.
///
/// Two layers (item #23 review):
/// - `authoritative`: what the server said (`init.pages`, `page` events, and the
///   page returned by our own ACK/LOG POST). Once any of those is seen the
///   store is `serverAuthoritative`. Before that (spec 04 server) the list is
///   built from `signal` events and is session-local.
/// - `local`: transitions we made but the server has not confirmed (server
///   unreachable, or a spec 04 server without page routes). Shown with
///   `synced == false` and dropped as soon as the server reports the same or a
///   later state.
///
/// The lifecycle is one-way (ringing -> acked -> resolved). Neither a late
/// server event nor a local mark can move a page backwards; resolved is terminal.
/// What we last learned about a local mark (reported to the fallback LCD).
enum SyncResult: String, Equatable, Sendable {
    case sent            // POST in flight
    case localOnly = "local-only"      // spec 04 server: no page routes, never synced
    case pendingSync = "pending-sync"  // transient failure, queued for retry
    case retriesExhausted = "retries-exhausted"  // queued, but no more automatic retries
}

struct LocalMark: Equatable, Sendable {
    var state: PageState
    var resolution: String?
    var result: SyncResult
    /// POST attempts for this mark (user press and automatic retries).
    var attempts: Int
}

@MainActor
final class PageStore {
    private(set) var authoritative: [String: PageRecord] = [:]
    private(set) var local: [String: LocalMark] = [:]
    private(set) var serverAuthoritative = false

    /// Effective view: authoritative, advanced by an unconfirmed local mark.
    var pages: [String: PageRecord] {
        var out = authoritative
        for id in local.keys { out[id] = effective(id) }
        return out
    }

    var pending: [PageRecord] {
        pages.values.filter(\.isPending).sorted { $0.receivedAt > $1.receivedAt }
    }

    func page(_ id: String) -> PageRecord? { effective(id) }

    func isUnsynced(_ id: String) -> Bool { local[id] != nil }

    func reset() { authoritative = [:]; local = [:]; serverAuthoritative = false }

    /// Returns the record when a PASS signal is new to this store (the caller rings).
    func apply(_ event: StreamEvent) -> PageRecord? {
        switch event {
        case .initial(let list, _):
            if let list {
                // Server snapshot replaces the list, but a page already seen to
                // advance (ACK/LOG from another host) is never moved back.
                serverAuthoritative = true
                let prev = authoritative
                authoritative = Dictionary(list.map { ($0.signalId, Self.merge(prev[$0.signalId], $0)) }, uniquingKeysWith: { a, b in Self.merge(a, b) })
                for id in Array(local.keys) {
                    // The server's snapshot has no such page any more: the queued mark is moot.
                    if authoritative[id] == nil { local[id] = nil } else { reconcile(id) }
                }
            }
            return nil
        case .signal(let rec, _):
            // Spec 04 compatible: a PASS signal creates a session-local ringing record.
            guard let rec, authoritative[rec.signalId] == nil else { return nil }
            authoritative[rec.signalId] = rec
            return rec
        case .page(let rec):
            applyServer(rec)
            return nil
        case .heartbeat, .other:
            return nil
        }
    }

    /// A server-confirmed record: a `page` event or the page in our POST response.
    func applyServer(_ rec: PageRecord) {
        serverAuthoritative = true
        var r = rec
        r.synced = true
        authoritative[rec.signalId] = Self.merge(authoritative[rec.signalId], r)
        reconcile(rec.signalId)
    }

    /// A late or reordered update never moves a page backwards; resolved is terminal.
    nonisolated static func merge(_ prev: PageRecord?, _ next: PageRecord) -> PageRecord {
        guard let prev else { return next }
        return next.state.rank < prev.state.rank ? prev : next
    }

    /// Local transition after our own POST could not be confirmed. Only advances
    /// past the server state; a later mark replaces an earlier one (ACK then LOG).
    func setLocal(_ id: String, state: PageState, resolution: String? = nil, result: SyncResult = .pendingSync, attempts: Int = 1) {
        guard let server = authoritative[id], state.rank > server.state.rank else { return }
        if let cur = local[id], cur.state.rank > state.rank { return }
        local[id] = LocalMark(state: state, resolution: resolution, result: result, attempts: attempts)
    }

    func updateLocal(_ id: String, result: SyncResult, attempts: Int) {
        guard var m = local[id] else { return }
        m.result = result
        m.attempts = attempts
        local[id] = m
    }

    func dropLocal(_ id: String) { local[id] = nil }

    /// Authoritative `not_found`: the server has no such page in this channel.
    func removeAuthoritatively(_ id: String) {
        authoritative[id] = nil
        local[id] = nil
    }

    private func effective(_ id: String) -> PageRecord? {
        guard var p = authoritative[id] else { return nil }
        if let l = local[id], l.state.rank > p.state.rank {
            p.state = l.state
            if let r = l.resolution { p.resolution = r }
            p.synced = false
        }
        return p
    }

    /// Drop a local mark once the server reports the same or a later state.
    private func reconcile(_ id: String) {
        guard let l = local[id], let p = authoritative[id], p.state.rank >= l.state.rank else { return }
        local[id] = nil
    }
}
