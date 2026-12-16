import Foundation

/// A suspended first open reproduces both a slow browser and a pending review.
/// No real app, tab or permission is involved.
@MainActor final class SiteFixture: ActionProvider {
    let title = "Test browser"
    var tools: [Message] { DesktopTools.tools(for: .chrome) }
    var started: [String] = []
    var done: [String] = []
    var window = "test:1"
    var hold = false
    var fail = false

    func run(name: String, arguments args: [String:String], policy: Policy) async throws -> Outcome {
        guard let site = DesktopTools.siteKey(name, args) else { preconditionFailure("Unexpected action") }
        let context = window
        started.append(site)
        if policy.mode.needsReview() { try await policy.review("Open " + site) }
        while hold { try await Task.sleep(for: .milliseconds(5)) }
        try Task.checkCancellation()
        if fail { throw Notice("Unavailable") }
        guard context == window else { throw CancellationError() }
        done.append(site)
        return Outcome(status: "Opened")
    }

    static func wait(_ check: () -> Bool) async throws {
        let limit = ContinuousClock.now + .seconds(5)
        while !check() {
            guard ContinuousClock.now < limit else { throw Notice("Timed out waiting for website opens") }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    static func exercise() async throws {
        func setup(_ mode: ApprovalMode) -> (Session, SiteFixture) {
            let desk = SiteFixture(), session = Session(provider: desk)
            session.browserContext = { desk.window }
            session.phase = .live
            session.language = "en"
            session.approvalMode = mode
            return (session, desk)
        }
        func send(_ s: Session, _ id: String, _ name: String, _ args: [String:String]) {
            s.receive(["type":"tool_call", "call_id":id, "name":name, "arguments":args])
        }
        func site(_ s: Session, _ name: String, _ id: String = UUID().uuidString) {
            send(s, id, "open_website", ["site":name])
        }
        for mode in [ApprovalMode.automatic, .full] {
            let (s, desk) = setup(mode)
            desk.hold = true
            site(s, "GitHub", "first")
            try await wait { desk.started.count == 1 }
            s.receive(["type":"yield"])
            site(s, "YouTube", "second")
            site(s, "YouTube", "second")
            site(s, "GitHub")
            send(s, "alias", "open_domain", ["domain":"www.youtube.com"])
            send(s, "invalid", "open_domain", ["domain":"bad/path"])
            send(s, "close", "close_tab", [:])
            send(s, "link", "open_link", ["position":"first"])
            precondition(s.queuedSites == 1 && desk.started == ["github.com"])
            send(s, "third", "open_domain", ["domain":"example.org"])
            site(s, "Wikipedia")
            site(s, "Reddit") // overflow
            precondition(s.queuedSites == 3)
            desk.hold = false
            try await wait { !s.busy }
            precondition(desk.started == desk.done && s.queuedSites == 0)
            precondition(desk.done == ["github.com","youtube.com","example.org","wikipedia.org"])
            s.stop()
        }
        for action in ["approve", "auto", "stop", "decline", "voice stop", "window", "failure", "disconnect"] {
            let (s, desk) = setup(.manual)
            site(s, "GitHub")
            try await wait { s.pending != nil }
            let first = s.pending!.id, ticket = s.activeTask!
            s.receive(["type":"yield"])
            site(s, "YouTube")
            precondition(s.pending?.id == first && s.queuedSites == 1 && s.activeTask == ticket)
            switch action {
            case "auto": s.allowAndSwitchToAuto(id: first)
            case "decline": s.decide(false, id: first)
            case "stop": s.stopWork(ticket)
            case "voice stop": send(s, "cancel", "stop_action", [:])
            case "disconnect": s.stop()
            default:
                if action == "window" { desk.window = "test:2" }
                desk.fail = action == "failure"
                s.decide(true, id: first)
            }
            if action == "approve" {
                try await wait { s.pending != nil }
                s.stopWork(ticket)
                s.decide(true, id: first)
                precondition(s.pending?.id != first && desk.done == ["github.com"] && s.queuedSites == 0)
                s.decide(true, id: s.pending!.id)
            }
            try await wait { !s.busy }
            precondition(s.pending == nil && s.queuedSites == 0)
            if ["approve", "auto"].contains(action) {
                precondition(desk.done == ["github.com", "youtube.com"])
            } else {
                precondition(desk.done.isEmpty && desk.started.count == 1)
            }
            s.stop()
        }
        print("PASS ordered site opens, bounded queue, duplicate domains, yield, stop, decline, context and reviews")
    }
}
