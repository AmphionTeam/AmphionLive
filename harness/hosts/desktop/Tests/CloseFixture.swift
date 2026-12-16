import Foundation

/// A deterministic tab strip for testing the real authorization and Stop paths.
/// No Accessibility calls, network access or actual browser actions.
@MainActor final class CloseFixture: ActionProvider {
    var title: String { "Chrome fixture" }
    var tools: [Message] { DesktopTools.tools(for: profile) }
    var tabs = [1, 2, 3, 4]
    var selected = 2
    var slow = false
    var inspecting = false
    var effects = [String]()
    var profile = AppProfile.chrome
    var folder: String?

    func run(name: String, arguments: [String: String], policy: Policy) async throws -> Outcome {
        guard name == "close_window" || name == "close_tab", arguments.isEmpty else { throw Notice("Unexpected command") }
        func snapshot() throws -> ChromeTabs<Int> {
            guard let v = ChromeTabs(tabs, requireSibling: name == "close_tab", selection: { $0 == selected })
            else { throw Notice("Missing active tab") }
            return v
        }
        let before = try snapshot()
        let startFolder = folder
        // Simulate slow AX lookups when exercising intervention, never delay the real app.
        if slow { inspecting = true; try await Task.sleep(for: .milliseconds(240)) }
        try await ClosePolicy.authorize(in: profile, mode: policy.mode, visible: policy.visible,
                                        prompt: "Close the test target?", finderFolder: startFolder != nil, review: policy.review) {
            guard self.folder == startFolder else { throw Notice("Finder folder changed") }
            guard before.matches(try snapshot(), by: ==) else { throw Notice("Chrome tabs changed") }
        }
        try Task.checkCancellation()
        effects.append(name)
        return Outcome(status: "Completed on the test card")
    }

    static func exercise() async throws {
        func pair() -> (Session, CloseFixture) {
            let desk = CloseFixture()
            let session = Session(provider: desk)
            session.approvalMode = .automatic
            session.phase = .live
            session.language = "en"
            session.canShowStop = { true }
            return (session, desk)
        }
        func begin(_ session: Session, _ name: String = "close_window") {
            session.receive(["type": "tool_call", "call_id": UUID().uuidString, "name": name, "arguments": [String:String]()])
        }
        func wait(_ predicate: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(6)
            while !predicate() {
                guard ContinuousClock.now < deadline else { throw Notice("Timed out waiting for close authorization") }
                try await Task.sleep(for: .milliseconds(5))
            }
        }

        let (finder, folders) = pair()
        folders.profile = .finder
        folders.folder = "/Applications"
        begin(finder)
        try await wait { !finder.busy || finder.pending != nil }
        precondition(finder.pending == nil && folders.effects == ["close_window"])
        for verified in [false, true] {
            let (s, provider) = pair()
            provider.profile = .finder
            provider.folder = verified ? "/Applications" : nil
            if verified { s.approvalMode = .manual }
            begin(s)
            try await wait { s.pending != nil || !s.busy }
            guard let check = s.pending else { throw Notice("Missing Finder approval") }
            provider.folder = "/other"
            s.decide(true, id: check.id)
            try await wait { !s.busy }
            precondition(provider.effects.isEmpty && s.actionBlocked)
        }
        for action in ["close_window", "close_tab"] {
            let (full, verified) = pair()
            full.approvalMode = .full
            begin(full, action)
            try await wait { !full.busy || full.pending != nil }
            precondition(full.pending == nil && verified.effects == [action])
        }
        for action in ["close_tab", "close_window"] {
            let (paused, desk) = pair()
            for (packets, level) in [(17, 0.4), (16, 0.0), (46, 0.5), (64, 0.0)] {
                for _ in 0..<packets { paused.observeLevel(Float(level)) }
            }
            begin(paused, action)
            try await wait { !paused.busy || paused.pending != nil }
            guard let request = paused.pending else { throw Notice("Paused close ran without review") }
            precondition(request.text.contains("pause") && desk.effects.isEmpty)
            paused.decide(false, id: request.id)
            try await wait { !paused.busy }
            precondition(desk.effects.isEmpty && paused.approvalMode == .automatic)
        }
        for gap in [0, 6, 12, 13, 16, 59, 60, 101] {
            var review = CloseReview()
            for _ in 0..<16 { review.observe(0.45) }
            for _ in 0..<gap { review.observe(0) }
            for _ in 0..<33 { review.observe(0.45) }
            precondition(review.needsReview("close_tab") == (13..<60).contains(gap))
            precondition(!review.needsReview("switch_to_tab"))
        }
        let (restricted, lastTab) = pair()
        restricted.approvalMode = .full
        lastTab.tabs = [2]
        begin(restricted, "close_tab")
        try await wait { !restricted.busy }
        precondition(restricted.actionBlocked && lastTab.effects.isEmpty)
        let (switching, switchingDesk) = pair()
        switching.approvalMode = .manual
        begin(switching, "close_tab")
        try await wait { switching.pending != nil }
        switching.allowAndSwitchToAuto(id: UUID())
        precondition(switching.approvalMode == .manual && switching.pending != nil)
        switching.allowAndSwitchToAuto(id: switching.pending!.id)
        try await wait { !switching.busy }
        precondition(switching.approvalMode == .automatic && switchingDesk.effects == ["close_tab"])
        begin(switching)
        try await wait { !switching.busy }
        precondition(switchingDesk.effects == ["close_tab", "close_window"])

        let (manual, reviewed) = pair()
        manual.approvalMode = .manual
        begin(manual, "close_tab")
        try await wait { manual.pending != nil }
        precondition(reviewed.effects.isEmpty)
        manual.decide(true, id: manual.pending!.id)
        try await wait { !manual.busy }
        precondition(reviewed.effects == ["close_tab"])
        let (allow, auto) = pair()
        let started = ContinuousClock.now
        begin(allow)
        try await wait { !allow.busy }
        precondition(allow.pending == nil && auto.effects == ["close_window"])
        let (allowed, singleTab) = pair()
        begin(allowed, "close_tab")
        try await wait { !allowed.busy }
        precondition(allowed.pending == nil && singleTab.effects == ["close_tab"])
        precondition(started.duration(to: .now) < .seconds(1))

        let (cancel, cancelled) = pair()
        cancelled.slow = true
        begin(cancel, "close_tab")
        try await wait { cancelled.inspecting }
        precondition(cancel.robotLine == .working)
        let original = cancel.activeTask!
        cancel.stopWork(original)
        precondition(cancel.activeTask == nil && cancel.taskStopped && cancel.phase == .live)
        begin(cancel)
        try await wait { cancel.pending != nil } // A static adapter needs a fresh approval after Stop.
        cancel.stopWork(original)
        precondition(cancel.pending != nil && cancel.activeTask != original)
        cancel.decide(false, id: cancel.pending!.id)
        precondition(cancel.taskStopped && !cancel.busy && cancel.pending == nil)

        let (changed, changedDesk) = pair()
        changedDesk.slow = true
        begin(changed)
        try await wait { changedDesk.inspecting }
        changedDesk.tabs.swapAt(0, 2)
        let (shift, shifted) = pair()
        shifted.slow = true
        begin(shift, "close_tab")
        try await wait { shifted.inspecting }
        shifted.selected = 1
        let (takeover, user) = pair()
        user.slow = true
        begin(takeover)
        try await wait { user.inspecting }
        takeover.handleIntervention(.leftMouseDown)
        precondition(takeover.phase == .live && takeover.taskStopped && !takeover.busy)

        let (contradiction, second) = pair()
        second.slow = true
        begin(contradiction)
        try await wait { second.inspecting }
        begin(contradiction, "close_tab")
        precondition(contradiction.taskStopped && !contradiction.busy)
        let (interrupt, interrupted) = pair()
        interrupted.slow = true
        begin(interrupt)
        try await wait { interrupted.inspecting }
        interrupt.receive(["type":"yield"])
        precondition(interrupt.activeTask == nil)
        for mode in 0...2 {
            let (review, guarded) = pair()
            if mode == 0 { review.approvalMode = .manual }
            if mode == 1 { guarded.profile = .safari }
            if mode == 2 { review.canShowStop = { false } }
            begin(review)
            try await wait { review.pending != nil }
            precondition(guarded.effects.isEmpty)
            review.decide(false, id: review.pending!.id)
            precondition(!review.busy && guarded.effects.isEmpty)
        }
        let (last, single) = pair()
        single.tabs = [2]
        begin(last, "close_tab")
        try await wait { !last.busy }
        precondition(last.actionBlocked && single.effects.isEmpty)
        precondition(ChromeTabs([1, 2], requireSibling: false, selection: { _ in true }) == nil)
        precondition(ChromeTabs([1, 2], requireSibling: true, selection: { _ in nil }) == nil)

        try await wait { !changed.busy && !shift.busy }
        precondition(changed.actionBlocked && shift.actionBlocked)
        for desk in [cancelled, changedDesk, shifted, user, second, interrupted] {
            precondition(desk.effects.isEmpty)
        }
        print("PASS verified Finder and Chrome close, Stop, changed folders/tabs, visibility, manual input, last tab and review fallback")
    }
}
