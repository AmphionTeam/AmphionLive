import Foundation

@main @MainActor
struct SessionTests {
    static func checkModes() async throws {
        let startup = Session()
        precondition(startup.modelName == "AmphionLive-VoiceControl-9B")
        precondition(startup.modelName == "AmphionLive-" + Connection.shortModel)
        precondition(startup.approvalMode == .manual && startup.expanded && !startup.microphone && !startup.vision)
        startup.approvalMode = .full
        startup.vision = true
        startup.useFreefall = true
        precondition(startup.modelName == "AmphionLive-VoiceControl-9B")
        precondition(startup.modelName == "AmphionLive-" + Connection.shortModel)
        precondition(startup.approvalMode == .manual && !startup.vision)
        startup.useFreefall = false
        precondition(startup.modelName == "AmphionLive-VoiceControl-9B")
        precondition(startup.modelName == "AmphionLive-" + Connection.shortModel)
        precondition(startup.approvalMode == .manual)
        let click = try DesktopAction.parse(name: "desktop", arguments: ["action": "click", "x": 300, "y": 240])
        let twice = try DesktopAction.parse(name: "desktop", arguments: ["action": "double_click", "x": 300, "y": 240])
        let type = try DesktopAction.parse(name: "desktop", arguments: ["action": "type", "text": "test"])
        for mode in ApprovalMode.allCases {
            var prompts: [String] = []
            let policy = Policy(mode: mode, visual: true, review: { prompts.append($0) }, progress: { _ in }, english: true)
            for scope in [VisualPlanner.Scope.general, .link, .readOnly] {
                let consent = try await VisualConsent(goal: "Test", destination: "loopback", scope: scope, policy: policy)
                let allowed = mode == .full && scope != .readOnly
                precondition(prompts.last?.contains("allow clicks") == allowed)
                precondition(consent.needsReview(click) == !allowed && consent.needsReview(twice) == !allowed)
                precondition(consent.needsReview(type))
            }
            precondition(prompts.count == 3 && prompts.allSatisfy { $0.contains("loopback") && $0.contains("Test") })
            let denied = Policy(mode: mode, visual: true, review: { _ in throw CancellationError() }, progress: { _ in })
            do {
                _ = try await VisualConsent(goal: "Test", destination: "loopback", scope: .general, policy: denied)
                preconditionFailure("A declined task cannot give click permission")
            } catch is CancellationError {}
            let disabled = Policy(mode: mode, visual: false, review: { _ in preconditionFailure() }, progress: { _ in })
            do {
                _ = try await VisualConsent(goal: "Test", destination: "loopback", scope: .link, policy: disabled)
                preconditionFailure("Disabled vision must stop before consent")
            } catch is Notice {}
        }
        print("PASS Manual startup, three approval modes, Freefall isolation, per-task visual consent and click scope")
        let issue = Session()
        issue.language = "en"
        issue.phase = .live
        issue.step = 10000
        issue.approvalMode = .full
        issue.explain(Notice("test"), tool: "delegate")
        let denied = issue.lastIssue!
        precondition(denied.recovery == .screenSharing && !issue.vision)
        issue.explain(ControlRequired(bundle: "com.google.Chrome"), tool: "open_link")
        issue.setScreenSharing(true, for: denied)
        precondition(!issue.vision && issue.lastIssue?.bundle == "com.google.Chrome")
        issue.explain(BrowserLinks.LookupFailure.link, tool: "open_named_link")
        precondition(issue.lastIssue?.recovery == nil)
        issue.explain(BrowserLinks.LookupFailure.link, tool: "open_link")
        let current = issue.lastIssue!
        issue.setScreenSharing(true, for: current)
        precondition(issue.vision && !issue.actionBlocked && issue.phase == .live && issue.pending == nil && !issue.busy)
        issue.setScreenSharing(false, for: current)
        precondition(!issue.vision && issue.actionBlocked)
        issue.setScreenSharing(true, for: current)
        // A new task still needs a separate per-task confirmation, even in Full access.
        issue.receive(["type":"tool_call", "name":"delegate", "call_id":"review-only",
                       "arguments":["kind":"task", "text":"Check the screen"]])
        while issue.busy && issue.pending == nil { await Task.yield() }
        guard let prompt = issue.pending else { throw Notice("Missing screen-sharing review") }
        precondition(prompt.text.contains("Share the main display") && prompt.text.contains("127.0.0.1:1"))
        issue.decide(false, id: prompt.id)
        precondition(issue.pending == nil && !issue.working && issue.phase == .live)
        issue.explain(VisualPlanner.ScreenRecordingDenied(), tool: "delegate")
        precondition(issue.lastIssue?.recovery == .screenRecording)
        issue.stop()
        issue.vision = false
        issue.setScreenSharing(true, for: current)
        precondition(!issue.vision && issue.phase == .idle)
        print("PASS warning control, live preference, stale warning, separate share review, recording settings")
    }

    static func main() async throws {
        var input = RecentInput()
        let now = ContinuousClock.now
        for _ in 0..<80 { input.observe(0, now: now) }
        precondition(!input.containsInput(now: now))
        input.observe(0.8, now: now)
        for _ in 0..<12 { input.observe(0, now: now) }
        precondition(!input.containsInput(now: now))
        for _ in 0..<5 { input.observe(0.11, now: now) }
        precondition(input.containsInput(now: now + .seconds(1)))
        precondition(!input.containsInput(now: now + .seconds(5)))
        input.typed(now: now + .seconds(6))
        precondition(input.containsInput(now: now + .seconds(7)))
        try await checkModes()
        try await SiteFixture.exercise()
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let endpoint = "ws://127.0.0.1:8888/v1/voice-control"
        let key = String(repeating: "k", count: 32)
        let store = DesktopSettings(directory: tempDir, launcher: nil)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: false)
        func registration(_ model: String, _ address: String, _ token: String) throws {
            let saved = DesktopRegistration(model: model, endpoint: address, apiKey: token)
            try JSONEncoder().encode(saved).write(to: store.file)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: store.file.path)
        }
        try registration(Connection.model, endpoint, key)
        let portal = Session()
        portal.settings = store
        portal.loadRegistration()
        precondition(portal.token == key && portal.port == "8888" && portal.hosted == false)
        for (model, address, secret) in [(Connection.hostedModel, endpoint, ""),
                                         (Connection.model, endpoint + "/", key),
                                         (Connection.model, "ws://example.org:8888/v1/voice-control", key)] {
            try registration(model, address, secret)
            do { _ = try store.saved(); preconditionFailure("Registration mismatch") }
            catch DesktopSettings.Invalid.settings {}
        }
        try registration(Connection.hostedModel, endpoint, key)
        portal.loadRegistration()
        precondition(portal.hosted && !portal.microphone)
        try FileManager.default.removeItem(at: store.file)
        portal.loadRegistration()
        precondition(!portal.hosted && portal.token.isEmpty)
        portal.startVoice()
        precondition(portal.phase == .idle && !portal.microphone)
        print("PASS Desktop Web controls · private key, endpoint binding, model selection, reset, invalid voice start")
        // A model utterance belongs to the robot. Never display a tool stream, backend
        // result, status, stale reply or a split fragment of a raw tool call as dialogue.
        try await CloseFixture.exercise()
        let robot = Session()
        robot.phase = .live
        robot.language = "en"
        precondition(robot.activityTitle("open_app", ["app":"Chrome"]) == "Opening Chrome…")
        precondition(robot.activityTitle("open_website", ["site":"GitHub"]) == "Opening GitHub…")
        precondition(!robot.activityTitle("open_website", ["site":"private data"]).contains("private data"))
        robot.explain(BrowserLinks.LookupFailure.link, tool: "open_link")
        precondition(robot.lastIssue?.title == "Couldn’t verify link" && robot.lastIssue?.detail.contains("visual") == false)
        robot.explain(BrowserLinks.LookupFailure.changed, tool: "open_link")
        precondition(robot.lastIssue?.detail.contains("during approval") == true && robot.lastIssue?.recovery == nil)
        robot.explain(BrowserLinks.LookupFailure.obscured, tool: "open_link")
        precondition(robot.lastIssue?.detail.contains("Move the orb") == true)
        robot.explain(Notice("请先退出编辑框"), tool: "scroll")
        precondition(robot.lastIssue?.title == "Couldn’t scroll" && robot.lastIssue?.detail.contains("text field") == true)
        robot.explain(Notice("窗口已改变"), tool: "close_tab")
        precondition(robot.lastIssue?.title == "Couldn’t confirm tab close" && robot.lastIssue?.detail.contains("changed") == true)
        robot.dismissIssue()
        precondition(!robot.activityTitle("open_app", ["app":"raw payload"]).contains("raw payload"))
        robot.status = "search_web · receipt"
        robot.presentVisualAnswer("Birch is cheaper by $40.<tool_call>hidden</tool_call>")
        precondition(robot.robotLine == .quiet && robot.visualAnswer == "Birch is cheaper by $40.")
        for _ in 0..<60 { robot.observeLevel(0.001) }
        robot.receive(["type":"reply.text", "delta":"The difference is "])
        for _ in 0..<8 { robot.observeLevel(0.2) }
        robot.receive(["type":"reply.text", "delta":"thirty dollars."])
        precondition(robot.caption.isEmpty && robot.visualAnswer == "Birch is cheaper by $40.")
        robot.receive(["type":"reply.done"])
        robot.receive(["type":"reply.text", "delta":"Next question."])
        precondition(robot.robotLine == .speech("Next question.") && robot.visualAnswer == nil)
        robot.presentVisualAnswer("Local result")
        robot.receive(["type":"reply.text", "delta":"Unverified statement"])
        robot.receive(["type":"reply.done"])
        precondition(robot.caption.isEmpty && robot.robotLine == .quiet)
        precondition(robot.type("Who are you?") && robot.visualAnswer == nil)
        robot.receive(["type":"reply.text", "delta":"Here"])
        precondition(robot.robotLine == .speech("Here"))
        robot.receive(["type":"reply.text", "delta":" you go. "])
        for character in "<tool_call><function=open_link><parameter=position>UNSAFE</parameter></function></tool_call>" {
            robot.receive(["type":"reply.text", "delta":String(character)])
            precondition(robot.robotLine == .speech("Here you go."))
        }
        robot.receive(["type":"reply.text", "delta":"The first result is open."])
        precondition(robot.robotLine == .speech("Here you go. The first result is open."))
        robot.receive(["type":"reply.done"])
        robot.receive(["type":"reply.text", "delta":"{\"name\":\"open_app\",\"arguments\":{\"app\":\"Chrome\"}}"])
        precondition(robot.robotLine == .quiet)
        robot.receive(["type":"reply.done"])
        robot.busy = true
        robot.receive(["type":"reply.text", "delta":"That’s done."])
        precondition(robot.robotLine == .working)
        robot.busy = false
        precondition(robot.robotLine == .speech("That’s done."))
        robot.receive(["type":"yield"])
        precondition(robot.robotLine == .quiet)
        robot.receive(["type":"tool_call.rejected"])
        robot.receive(["type":"reply.text","delta":"Opening a window."])
        precondition(robot.robotLine == .quiet)
        robot.receive(["type":"reply.done"])
        robot.receive(["type":"reply.text", "delta":"How can I help?"])
        precondition(robot.robotLine == .speech("How can I help?"))
        robot.explain(ControlRequired(bundle: "com.google.Chrome"), tool: "open_link")
        precondition(robot.lastIssue?.title == "Allow Chrome control")
        precondition(robot.lastIssue?.detail.contains("Auto approval") == true)
        precondition(robot.lastIssue?.bundle == "com.google.Chrome")
        robot.dismissIssue()
        robot.explain(ControlRequired(bundle: "com.google.Chrome"), tool: "switch_to_tab")
        precondition(robot.showingIssue && robot.lastIssue?.bundle == "com.google.Chrome")
        robot.receive(["type":"reply.done"])
        robot.receive(["type":"reply.text", "delta":"I'm your assistant."])
        precondition(robot.robotLine == .speech("I'm your assistant.") && !robot.showingIssue)
        precondition(robot.lastIssue?.title == "Allow Chrome control")
        robot.dismissIssue()
        precondition(robot.lastIssue == nil && robot.robotLine == .speech("I'm your assistant."))
        robot.stop()
        precondition(robot.robotLine == .quiet)
        for value in ["<tool_response>BLOCKED</tool_response>", "<think>BLOCKED</think>", "<function=foo>BLOCKED",
                      "[{\"name\":\"BLOCKED\"}]", "{\"name\":\"BLOCKED\"}", "<|tool_call|>",
                      "[paste #1]", "[image #1]", "[{\"x\":[1],\"name\":\"BLOCKED\"}]",
                      "<|tool_call_start|>BLOCKED<|tool_call_end|>",
                      "<|tool_response_start|>BLOCKED<|tool_response_end|>"] {
            var decoder = SpokenReply()
            for ch in value {
                let partial = decoder.append(String(ch))
                precondition(partial.isEmpty)
            }
        }
        precondition(SpokenReply.visible("1 < 2. Done.") == "1 < 2. Done.")
        print("PASS streamed robot speech, hidden tool calls, working state, blocked replies and yield")
        let s = Session()
        s.language = "zh"
        let fixed = MacProvider(fixed: true)
        precondition(fixed.tools.compactMap { $0["name"] as? String } ==
            ["open_chrome", "open_github", "scroll_down", "next_tab", "go_back", "stop_action"])
        for (index, entry) in DesktopTools.fixedActions.enumerated() {
            precondition(entry.tool == Session.examples[index].1 && entry.args == Session.examples[index].2)
            _ = try DesktopTools.parse(name: entry.tool, arguments: entry.args)
        }
        let policy = Policy(mode: .manual, visual: false, review: { _ in preconditionFailure() }, progress: { _ in })
        for (name, args) in [("go_back", ["direction":"forward"]), ("open_app", ["app":"Chrome"]), ("other", [:])] {
            do {
                _ = try await fixed.run(name: name, arguments: args, policy: policy)
                preconditionFailure()
            } catch is Notice {}
        }
        let live = MacProvider()
        precondition(live.tools.count == 24 && MacProvider(hosted: true).tools.count == 16)
        precondition(live.tools.contains { $0["name"] as? String == "open_link" })
        let automatic = Policy(mode: .automatic, visual: false, review: { _ in preconditionFailure() }, progress: { _ in })
        for provider in [fixed, live] {
            do {
                _ = try await provider.run(name: "open_link", arguments: ["position": "fourth"], policy: automatic)
                preconditionFailure("Out-of-range link must be rejected")
            } catch is Notice {}
        }
        let closeFields = live.tools.first { $0["name"] as? String == "close_window" }?["parameters"] as? Message
        precondition((closeFields?["properties"] as? Message)?.isEmpty == true)
        do {
            _ = try await live.run(name: "close_window", arguments: ["window":"any"], policy: automatic)
            preconditionFailure("unexpected close")
        } catch is Notice {}
        s.practice()
        func wait(_ check: () -> Bool) async throws {
            let end = ContinuousClock.now + .seconds(2)
            while !check() {
                precondition(ContinuousClock.now < end)
                try await Task.sleep(for: .milliseconds(1))
            }
        }
        let event: Message = ["type":"tool_call","call_id":"first","name":"scroll","arguments":["direction":"down"]]
        s.receive(event)
        try await wait { s.pending != nil }
        s.receive(event)
        precondition(s.pending != nil && s.practiceDesk.page == 1)
        s.decide(true, id: s.pending!.id)
        try await wait { !s.busy }
        precondition(s.practiceDesk.page == 2)
        s.receive(event)
        precondition(!s.busy)
        s.simulate("scroll", ["direction":"down"])
        precondition(!s.busy && s.practiceDesk.page == 2 && s.status.contains("重复"))
        s.simulate("open_app", ["app":"Notes"])
        try await wait { s.pending != nil }
        let stale = s.pending!.id
        s.simulate("stop_action", [:])
        s.decide(true, id: stale)
        try await Task.sleep(for: .milliseconds(5))
        precondition(s.practiceDesk.destination == "Safari" && !s.busy && s.pending == nil)
        s.simulate("browser_tab", ["direction":"next"])
        try await wait { s.pending != nil }
        let oldID = s.pending!.id
        s.decide(true, id: stale)
        precondition(s.pending?.id == oldID && s.practiceDesk.tab == 1)
        s.receive(["type":"yield"])
        s.decide(true, id: stale)
        precondition(s.practiceDesk.tab == 1 && !s.busy)
        s.practiceInstant = true
        s.simulate("browser_tab", ["direction":"next"])
        try await wait { !s.busy }
        precondition(s.practiceDesk.tab == 2)
        s.simulate("open_app", ["app":"Terminal"])
        try await wait { !s.busy }
        precondition(s.practiceDesk.destination == "Safari" && s.actionBlocked)
        s.receive(["type":"reply.text","delta":"Done."])
        precondition(s.actionBlocked)
        s.receive(["type":"tool_call.rejected"])
        precondition(s.actionBlocked)
        s.stop()
        precondition(s.approvalMode == .manual && !s.microphone && !s.vision)
        s.receive(event)
        precondition(!s.busy)
        s.hosted = true
        precondition(s.modelName == "AmphionLive-1.0" && s.port == "8769")
        s.hosted = false
        precondition(s.modelName == Connection.model && s.port == "8768")
        s.practice()
        s.playDemo(interval: .milliseconds(50))
        try await wait { s.practiceDesk.page == 2 }
        precondition(s.practiceDesk.destination == "Chrome" && s.practiceDesk.site == "GitHub")
        try await wait { s.example == nil }
        precondition(s.practiceDesk.page == 1 && s.practiceDesk.tab == 2 && s.route == "browser_navigation")
        precondition(!s.practiceInstant && s.approvalMode == .manual && s.pending == nil)
        s.playDemo()
        try await wait { s.example == 0 }
        s.stop()
        precondition(s.example == nil && s.route == nil && !s.busy)
        print("PASS approval, duplicate ID, repeated action, cancellation, yield, provider isolation, stale events")
    }
}
