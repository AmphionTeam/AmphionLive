import AppKit
import SwiftUI

// Render our own offline views only. No desktop capture, network connection or device access.
@main @MainActor
struct Render {
    static func main() async throws {
        _ = NSApplication.shared
        let session = Session()
        session.token = ""
        session.port = "8768"
        let directory = URL(fileURLWithPath: CommandLine.arguments[1])
        let view = Orb(session: session)
        let frame = NSRect(origin: .zero, size: Orb.panelSize(expanded: true, idle: true))
        let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.backgroundColor = .clear
        window.isOpaque = false
        func snapshot(_ name: String, compact: Bool = false) throws {
            let target = NSRect(origin: .zero, size: Orb.panelSize(expanded: !compact, idle: session.phase == .idle))
            window.setContentSize(target.size)
            let host = NSHostingView(rootView: view)
            host.frame = target
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            host.displayIfNeeded()
            let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds)!
            host.cacheDisplay(in: host.bounds, to: rep)
            try rep.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(name + ".png"))
        }
        session.language = "en"
        precondition(session.approvalMode == .manual && session.expanded)
        try snapshot("setup-unconfigured")
        session.token = String(repeating: "x", count: 32)
        try snapshot("setup-en")
        session.approvalMode = .automatic
        try snapshot("setup-auto")
        session.approvalMode = .full
        try snapshot("setup-full")
        session.hosted = true
        try snapshot("setup-hosted")
        session.hosted = false
        session.language = "zh"
        try snapshot("setup-full-zh")
        session.approvalMode = .manual
        try snapshot("setup")
        session.language = "en"
        session.practice()
        try snapshot("practice")
        session.simulate("open_app", ["app":"Notes"])
        while session.pending == nil { await Task.yield() }
        try snapshot("approval")
        session.practice()
        session.playDemo(interval: .milliseconds(300))
        let deadline = ContinuousClock.now + .seconds(3)
        while session.example != 2 || session.busy {
            guard ContinuousClock.now < deadline else { throw Notice("Demo did not reach scroll") }
            try await Task.sleep(for: .milliseconds(4))
        }
        try snapshot("demo")
        session.stop()
        session.phase = .live
        session.step = 10000
        session.receive(["type":"reply.text","delta":"Searching GitHub for Amphion."])
        try snapshot("speaking")
        session.busy = true
        try snapshot("working")
        session.busy = false
        session.expanded = false
        try snapshot("compact", compact: true)
        session.busy = true
        try snapshot("compact-working", compact: true)
        session.approvalMode = .automatic
        session.busy = false
        session.receive(["type":"reply.done"])
        session.receive(["type":"reply.text","delta":"The second result is the repository you asked about. It includes a desktop client, a browser client and the model server."])
        try snapshot("compact-long", compact: true)
        session.receive(["type":"reply.done"])
        session.receive(["type":"reply.text","delta":"Yellow."])
        try snapshot("compact-answer", compact: true)
        session.receive(["type":"reply.done"])
        session.receive(["type":"reply.text","delta":"已经为你打开了应用程序文件夹。"])
        try snapshot("compact-zh", compact: true)
        session.stop()
        session.phase = .live
        session.language = "en"
        session.step = 10000
        session.explain(Notice("offline"), tool: "delegate")
        try snapshot("sharing-off")
        let warning = session.lastIssue!
        precondition(warning.recovery == .screenSharing)
        session.setScreenSharing(true, for: warning)
        try snapshot("sharing-on")
        session.explain(VisualPlanner.ScreenRecordingDenied(), tool: "delegate")
        try snapshot("recording-permission")
        session.vision = false
        session.language = "zh"
        session.explain(Notice("offline"), tool: "delegate")
        try snapshot("sharing-zh")
        session.language = "en"
        session.explain(ControlRequired(bundle: "com.google.Chrome"), tool: "switch_to_tab")
        try snapshot("blocked-en")
        session.expanded = false
        try snapshot("compact-blocked", compact: true)
        session.expanded = true
        session.receive(["type":"reply.text", "delta":"I'm your coding assistant, here to help with code and whatever you're working on."])
        try snapshot("answer-en")
        session.expanded = false
        try snapshot("compact-who", compact: true)
        session.stop()
        session.approvalMode = .manual
        session.phase = .live
        session.step = 10000
        session.receive(["type":"tool_call","call_id":"preview","name":"open_app","arguments":["app":"Chrome"]])
        while session.pending == nil && session.busy { await Task.yield() }
        if session.pending != nil { try snapshot("manual-auto") }
        session.stop()
        // Keep this in the in-memory desk left by practice().
        session.phase = .live
        session.browserContext = { "test:1" }
        for site in ["GitHub", "YouTube"] {
            session.receive(["type":"tool_call","call_id":site,"name":"open_website","arguments":["site":site]])
        }
        while session.pending == nil && session.busy { await Task.yield() }
        precondition(session.pending != nil && session.queuedSites == 1)
        try snapshot("queued-sites")
        session.stop()
        session.phase = .live
        session.presentVisualAnswer("The Birch headphones are cheaper by $40 compared to the Alder headphones.")
        session.receive(["type":"reply.text", "delta":"Incorrect follow-up"])
        precondition(session.robotLine == .quiet && session.visualAnswer != nil)
        try snapshot("screen-result")
        session.stop()
        let icon = ImageRenderer(content: Avatar(strength: 0, waiting: false, active: false)
            .frame(width: 68, height: 68))
        icon.scale = 1024 / 68.0
        let bitmap = NSBitmapImageRep(cgImage: icon.cgImage!)
        try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent("icon.png"))
    }
}
