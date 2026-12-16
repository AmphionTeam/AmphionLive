import AppKit
import SwiftUI

// Optional interactive test destination. Never accepts a drop into System Settings.
private final class Receiver: NSView {
    let expected: URL
    let status = NSTextField(labelWithString: "Drop test · no settings changes")

    init(_ expected: URL) {
        self.expected = expected
        super.init(frame: NSRect(x: 0, y: 0, width: 320, height: 240))
        registerForDraggedTypes([.fileURL])
        wantsLayer = true
        layer?.cornerRadius = 16
        layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
        status.frame = NSRect(x: 6, y: 94, width: 308, height: 42)
        status.alignment = .center
        status.font = .systemFont(ofSize: 14, weight: .medium)
        addSubview(status)
    }
    required init?(coder: NSCoder) { nil }
    private func valid(_ sender: NSDraggingInfo) -> Bool {
        let pb = sender.draggingPasteboard
        return pb.pasteboardItems?.count == 1 && NSURL(from: pb) as URL? == expected
            && sender.draggingSourceOperationMask.contains(.copy) && !sender.draggingSourceOperationMask.contains(.move)
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        valid(sender) ? .copy : []
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard valid(sender) else { return false }
        status.stringValue = "Verified · AmphionLive.app"
        layer?.backgroundColor = NSColor.systemMint.withAlphaComponent(0.25).cgColor
        return true
    }
}

@main @MainActor
struct PermissionTests {
    static func main() throws {
        _ = NSApplication.shared
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: temp) }
        let owner = try OrbInstance.acquire(in: temp, identifier: "test.orb")!
        let duplicate = try OrbInstance.acquire(in: temp, identifier: "test.orb")
        precondition(duplicate == nil)
        try owner.close()
        let next = try OrbInstance.acquire(in: temp, identifier: "test.orb")
        precondition(next != nil)
        try next?.close()
        print("PASS one orb per app identifier and relaunch after exit")
        let folder = Bundle.main.bundleURL.pathExtension == "app" ?
            Bundle.main.bundleURL.deletingLastPathComponent() :
            URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
        let url = folder.appendingPathComponent("AmphionLive.app", isDirectory: true).standardizedFileURL
        func pane(_ major: Int, _ minor: Int) -> ControlPane {
            ControlPane(.init(majorVersion: major, minorVersion: minor, patchVersion: 0))
        }
        precondition(pane(14, 0) == .accessibility && pane(26, 4) == .accessibility)
        precondition(pane(27, 2) == .deviceControl && pane(27, 3) == .protection && pane(28, 0) == .protection)
        precondition(AppLocation.dragURL(URL(string: "https://example.org/a.app")!) == nil)
        precondition(AppLocation.dragURL(folder) == nil)
        precondition(AppLocation.requiresInstall(URL(fileURLWithPath: "/private/tmp/AppTranslocation/abc/d/Example.app")))
        let size = CGSize(width: 338, height: 400)
        for x in [-1600, 0, 1920] {
            let screen = CGRect(x: x, y: 50, width: 1400, height: 780)
            for offset in [0, 640] {
                let panel = CGRect(x: x + offset, y: 120, width: 760, height: 630)
                let guide = CGRect(origin: PermissionGuide.origin(size: size, settings: panel, visible: screen), size: size)
                precondition(screen.contains(guide) && !panel.intersects(guide))
            }
        }
        if !FileManager.default.fileExists(atPath: url.path) {
            let chrome = AppControl.options("com.google.Chrome", prompt: false, key: "Target")
        let finder = AppControl.options("com.apple.finder", prompt: false, key: "Target")
        precondition(chrome["Target"] as? String == "com.google.Chrome")
        precondition(finder["Target"] as? String == "com.apple.finder")
        precondition(AppControl.options("com.google.Chrome", prompt: false, key: nil).count == 1)
        precondition(AppControl.options("com.apple.Terminal", prompt: false, key: "Target")["Target"] == nil)
        precondition(!AppControl.granted(nil))
        print("Permission routing and placement passed. Build the desktop app to check its file drag.")
            return
        }
        let item = AppFileDragView.item(for: url, at: .zero)!
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        precondition(board.writeObjects([item.item as! NSURL]))
        precondition(NSURL(from: board) as URL? == url && board.types?.contains(.fileURL) == true)
        let chrome = AppControl.options("com.google.Chrome", prompt: false, key: "Target")
        let finder = AppControl.options("com.apple.finder", prompt: false, key: "Target")
        precondition(chrome["Target"] as? String == "com.google.Chrome")
        precondition(finder["Target"] as? String == "com.apple.finder")
        precondition(AppControl.options("com.google.Chrome", prompt: false, key: nil).count == 1)
        precondition(AppControl.options("com.apple.Terminal", prompt: false, key: "Target")["Target"] == nil)
        precondition(!AppControl.granted(nil))
        print("Permission routing, placement and app bundle file URL passed.")

        let interactive = CommandLine.arguments.contains("--interactive") || Bundle.main.bundleURL.pathExtension == "app"
        guard interactive || ProcessInfo.processInfo.environment["RENDER"] == "1" else { return }
        func card(_ zh: Bool, _ install: Bool = false) -> NSHostingView<ControlGuide> {
            NSHostingView(rootView: ControlGuide(url: url, pane: .protection, installing: install, chinese: zh,
                open: { if interactive { NSWorkspace.shared.open(ControlPane.settings) } },
                dismiss: { if interactive { NSApp.terminate(nil) } }, trusted: false, targetName: "Chrome"))
        }

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 744, height: 468),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "AmphionLive · Drag Test"
        window.center()
        let root = window.contentView!
        for (name, host) in [("install", card(false, true)), ("control-zh", card(true)), ("control-en", card(false))] {
            host.frame = NSRect(origin: NSPoint(x: 20, y: 20), size: host.fittingSize)
            precondition(host.frame.height <= 445 && host.frame.width == 338)
            root.addSubview(host)
            host.layoutSubtreeIfNeeded()
            host.displayIfNeeded()
            if !interactive, let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
                host.cacheDisplay(in: host.bounds, to: rep)
                try rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name + ".png"))
            }
            if name != "control-en" { host.removeFromSuperview() }
        }
        if interactive {
            let target = Receiver(url)
            target.setFrameOrigin(NSPoint(x: 392, y: 102))
            root.addSubview(target)
            window.level = .floating
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            NSApp.run()
        }
    }
}
