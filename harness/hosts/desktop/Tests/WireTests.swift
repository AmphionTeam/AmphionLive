import Foundation

/// Launched by test_wire.py. Use the real socket and action pipeline with an in-memory desk.
@main @MainActor
struct WireTests {
    /// Feed the real Start voice path a synthetic buffer. This never creates
    /// AVAudioEngine or requests access to a device.
    @MainActor final class Input: AudioInput {
        var starts = 0
        var recording = false
        var deny = false
        var emit: (@MainActor (Data, Float) -> Void)?
        func start(packet: @escaping @MainActor (Data, Float) -> Void,
                   failure: @escaping @MainActor () -> Void) async throws {
            starts += 1
            if deny { throw MicrophoneError.permission }
            recording = true
            emit = packet
            packet(Data(repeating: 1, count: 640), 0.48)
        }
        func stop() { recording = false }
    }

    static func testStartVoice() async throws {
        let input = Input()
        let session = Session(audioInput: input)
        var cues = [Bool]()
        session.chime = { cues.append($0) }
        session.language = "en"
        session.foreground = { AppFocus(profile: .chrome, pid: 123) }
        precondition(input.starts == 0 && !session.microphone)
        session.startVoice()
        precondition(session.microphone && session.phase == .connecting && input.starts == 0 && cues.isEmpty)
        let limit = ContinuousClock.now + .seconds(6)
        while session.caption != "I'm AmphionLive." {
            guard ContinuousClock.now < limit else { throw Notice("No voice reply.") }
            try await Task.sleep(for: .milliseconds(5))
        }
        precondition(input.starts == 1 && input.recording && session.level > 0.25 && session.expanded)
        precondition(session.robotLine == .speech("I'm AmphionLive."))
        precondition(cues == [true])
        session.stop()
        session.stop()
        precondition(cues == [true, false])
        input.emit?(Data(repeating: 1, count: 640), 1)
        precondition(!input.recording && !session.microphone && session.level == 0)
        input.deny = true
        session.startVoice()
        while !session.micDenied {
            guard ContinuousClock.now < limit else { throw Notice("Missing permission error. \(session.status) \(input.starts)") }
            try await Task.sleep(for: .milliseconds(5))
        }
        precondition(session.phase == .idle && !session.microphone && session.expanded && !input.recording)
        precondition(cues == [true, false])
        let loud = VoiceLevel.next(0.8, after: 0)
        let fading = VoiceLevel.next(0, after: loud)
        precondition(loud > 0.38 && loud <= 1 && fading > 0.3 && fading < loud)
        precondition((0..<110).reduce(fading) { level, _ in VoiceLevel.next(0, after: level) } == 0)
    }

    /// The mock server has no access to the window server. All focus transitions are synthetic.
    static func contexts() async throws {
        let session = Session()
        final class Foreground {
            var value = AppFocus(profile: .chrome, pid: 123)
        }
        let front = Foreground()
        session.foreground = { front.value }
        session.language = "en"
        session.start(using: MacProvider())
        defer { session.stop() }
        func wait(_ condition: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(5)
            while !condition() {
                if session.phase == .idle || ContinuousClock.now >= deadline {
                    throw Notice("App refresh failed (\(session.status))")
                }
                try await Task.sleep(for: .milliseconds(5))
            }
        }
        try await wait { session.caption == "Chrome" }
        precondition(!session.working && session.pending == nil && !session.actionBlocked)
        precondition(session.toolNames.contains("open_link") && !session.toolNames.contains("finder_view"))
        let old = session.activeProfile
        session.foregroundChanged()
        try await Task.sleep(for: .milliseconds(180))
        precondition(old == .chrome && session.caption == "Chrome")
        front.value = AppFocus(profile: .notes, pid: 766)
        session.foregroundChanged()
        front.value = AppFocus(profile: .finder, pid: 888)
        session.foregroundChanged()
        session.receive(["type": "tool_call", "context_id":0, "name":"open_link",
                         "arguments":["position":"first"], "call_id":"old"])
        precondition(!session.busy && session.pending == nil)
        try await wait { session.caption == "Finder" }
        precondition(session.activeProfile == .finder && session.toolNames.contains("finder_view"))
        precondition(!session.toolNames.contains("open_link") && session.toolNames.contains("close_window"))
        precondition(!session.toolNames.contains("close_tab") && !session.toolNames.contains("video_playback"))
        session.receive(["type": "reply.text", "context_id": 0, "delta": "late"])
        precondition(session.caption == "Finder")
        session.approvalMode = .manual
        session.type("review launch")
        try await wait { session.pending != nil }
        let stale = session.pending!.id
        session.handleIntervention(.scrollWheel)
        precondition(!session.busy && session.pending == nil && session.phase == .live)
        session.decide(true, id: stale)
        session.receive(["type":"reply.text","context_id":1,"delta":"stale"])
        precondition(session.caption.isEmpty)
        try await wait { session.caption == "Finder" && session.activeProfile == .finder }
        session.type("review launch")
        try await wait { session.pending != nil }
        let ticket = session.activeTask!
        session.stopWork(ticket)
        session.stopWork(ticket)
        precondition(!session.busy && session.pending == nil && session.taskStopped && session.phase == .live)
        session.receive(["type":"reply.text","context_id":2,"delta":"Done"])
        precondition(session.caption.isEmpty)
        try await wait { session.caption == "Finder" && session.activeProfile == .finder }
        session.type("still connected")
        try await wait { session.caption == "ack" }
        session.type("blocked")
        try await wait { session.actionBlocked && session.activeProfile == .finder }
        precondition(session.caption.isEmpty && session.robotLine == .quiet && session.lastIssue?.recovery == .screenSharing)
        let warning = session.lastIssue!
        session.setScreenSharing(true, for: warning)
        precondition(session.vision && !session.actionBlocked && !session.busy && session.pending == nil)
        session.type("still connected")
        try await wait { session.caption == "ack" && !session.actionBlocked }
        precondition(session.phase == .live && session.vision && session.activeProfile == .finder)
        front.value = AppFocus(profile: .preview, pid: 999)
        session.foregroundChanged()
        try await wait { session.caption == "Preview" }
        precondition(session.toolNames.contains("change_page") && !session.toolNames.contains("finder_view"))
        front.value = AppFocus(profile: .chrome, pid: 123)
        session.foregroundChanged()
        try await wait { session.caption == "Chrome" }
        precondition(session.activeProfile == .chrome && session.toolNames.contains("browser_tab"))
        session.type("begin")
        try await wait { session.preparing != nil }
        guard let early = session.activeTask else { throw Notice("Stop missing during generation") }
        precondition(session.robotLine == .working && !session.busy && session.pending == nil)
        session.stopWork(early)
        session.receive(["type":"tool_call", "context_id":6, "call_id":"late",
                         "name":"open_app", "arguments":["app":"Chrome"]])
        precondition(!session.working && session.pending == nil && session.taskStopped)
        try await wait { session.caption == "Chrome" }
        session.receive(["type":"tool_call.started", "context_id":7])
        precondition(session.activeTask == nil)
        session.type("begin")
        try await wait { session.preparing != nil }
        session.stopWork(early)
        precondition(session.activeTask != nil && session.activeTask != early)
        session.receive(["type":"tool_call.rejected", "context_id":7])
        precondition(!session.working && session.actionBlocked)
        session.receive(["type":"tool_call", "context_id":7, "call_id":"discard",
                         "name":"open_app", "arguments":["app":"Notes"]])
        try await wait { session.caption == "Chrome" }
        precondition(!session.busy && session.pending == nil)
        session.type("begin")
        try await wait { session.preparing != nil }
        session.receive(["type":"yield", "context_id":8])
        precondition(!session.working && session.robotLine == .quiet)
        session.handleIntervention(.keyDown, escape: true)
        session.handleIntervention(.keyDown, escape: true)
        precondition(session.phase == .idle)
        precondition(session.activeProfile == nil && session.pending == nil)
    }

    static func sites() async throws {
        let desk = SiteFixture(), s = Session(provider: desk)
        s.language = "en"
        s.browserContext = { desk.window }
        s.start(using: desk)
        defer { s.stop() }
        try await SiteFixture.wait { s.caption == "ready" }
        precondition(s.type("open first"))
        try await SiteFixture.wait { s.pending != nil }
        let review = s.pending!.id
        precondition(s.type("and open another"))
        try await SiteFixture.wait { s.queuedSites == 1 }
        precondition(s.pending?.id == review && desk.done.isEmpty)
        s.decide(true, id: review)
        try await SiteFixture.wait { s.pending != nil }
        precondition(s.pending?.id != review && desk.done == ["github.com"])
        s.decide(true, id: s.pending!.id)
        try await SiteFixture.wait { s.caption == "both complete" }
        precondition(desk.done == ["github.com","youtube.com"] && !s.working)
        precondition(s.type("open first"))
        try await SiteFixture.wait { s.pending != nil }
        precondition(s.type("and open another"))
        try await SiteFixture.wait { s.queuedSites == 1 }
        s.stopWork(s.activeTask!)
        try await SiteFixture.wait { s.caption == "both stopped" }
        precondition(desk.done.count == 2 && s.queuedSites == 0 && s.pending == nil)
    }

    static func main() async throws {
        guard ProcessInfo.processInfo.environment["WIRE_TEST"] == "1" else {
            throw Notice("Launch via Tests/test_wire.py")
        }
        if ProcessInfo.processInfo.environment["SITE_TEST"] == "1" { try await sites(); return }
        if ProcessInfo.processInfo.environment["MIC_TEST"] == "1" { try await testStartVoice(); return }
        let session = Session()
        if ProcessInfo.processInfo.environment["PROFILE_TEST"] == "1" { try await contexts(); return }
        let desk = PracticeProvider()
        session.language = "zh"
        session.approvalMode = .automatic
        session.vision = false
        session.start(using: desk)
        defer { session.stop() }

        func wait(_ checkpoint: String, until predicate: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(5)
            while !predicate() {
                if session.phase == .idle || ContinuousClock.now >= deadline {
                    throw Notice("Wire test \(checkpoint) failed (\(session.status))")
                }
                try await Task.sleep(for: .milliseconds(5))
            }
        }
        try await wait("handshake and silent PCM") { session.phase == .live && session.caption == "ready" }
        precondition(session.step == 123 && session.level == 0 && !session.microphone)
        session.type("   ")
        session.type("  向下滚动  ")
        try await wait("tool receipt and split reply") { session.caption == "已向下滚动" }
        precondition(desk.page == 2 && !session.busy)

        session.type("reject")
        try await wait("invalid enum") { session.status.contains("未执行") }
        precondition(desk.page == 2 && session.pending == nil)
        session.approvalMode = .manual
        session.type("review")
        try await wait("approval") { session.pending != nil }
        precondition(session.busy && desk.tab == 1)
        let old = session.pending!.id
        session.type("interrupt")
        try await wait("yield and stopped receipt") { session.caption == "cancelled" }
        precondition(session.pending == nil && !session.busy)
        session.decide(true, id: old) // A late approval cannot resurrect the cancelled operation.
        session.approvalMode = .automatic
        session.type("continue")
        try await wait("next action") { session.caption == "resumed" }
        precondition(desk.destination == "Notes" && desk.tab == 1 && desk.page == 1)
        session.type("delegate")
        try await wait("delegate refused outside visual mode") { session.caption == "unavailable" }
        precondition(!session.busy && session.pending == nil && desk.destination == "Notes")
        session.stop()
        precondition(session.phase == .idle && session.step == nil && session.caption.isEmpty)
    }
}
