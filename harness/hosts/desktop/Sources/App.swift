import AppKit
import SwiftUI

private final class OrbPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command {
            switch event.charactersIgnoringModifiers {
            case "v": return NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: self)
            case "a": return NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: self)
            case "c": return NSApp.sendAction(#selector(NSText.copy(_:)), to: nil, from: self)
            case "x": return NSApp.sendAction(#selector(NSText.cut(_:)), to: nil, from: self)
            default: break
            }
        }
        return super.performKeyEquivalent(with: event)
    }
}

@main
@MainActor
final class DesktopApp: NSObject, NSApplicationDelegate {
    private let session = Session()
    private let chime = VoiceChime()
    private var panel: OrbPanel!
    private let settings = DesktopSettings.local()
    private lazy var controls = WebControls(settings: settings)

    static func main() throws {
        if CommandLine.arguments.dropFirst().first == "--access-status" {
            // A read-only check. Never prompt, start a session or touch user windows.
            let state = ["accessibility": DesktopAction.isTrusted, "post_events": CGPreflightPostEventAccess(),
                         "target_checks": AppControl.targetKey != nil,
                         "chrome": AppControl.granted("com.google.Chrome"), "finder": AppControl.granted("com.apple.finder")]
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]))
            return
        }
        if CommandLine.arguments.dropFirst().first == "--tools" {
            let live: [[String: Any]]
            if CommandLine.arguments.contains("--hosted") {
                live = DesktopTools.hostedSchemas
            } else if let index = CommandLine.arguments.firstIndex(of: "--app") {
                guard index + 1 < CommandLine.arguments.count,
                      let profile = AppProfile(rawValue: CommandLine.arguments[index + 1]) else {
                    throw Notice("Unknown application profile")
                }
                live = DesktopTools.tools(for: profile)
            } else {
                live = DesktopTools.liveSchemas
            }
            let json = try JSONSerialization.data(withJSONObject: DesktopTools.fixedDemo ? DesktopTools.fixedSchemas : live,
                                                  options: [.prettyPrinted, .sortedKeys])
            FileHandle.standardOutput.write(json)
            return
        }
        let identifier = Bundle.main.bundleIdentifier ?? "io.github.amphionteam.amphionlive.desktop"
        let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
                                                     appropriateFor: nil, create: true)
        guard let instance = try OrbInstance.acquire(in: directory, identifier: identifier),
              OrbInstance.otherCopy(identifier) == nil else {
            // No focus steal: activating the orb can invalidate a Chrome task.
            DistributedNotificationCenter.default().postNotificationName(
                OrbInstance.revealName(identifier), object: nil, userInfo: nil, deliverImmediately: true)
            return
        }
        let app = NSApplication.shared
        let delegate = DesktopApp()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        withExtendedLifetime((instance, delegate)) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if AppLocation.requiresInstall(Bundle.main.bundleURL) {
            PermissionGuide.shared.show(parent: nil, chinese: Locale.preferredLanguages.first?.hasPrefix("zh") == true, install: true)
            return
        }
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 960, height: 720)
        let size = Orb.panelSize(expanded: true, idle: true)
        let frame = NSRect(x: screen.maxX - size.width - 25, y: screen.minY + 25,
                           width: size.width, height: size.height)
        panel = OrbPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                         backing: .buffered, defer: false)
        panel.title = "AmphionLive"
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        session.settings = settings
        session.prepareBrowser = { BrowserLinks.prepareChrome() }
        session.chime = { [weak self] start in self?.chime.play(start: start) }
        session.loadRegistration()
        controls.observe(session)
        let root = Orb(session: session, panel: { [weak self] in self?.panel }, showPortal: { [weak self] in
            guard let self else { return }
            self.controls.show(self.session)
        })
        let host = NSHostingView(rootView: root)
        host.sizingOptions = []
        panel.contentView = host
        panel.setFrame(frame, display: true)
        session.resize = { [weak self] value in self?.fit(value) }
        session.canShowStop = { [weak self] in
            guard let window = self?.panel, window.isVisible, window.occlusionState.contains(.visible),
                  let screen = window.screen else { return false }
            return screen.visibleFrame.contains(window.frame)
        }
        session.observeManualInput = true
        if let identifier = Bundle.main.bundleIdentifier {
            DistributedNotificationCenter.default().addObserver(
                self, selector: #selector(revealOrb(_:)), name: OrbInstance.revealName(identifier),
                object: nil, suspensionBehavior: .deliverImmediately)
        }
        panel.orderFrontRegardless()
    }

    @objc private func revealOrb(_ note: Notification) {
        // The guide intentionally hides its parent orb. Never restore it
        // underneath the guide or change any microphone or approval state.
        if panel?.isVisible == true { panel.orderFrontRegardless() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if panel?.isVisible == true { panel.orderFrontRegardless() }
        return false
    }

    // Preserve the anchor of the orb, even after a drag to another screen.
    private func fit(_ expanded: Bool) {
        let size = Orb.panelSize(expanded: expanded, idle: session.phase == .idle)
        let old = panel.frame
        let anchor = NSPoint(x: old.maxX - 36, y: old.minY + 40)
        let display = NSScreen.screens.first { $0.frame.contains(anchor) } ?? panel.screen ?? NSScreen.main
        guard let bounds = display?.visibleFrame else { return }
        let x = max(bounds.minX, min(old.maxX - size.width, bounds.maxX - size.width))
        let y = max(bounds.minY, min(old.minY, bounds.maxY - size.height))
        panel.setFrame(NSRect(origin: NSPoint(x: x, y: y), size: size), display: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        controls.close()
        DistributedNotificationCenter.default().removeObserver(self)
        session.stop()
    }
}
