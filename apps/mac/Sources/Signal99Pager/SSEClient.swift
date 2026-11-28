import Foundation

/// Minimal EventSource over URLSession.bytes (REQ-119, REQ-122).
/// Reconnects 1 s, 2 s, 5 s, then 30 s. Callbacks arrive on arbitrary threads.
final class SSEClient: @unchecked Sendable {
    var onOpen: (@Sendable () -> Void)?
    var onClosed: (@Sendable () -> Void)?
    /// Any SSE frame, including heartbeat and unparsed ones, counts as activity.
    var onActivity: (@Sendable () -> Void)?
    var onEvent: (@Sendable (StreamEvent) -> Void)?

    private let url: URL
    private var task: Task<Void, Never>?
    static let backoffSteps: [Double] = [1, 2, 5, 30]
    /// A silent socket is torn down and re-dialled after this long.
    static let idleReconnect: TimeInterval = 60

    init(url: URL) { self.url = url }

    func start() {
        stop()
        task = Task { [weak self] in await self?.runLoop() }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    static func backoff(attempt: Int) -> Double {
        backoffSteps[min(max(attempt - 1, 0), backoffSteps.count - 1)]
    }

    private func runLoop() async {
        var attempt = 0
        while !Task.isCancelled {
            let activity = ActivityClock()
            let conn = Task { [url] () throws -> Void in
                var request = URLRequest(url: url)
                request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
                request.timeoutInterval = 60 * 60
                let (bytes, response) = try await URLSession.shared.bytes(for: request)
                if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                    throw URLError(.badServerResponse)
                }
                activity.touch()
                self.onOpen?()
                // Not bytes.lines: it drops the blank lines that delimit SSE events.
                var buffer = Data()
                var parser = SSEParser()
                for try await byte in bytes {
                    activity.touch()
                    buffer.append(byte)
                    guard byte == 0x0A else { continue }
                    var line = buffer.dropLast()
                    if line.last == 0x0D { line = line.dropLast() }
                    buffer.removeAll(keepingCapacity: true)
                    let text = String(data: line, encoding: .utf8) ?? ""
                    if text.hasPrefix(":") { self.onActivity?() }  // comment keep-alive
                    if let ev = parser.ingest(line: text) {
                        self.onActivity?()
                        if let parsed = StreamEvent.parse(event: ev.event, data: ev.data) { self.onEvent?(parsed) }
                    }
                }
                throw URLError(.networkConnectionLost)
            }
            let watchdog = Task { [idle = Self.idleReconnect] in
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 5_000_000_000)
                    if activity.idle > idle { conn.cancel(); return }
                }
            }
            do {
                try await withTaskCancellationHandler {
                    try await conn.value
                } onCancel: { conn.cancel() }
            } catch {
                // fall through to backoff
            }
            watchdog.cancel()
            if Task.isCancelled { return }
            onClosed?()
            attempt = activity.opened ? 1 : attempt + 1
            let delay = Self.backoff(attempt: attempt)
            Log.line("sse reconnect in \(delay)s")
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
        }
    }
}

private final class ActivityClock: @unchecked Sendable {
    private let lock = NSLock()
    private var last = Date()
    private var _opened = false
    func touch() { lock.lock(); last = Date(); _opened = true; lock.unlock() }
    var idle: TimeInterval { lock.lock(); defer { lock.unlock() }; return Date().timeIntervalSince(last) }
    var opened: Bool { lock.lock(); defer { lock.unlock() }; return _opened }
}

struct SSEParser {
    private var event = ""
    private var dataLines: [String] = []

    mutating func ingest(line: String) -> (event: String, data: String)? {
        if line.isEmpty {
            defer { event = ""; dataLines = [] }
            guard !dataLines.isEmpty else { return nil }
            return (event.isEmpty ? "message" : event, dataLines.joined(separator: "\n"))
        }
        if line.hasPrefix(":") { return nil }
        if line.hasPrefix("event:") {
            event = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("data:") {
            var v = String(line.dropFirst(5))
            if v.hasPrefix(" ") { v.removeFirst() }
            dataLines.append(v)
        }
        return nil
    }
}
