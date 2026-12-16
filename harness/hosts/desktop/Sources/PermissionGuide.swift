import AppKit
import SwiftUI

/// The permission list is separate from the designated accessibility app list on macOS 27.
enum ControlPane: Equatable {
    case accessibility, deviceControl, protection

    init(_ os: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion) {
        if os.majorVersion < 27 { self = .accessibility }
        else if os.majorVersion == 27 && os.minorVersion < 3 { self = .deviceControl }
        else { self = .protection }
    }

    var name: String {
        switch self {
        case .accessibility: return "Accessibility"
        case .deviceControl: return "Device Control & Data Access"
        case .protection: return "System & App Protection Override"
        }
    }

    static let settings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!
    static let privacy = URL(string: "x-apple.systempreferences:com.apple.preference.security")!
}

enum AppLocation {
    static func requiresInstall(_ url: URL) -> Bool {
        // Avoid asking macOS to authorize an ephemeral copy on an installer volume.
        if url.pathComponents.contains("AppTranslocation") { return true }
        let readOnly = try? url.resourceValues(forKeys: [.volumeIsReadOnlyKey]).volumeIsReadOnly
        return readOnly == true
    }

    static func dragURL(_ url: URL) -> URL? {
        guard url.isFileURL, url.pathExtension == "app",
              Bundle(url: url)?.executableURL != nil else { return nil }
        return url.standardizedFileURL
    }
}

/// A real file drag. Never move the running app, synthesize a click or modify a privacy setting.
final class AppFileDragView: NSView, NSDraggingSource {
    var url: URL?
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {}
    override func mouseDragged(with event: NSEvent) {
        guard let url, let item = Self.item(for: url, at: convert(event.locationInWindow, from: nil)) else { return }
        let drag = beginDraggingSession(with: [item], event: event, source: self)
        drag.animatesToStartingPositionsOnCancelOrFail = true
    }

    static func item(for url: URL, at point: NSPoint) -> NSDraggingItem? {
        guard let source = AppLocation.dragURL(url) else { return nil }
        let item = NSDraggingItem(pasteboardWriter: source as NSURL)
        let icon = NSWorkspace.shared.icon(forFile: source.path)
        item.setDraggingFrame(NSRect(x: point.x - 28, y: point.y - 28, width: 56, height: 56), contents: icon)
        return item
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        [.copy, .link, .generic]
    }
}

private struct DragSurface: NSViewRepresentable {
    let url: URL
    func makeNSView(context: Context) -> AppFileDragView {
        let view = AppFileDragView()
        view.url = url
        return view
    }
    func updateNSView(_ view: AppFileDragView, context: Context) { view.url = url }
}

struct ControlGuide: View {
    let url: URL
    let pane: ControlPane
    let installing: Bool
    let chinese: Bool
    let open: () -> Void
    let dismiss: () -> Void
    let trusted: Bool
    var targetName: String? = nil
    private let accent = Color(red: 0.40, green: 0.72, blue: 1.00)
    private let secondary = Color(red: 0.73, green: 0.77, blue: 0.84)

    private func local(_ english: String, _ zh: String) -> String { chinese ? zh : english }
    private var heading: String {
        if installing { return local("Install AmphionLive", "安装 AmphionLive") }
        if trusted { return local("App control is on", "已开启应用控制") }
        if let targetName { return local("Allow \(targetName) control", "允许控制 \(targetName)") }
        return local("Set up app control", "设置应用控制权限")
    }
    private var direction: String {
        if installing { return local("Drag to Applications", "拖到「应用程序」") }
        if pane == .protection { return local("Drag into the file picker", "拖入文件选择窗口") }
        return local("Drag into the app list", "拖入应用列表")
    }
    private var instruction: String {
        if installing {
            return local("Drag the app into Applications. Open it from there to set up app control.",
                         "先把应用拖到「应用程序」，再从那里打开并设置控制权限。")
        }
        if trusted {
            return local("macOS allows this copy to control the selected app. Return to AmphionLive to try it.",
                         "macOS 已允许这份应用使用辅助功能。可以返回 AmphionLive。")
        }
        if pane == .protection {
            return local("Click +, then select AmphionLive under Recently Requested. If it’s missing, click Choose App… and drag the icon into the file picker.",
                         "点「+」，在「最近请求」中选 AmphionLive。若找不到，点「选择应用…」并拖入下方图标。")
        }
        return local("Drag the icon below into the app list, then enable AmphionLive. You can also use the + button to choose the app.",
                     "把下方图标拖入应用列表，再由你开启 AmphionLive。也可以点「+」选择应用。")
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text("AmphionLive").font(.system(size: 14, weight: .bold, design: .rounded)).foregroundStyle(accent)
                Spacer()
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold))
                        .frame(width: 24, height: 24).background(.white.opacity(0.09), in: Circle())
                }.buttonStyle(.plain).accessibilityLabel(local("Close", "关闭")).keyboardShortcut(.cancelAction)
            }
            VStack(alignment: .leading, spacing: 7) {
                Text(heading).font(.system(size: 21, weight: .bold))
                if !installing && !trusted {
                    Text(pane.name).font(.system(size: 13, weight: .medium)).foregroundStyle(accent)
                }
                Text(instruction).font(.system(size: 13)).lineSpacing(3).foregroundStyle(secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !installing {
                let version = Bundle(url: url)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
                Text(verbatim: "AmphionLive \(version)\n" + url.path)
                    .font(.system(size: 11)).foregroundStyle(secondary).lineLimit(3)
                    .truncationMode(.middle).textSelection(.enabled).help(url.path)
            }
            if !trusted {
                HStack(spacing: 11) {
                    Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable()
                        .frame(width: 52, height: 52)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("AmphionLive.app").font(.system(size: 14, weight: .semibold))
                        Text(direction).font(.system(size: 12)).foregroundStyle(secondary)
                    }
                    Spacer()
                    Image(systemName: "hand.draw").font(.system(size: 18)).foregroundStyle(accent)
                }.padding(11)
                    .background(accent.opacity(0.055), in: RoundedRectangle(cornerRadius: 13))
                    .overlay(RoundedRectangle(cornerRadius: 13).stroke(accent.opacity(0.65), style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
                    .overlay(DragSurface(url: url)).accessibilityElement(children: .combine)
                    .help(url.path)
                if !installing && pane == .protection {
                    Text(local("Choose the apps AmphionLive can control.",
                               "请选择允许 AmphionLive 控制的应用。"))
                        .font(.system(size: 12)).lineSpacing(2).foregroundStyle(secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: 12) {
                if !trusted {
                    Button(local("Show in Finder", "在访达中显示")) {
                        NSWorkspace.shared.activateFileViewerSelecting([url])
                    }.buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(secondary)
                    Spacer(minLength: 0)
                }
                Button(action: trusted ? dismiss : open) {
                    Text(trusted ? local("Done", "完成") : installing ? local("Open Applications", "打开应用程序") : local("Open Settings", "打开系统设置"))
                        .font(.system(size: 13, weight: .semibold)).padding(.horizontal, 14).frame(height: 34)
                        .foregroundStyle(Color(red: 0.04, green: 0.08, blue: 0.11))
                        .background(accent, in: RoundedRectangle(cornerRadius: 9))
                }.buttonStyle(.plain)
            }
        }.padding(20).frame(width: 338).foregroundStyle(.white)
            .background(Color(red: 0.085, green: 0.102, blue: 0.14), in: RoundedRectangle(cornerRadius: 22))
            .overlay(RoundedRectangle(cornerRadius: 22).stroke(.white.opacity(0.14)))
            .environment(\.colorScheme, .dark)
    }
}

@MainActor final class PermissionGuide {
    static let shared = PermissionGuide()
    private var panel: NSPanel?
    private var follow: Task<Void, Never>?
    private weak var parent: NSWindow?
    private var installing = false

    func show(parent: NSWindow?, chinese: Bool, install: Bool = false, requested: String? = nil) {
        guard panel == nil else { panel?.orderFrontRegardless(); return }
        let url = Bundle.main.bundleURL
        guard AppLocation.dragURL(url) != nil else { return }
        installing = install || AppLocation.requiresInstall(url)
        self.parent = parent
        let pane = ControlPane()
        let active = AppControl.supported(NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
        let target = AppControl.supported(requested) ?? active ?? "com.google.Chrome"
        let guide = ControlGuide(url: url, pane: pane, installing: installing, chinese: chinese,
                                 open: { [weak self] in self?.openDestination() },
                                 dismiss: { [weak self] in self?.close() }, trusted: !installing && AppControl.granted(target),
                                 targetName: AppProfile(bundle: target).rawValue)
        let host = NSHostingView(rootView: guide)
        let size = host.fittingSize
        let box = NSPanel(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        box.title = installing ? "Install AmphionLive" : "AmphionLive · App control"
        box.level = .floating
        box.isFloatingPanel = true
        box.hidesOnDeactivate = false
        box.isMovableByWindowBackground = true
        box.isReleasedWhenClosed = false
        box.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        box.isOpaque = false
        box.backgroundColor = .clear
        box.hasShadow = true
        box.contentView = host
        box.setContentSize(size)
        panel = box
        box.center()
        parent?.orderOut(nil)
        box.orderFrontRegardless()
        if installing || AppControl.granted(target) { return }
        // Only an explicit click in the app initiates a system permission request.
        AppControl.request(target)
        if pane != .accessibility { openDestination() }
        follow = Task { [weak self] in
            var last: CGRect?
            while !Task.isCancelled {
                if AppControl.granted(target) { self?.close(); return }
                if let rect = Self.settingsFrame(), rect != last {
                    self?.place(beside: rect)
                    last = rect
                }
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
            }
        }
    }

    private func openDestination() {
        if installing {
            NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications", isDirectory: true))
        } else if !NSWorkspace.shared.open(ControlPane.settings) {
            NSWorkspace.shared.open(ControlPane.privacy)
        }
    }

    private func close() {
        follow?.cancel()
        follow = nil
        panel?.orderOut(nil)
        panel?.contentView = nil
        panel = nil
        if installing {
            NSApp.terminate(nil)
        } else {
            parent?.orderFrontRegardless()
        }
    }

    // Only use the geometry of Settings. No AX inspection or screenshots are needed to place the card.
    private static func settingsFrame() -> CGRect? {
        guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.systempreferences",
              let rect = DesktopTools.frontWindow()?.bounds,
              let top = NSScreen.screens.first?.frame.maxY else { return nil }
        return CGRect(x: rect.minX, y: top - rect.maxY, width: rect.width, height: rect.height)
    }

    static func origin(size: CGSize, settings: CGRect, visible: CGRect) -> CGPoint {
        let margin = CGFloat(12)
        let right = settings.maxX + margin
        let left = settings.minX - margin - size.width
        let fitsRight = right + size.width <= visible.maxX
        let x = fitsRight ? right : left
        // Prefer the sidebar side on small screens. The panel can also be dragged.
        return CGPoint(x: max(visible.minX, min(x, visible.maxX - size.width)),
                       y: max(visible.minY, min(settings.midY - size.height / 2, visible.maxY - size.height)))
    }

    private func place(beside frame: CGRect) {
        guard let panel, let display = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: frame.midX, y: frame.midY)) })
                ?? NSScreen.main else { return }
        panel.setFrameOrigin(Self.origin(size: panel.frame.size, settings: frame, visible: display.visibleFrame))
    }
}
