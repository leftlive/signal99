import AppKit
import ImageIO
import Testing
import WebKit
@testable import Signal99Pager

@Test @MainActor func danFitsVisibleFrameIncludingLeftHandDisplay() {
    let bounds = NSRect(x: -1280, y: 44, width: 1280, height: 700)
    let outside = NSRect(x: -90, y: 0, width: 160, height: 160)
    #expect(DanWindow.clamp(outside, to: bounds) == NSPoint(x: -160, y: 44))
    let inside = NSRect(x: -1200, y: 60, width: 160, height: 160)
    #expect(DanWindow.clamp(inside, to: bounds) == inside.origin)
}

private let smokeOutput = ProcessInfo.processInfo.environment["SIGNAL99_DAN_SMOKE_OUTPUT"]
private let smokePort = ProcessInfo.processInfo.environment["SIGNAL99_DAN_SMOKE_PORT"]

/// Uses the signed candidate's exact resources, a fresh loopback server and an
/// offscreen instance of the real Receiver. No application windows are ordered.
@Test(.enabled(if: smokeOutput != nil && smokePort != nil))
@MainActor func danAndNativeReceiverOnRealServer() async throws {
    let output = URL(fileURLWithPath: try #require(smokeOutput))
    let port = try #require(smokePort)
    let node = try #require(ProcessInfo.processInfo.environment["SIGNAL99_SMOKE_NODE"])
    let repo = try #require(ProcessInfo.processInfo.environment["SIGNAL99_SMOKE_REPO"])
    let directory = output.appendingPathComponent("Signal99Pager-Dan.app/Contents/Resources/Dan")
    let script = try String(contentsOf: directory.appendingPathComponent("player.js"), encoding: .utf8)
    let sprites = DanSprites(directory: directory)
    await sprites.prepare()
    func writeSprite(_ frame: DanFrameImage, _ action: String) {
        let file = output.appendingPathComponent("sprite-\(action).png")
        if let png = CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil) {
            CGImageDestinationAddImage(png, frame.image, nil)
            #expect(CGImageDestinationFinalize(png))
        }
    }
    let recline = try (0..<5).map { try #require(sprites.frame(file: "recline-strip.png", index: $0)) }
    let propArea = (77..<104).flatMap { row -> Range<Int> in
        let left = (row * 160 + 136) * 4
        return left..<(left + 80)
    }
    let propPixels = propArea.map { recline[0].rgba[$0] }
    #expect(propPixels.contains { $0 != 0 })
    #expect(recline.dropFirst().allSatisfy { frame in propArea.map { frame.rgba[$0] } == propPixels })
    writeSprite(recline[1], "recline")
    writeSprite(try #require(sprites.frame(file: "stale-strip.png", index: 2)), "sleep")
    var captures: [(action: String, phase: String, id: String, frame: Int)] = []
    var reduced = true
    var queue: DanPlayer!
    queue = DanPlayer(script: script, draw: { file, frame, action, phase, id in
        captures.append((action, phase, id, frame))
        let rendered = sprites.frame(file: file, index: frame)
        #expect(rendered?.rgba[3] == 0)
        #expect(rendered?.rgba.enumerated().contains { $0.offset % 4 == 3 && $0.element == 255 } == true)
        if let rendered, action == "idle" || action == "lost" ||
            (frame == 2 && ["blocked404", "page200", "emergency911"].contains(action)) {
            writeSprite(rendered, action)
        }
    }, reducedMotion: { reduced })
    queue.start()
    queue.setFault(.linkLost)
    defer {
        queue.stop()
        queue = nil
    }

    let config = ReceiverConfig(serverBase: "http://127.0.0.1:\(port)", channel: "dan-native-test", generation: 1)
    let controller = PagerController()
    controller.config = { config }
    controller.onFreshPage = { page in queue.signal(page.signalId, code: page.code) }
    controller.onChange = { [weak controller] in
        guard let controller else { return }
        queue.setFault(controller.monitor.standby.alarm)
        for page in controller.store.pages.values where page.state != .ringing { queue.dismiss(page.signalId) }
    }

    let scratch = FileManager.default.temporaryDirectory
        .appendingPathComponent("signal99-dan-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    func server() throws -> Process {
        let app = Process()
        app.executableURL = URL(fileURLWithPath: node)
        app.arguments = [repo + "/apps/server/dist/index.js"]
        app.environment = ["HOST": "127.0.0.1", "PORT": port, "SIGNAL99_OPERATOR_TOKEN": "",
                           "SIGNAL99_STATE_FILE": scratch.appendingPathComponent("pages.json").path]
        app.currentDirectoryURL = scratch
        try app.run()
        return app
    }

    var process = try server()
    defer {
        if process.isRunning { process.terminate() }
        controller.onChange = nil
        controller.onFreshPage = nil
    }
    let bridge = JSBridge()
    let loader = ReceiverLoader()
    bridge.config = { config }
    bridge.onMessage = { message, config, frame in
        guard loader.isCurrentDocument(url: frame.url, generation: config.generation) else { return }
        controller.handle(message, cfg: config)
    }
    let webConfig = WKWebViewConfiguration()
    webConfig.websiteDataStore = .nonPersistent()
    webConfig.userContentController.add(bridge, name: JSBridge.handlerName)
    webConfig.userContentController.addUserScript(JSBridge.nativeReadyScript(config))
    let receiver = PagerPanelController(configuration: webConfig)
    receiver.navGuard.config = { config }
    receiver.navGuard.loader = loader

    let http = URLSession(configuration: .ephemeral)
    func request(_ path: String) -> URL { URL(string: config.serverBase + path)! }
    try await danEventually {
        let result = try? await http.data(from: request("/pager?ch=\(config.channel)"))
        return (result?.1 as? HTTPURLResponse)?.statusCode == 200
    }
    // The integrated CLI's default inbound shift holds routine 200s.
    // Select the Release preset on this isolated receiver channel.
    var shift = URLRequest(url: request("/api/rules/\(config.channel)"))
    shift.httpMethod = "POST"
    shift.setValue("application/json", forHTTPHeaderField: "Content-Type")
    shift.httpBody = try JSONSerialization.data(withJSONObject: [
        "active": true,
        "directive": "Page deployment milestones (200), migration gates (404), and production regressions (911). Hold non-release reviews and drop general chat.",
    ])
    let (_, shiftResponse) = try await http.data(for: shift)
    #expect((shiftResponse as? HTTPURLResponse)?.statusCode == 200)
    loader.load(into: receiver.webView, config: config)
    controller.connect(config)
    try await danEventually { loader.usingLive && controller.monitor.standby.alarm == .ok }
    #expect(captures.last?.phase == "idle")

    func send(_ content: String, key: String, code: String) async throws -> String {
        var post = URLRequest(url: request("/api/signal/\(config.channel)"))
        post.httpMethod = "POST"
        post.setValue("application/json", forHTTPHeaderField: "Content-Type")
        post.httpBody = try JSONSerialization.data(withJSONObject: ["source": "dan-smoke", "content": content, "dedup_key": key])
        let (data, response) = try await http.data(for: post)
        #expect((response as? HTTPURLResponse)?.statusCode == 202)
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let triage = try #require(json["triage"] as? [String: Any])
        #expect(triage["decision"] as? String == "PASS")
        #expect(triage["urgency_code"] as? String == code)
        return try #require(json["id"] as? String)
    }

    let blocked = try await send("Task blocked waiting approval", key: "blocked", code: "404")
    try await danEventually { captures.contains { $0.id == blocked && $0.action == "blocked404" } }
    #expect(captures.filter { $0.id == blocked }.map(\.phase) == ["answering", "waiting", "result"])
    #expect(captures.last(where: { $0.id == blocked })?.frame == 2)
    #expect(controller.store.page(blocked)?.code == "404")
    let duplicate = try await send("Task blocked waiting approval", key: "blocked", code: "404")
    #expect(duplicate == blocked)
    try await danEventually {
        (try? await receiver.webView.evaluateJavaScript("document.querySelector('.rx-lcd-text')?.textContent") as? String)
            == "404 TASK BLOCKED WAITING APPROVAL"
    }
    _ = try await receiver.webView.evaluateJavaScript("document.querySelector('[data-testid=ack]').click()")
    try await danEventually { controller.store.page(blocked)?.state == .acked && controller.store.page(blocked)?.synced == true }
    let (ackData, _) = try await http.data(from: request("/api/pages/\(config.channel)?id=\(blocked)"))
    let ack = try #require(JSONSerialization.jsonObject(with: ackData) as? [String: Any])
    #expect((ack["page"] as? [String: Any])?["state"] as? String == "acked")
    #expect(captures.filter { $0.id == blocked && $0.phase == "result" }.count == 1)

    reduced = false
    queue.updateMotion()
    let rapid = try await send("Task blocked waiting approval", key: "rapid", code: "404")
    var fastAck = URLRequest(url: request("/api/pages/\(config.channel)/\(rapid)/ack"))
    fastAck.httpMethod = "POST"
    let (_, fastResponse) = try await http.data(for: fastAck)
    #expect((fastResponse as? HTTPURLResponse)?.statusCode == 200)
    try await danEventually { controller.store.page(rapid)?.state == .acked }

    let completed = try await send("Deployment complete", key: "done", code: "200")
    let urgent = try await send("Production down", key: "urgent", code: "911")
    try await danEventually { captures.contains { $0.id == completed && $0.phase == "result" && $0.frame == 2 } }
    let urgentIndex = try #require(captures.firstIndex { $0.id == urgent && $0.action == "emergency911" })
    let completedIndex = try #require(captures.firstIndex { $0.id == completed && $0.action == "page200" })
    #expect(urgentIndex < completedIndex)
    #expect(captures[urgentIndex].frame == 1)
    #expect(captures[completedIndex].frame == 1)
    #expect(!captures.contains { $0.id == rapid && $0.phase == "result" })

    process.terminate()
    try await danEventually { !process.isRunning && captures.last?.action == "lost" }
    process = try server()
    try await danEventually { captures.last?.phase == "idle" && controller.monitor.standby.alarm == .ok }
    #expect(Set(captures.filter { $0.phase == "result" }.map(\.id)) == Set([blocked, completed, urgent]))

    print("Native SSE / WK receiver ACK IDs: 404=\(blocked) 200=\(completed) 911=\(urgent)")
}

@MainActor private func danEventually(_ predicate: () async -> Bool) async throws {
    for _ in 0..<240 {
        if await predicate() { return }
        try await Task.sleep(for: .milliseconds(50))
    }
    try #require(await predicate(), "Expected native state did not arrive before timeout")
}
