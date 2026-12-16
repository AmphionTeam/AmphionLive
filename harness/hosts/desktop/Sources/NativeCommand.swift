import AppKit
import Carbon.HIToolbox

/// Closing a verified Chrome target or Finder folder is immediate in Auto. A different browser
/// or a hidden Stop control still needs review. Never accept a browser's save prompts.
enum ClosePolicy {
    @MainActor static func authorize(in profile: AppProfile, mode: ApprovalMode,
                                     visible: @MainActor () -> Bool, prompt: String, finderFolder: Bool = false,
                                     review: @MainActor (String) async throws -> Void,
                                     recheck: @MainActor () throws -> Void) async throws {
        try Task.checkCancellation()
        let automatic = mode == .automatic && (profile == .chrome || (profile == .finder && finderFolder)) && visible()
        if mode != .full && !automatic { try await review(prompt) }
        try Task.checkCancellation()
        try recheck()
        guard !automatic || visible() else { throw CancellationError() }
    }
}

/// Bind to the selected tab and ordered strip, without collecting titles or URLs.
struct ChromeTabs<Node> {
    let items: [Node]
    let selected: Int

    init?(_ nodes: [Node], requireSibling: Bool, selection: (Node) -> Bool?) {
        guard nodes.count >= (requireSibling ? 2 : 1) else { return nil }
        var current: Int?
        for (i, node) in nodes.enumerated() {
            guard let active = selection(node) else { return nil }
            if active {
                guard current == nil else { return nil }
                current = i
            }
        }
        guard let current else { return nil }
        items = nodes
        selected = current
    }

    func matches(_ other: Self, by equal: (Node, Node) -> Bool) -> Bool {
        selected == other.selected && items.elementsEqual(other.items, by: equal)
    }

    func confirmsClose(_ current: Self, by equal: (Node, Node) -> Bool) -> Bool {
        guard items.count > 1, current.items.count == items.count - 1,
              !current.items.contains(where: { equal(items[selected], $0) }) else { return false }
        var remaining = items
        remaining.remove(at: selected)
        return remaining.elementsEqual(current.items, by: equal)
    }
}

/// Match the spoken title on this Mac only. Don't send titles back to the model or
/// treat user text as a URL, shortcut or script. Match word boundaries across punctuation.
enum TabTitle {
    static func words(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                     locale: Locale(identifier: "en_US_POSIX"))
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }.joined(separator: " ")
            .replacingOccurrences(of: "you tube", with: "youtube")
    }

    /// Prefer full titles. Within each match level, use Chrome's tab order.
    static func match(_ query: String, in titles: [String]) -> Int? {
        var name = words(query)
        guard !name.isEmpty else { return nil }
        let keys = titles.map(words)
        if let exact = keys.firstIndex(of: name) { return exact }
        if name.hasSuffix(" tab") { name.removeLast(4) }
        if name.hasPrefix("the ") { name.removeFirst(4) }
        guard !name.isEmpty else { return nil }
        return keys.firstIndex(of: name) ?? keys.firstIndex { (" " + $0 + " ").contains(" " + name + " ") }
    }
}

/// App-specific dispatch. Key codes are compiled into the app. The model can only choose
/// an exported enum value. Close Tab never posts Command-W.
enum NativeCommand: Equatable {
    case newTab, newWindow, reload, find, zoomIn, zoomOut, resetZoom, top, bottom, pageDown, pageUp
    case back, forward, icons, list, columns, nextPage, previousPage, closeTab
    case switchToTab(String)

    static func resolve(_ name: String, _ args: [String: String], for profile: AppProfile) -> NativeCommand? {
        guard DesktopTools.valid(name, args, in: profile) else { return nil }
        switch name {
        case "new_tab": return .newTab
        case "new_window": return .newWindow
        case "close_tab": return .closeTab
        case "switch_to_tab": return args["title"].map(NativeCommand.switchToTab)
        case "reload_page": return .reload
        case "show_find": return .find
        case "zoom": return args["scale"] == "in" ? .zoomIn : args["scale"] == "out" ? .zoomOut : .resetZoom
        case "scroll_edge": return args["edge"] == "top" ? .top : .bottom
        case "scroll" where profile == .chrome: return args["direction"] == "down" ? .pageDown : .pageUp
        case "browser_navigation" where profile == .finder: return args["direction"] == "back" ? .back : .forward
        case "finder_view": return args["view"] == "icons" ? .icons : args["view"] == "list" ? .list : .columns
        case "change_page": return args["direction"] == "next" ? .nextPage : .previousPage
        default: return nil
        }
    }

    var shortcut: (Int, CGEventFlags)? {
        switch self {
        case .newTab: return (kVK_ANSI_T, .maskCommand)
        case .newWindow: return (kVK_ANSI_N, .maskCommand)
        case .reload: return (kVK_ANSI_R, .maskCommand)
        case .find: return (kVK_ANSI_F, .maskCommand)
        case .zoomIn: return (kVK_ANSI_Equal, .maskCommand)
        case .zoomOut: return (kVK_ANSI_Minus, .maskCommand)
        case .resetZoom: return (kVK_ANSI_0, .maskCommand)
        case .top: return (kVK_Home, [])
        case .bottom: return (kVK_End, [])
        case .pageDown: return (kVK_PageDown, [])
        case .pageUp: return (kVK_PageUp, [])
        case .back: return (kVK_ANSI_LeftBracket, .maskCommand)
        case .forward: return (kVK_ANSI_RightBracket, .maskCommand)
        case .icons: return (kVK_ANSI_1, .maskCommand)
        case .list: return (kVK_ANSI_2, .maskCommand)
        case .columns: return (kVK_ANSI_3, .maskCommand)
        case .nextPage, .previousPage, .closeTab, .switchToTab: return nil
        }
    }

    var title: String {
        switch self {
        case .newTab: return "New tab"
        case .newWindow: return "New window"
        case .closeTab: return "Close the current Chrome tab"
        case .switchToTab(let name): return "Switch to the \(name) tab"
        case .reload: return "Reload page"
        case .find: return "Show Find"
        case .zoomIn: return "Zoom in"
        case .zoomOut: return "Zoom out"
        case .resetZoom: return "Reset zoom"
        case .top: return "Top of page"
        case .bottom: return "Bottom of page"
        case .pageDown: return "Scroll down"
        case .pageUp: return "Scroll up"
        case .back: return "Go back"
        case .forward: return "Go forward"
        case .icons: return "Icon view"
        case .list: return "List view"
        case .columns: return "Column view"
        case .nextPage: return "Next page"
        case .previousPage: return "Previous page"
        }
    }

    @MainActor func perform(in profile: AppProfile, mode: ApprovalMode, visible: @MainActor () -> Bool = { false },
                            review: @MainActor (String) async throws -> Void) async throws -> String {
        guard AppControl.frontAllowed else { throw Notice("Check App control for the front app.") }
        guard !IsSecureEventInputEnabled() else { throw Notice("Leave the secure input field and try again.") }
        guard let front = DesktopTools.frontWindow(), profile == AppProfile.current else {
            throw Notice("Bring the intended window to the front and try again.")
        }
        let app = AXUIElementCreateApplication(front.pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        func checked() throws -> AXUIElement {
            try Task.checkCancellation()
            guard DesktopTools.frontWindow() == front, AppProfile.current == profile, !IsSecureEventInputEnabled()
            else { throw Notice("The active window changed. Return to the intended window and try again.") }
            guard let window = BrowserLinks.child(app, kAXFocusedWindowAttribute),
                  BrowserLinks.attribute(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
                  let children = BrowserLinks.attribute(window, kAXChildrenAttribute) as? [AXUIElement]
            else { throw Notice("Focus a regular \(profile.rawValue) window and check App control.") }
            guard BrowserLinks.attribute(window, kAXModalAttribute) as? Bool != true,
                  !children.contains(where: { BrowserLinks.attribute($0, kAXRoleAttribute) as? String == kAXSheetRole })
            else { throw Notice("Finish or dismiss the open dialog before trying again.") }
            return window
        }
        let target = try checked()
        if case .switchToTab(let name) = self {
            guard profile == .chrome else { throw Notice("Focus the Chrome window with that tab.") }
            let before = try Self.chromeTabs(in: target, requireSibling: false)
            let index = try before.index(named: name)
            guard before.selected != index else { return "That Chrome tab is already selected." }
            if mode.needsReview() { try await review("Chrome · " + title) }
            try Task.checkCancellation()
            guard AppControl.frontAllowed, CFEqual(target, try checked()) else {
                throw Notice("Chrome lost focus. No tab was selected.")
            }
            let current = try Self.chromeTabs(in: target, requireSibling: false)
            guard before.matches(current, by: { CFEqual($0, $1) }), try current.index(named: name) == index,
                  CFEqual(target, try checked()) else { throw Notice("The Chrome tabs changed. Try again.") }
            let item = current.items[index]
            guard AXUIElementPerformAction(item, kAXPressAction as CFString) == .success else {
                throw Notice("Chrome did not accept the tab selection. Check App control.")
            }
            for attempt in 0..<6 {
                if attempt > 0 { try await Task.sleep(for: .milliseconds(35)) }
                guard CFEqual(target, try checked()) else { break }
                if ChromeTabs<AXUIElement>.isSelected(item) == true { return "Chrome · Tab selected" }
            }
            throw Notice("Could not confirm the selected Chrome tab. Check the window.")
        }
        let tabs = self == .closeTab ? try Self.chromeTabs(in: target, requireSibling: true) : nil
        let prompt = "\(profile.rawValue) · \(title)"
        if let tabs {
            guard profile == .chrome else { throw Notice("Focus the Chrome tab you want to close.") }
            try await ClosePolicy.authorize(in: profile, mode: mode, visible: visible,
                                               prompt: prompt, review: review) {
                guard AppControl.frontAllowed, CFEqual(target, try checked()),
                      tabs.matches(try Self.chromeTabs(in: target, requireSibling: true), by: { CFEqual($0, $1) })
                else { throw Notice("Chrome tabs changed. Nothing was closed.") }
            }
            // Prefer the selected tab's own control. The menu is also valid,
            // but a delayed acknowledgement must never cause a second close.
            guard let item = tabs.closeButton() ?? menuItem(in: app) else {
                throw Notice("Chrome didn’t expose a Close Tab control. Check App control and the active tab.")
            }
            guard AppControl.frontAllowed, CFEqual(target, try checked()),
                  tabs.matches(try Self.chromeTabs(in: target, requireSibling: true), by: { CFEqual($0, $1) }),
                  CFEqual(target, try checked()) else { throw Notice("The active tab changed. Nothing was closed.") }
            try Task.checkCancellation()
            AXUIElementSetMessagingTimeout(item, 0.75)
            let result = AXUIElementPerformAction(item, kAXPressAction as CFString)
            guard result == .success || result == .cannotComplete else {
                throw Notice("Chrome declined Close Tab. Check for a dialog or a protected tab.")
            }
            for delay in [35, 80, 140, 240] {
                try await Task.sleep(for: .milliseconds(delay))
                guard DesktopTools.frontWindow() == front, let window = try? checked(), CFEqual(target, window)
                else { break }
                if let after = try? Self.chromeTabs(in: window, requireSibling: false),
                   tabs.confirmsClose(after, by: { CFEqual($0, $1) }) {
                    return "Chrome · Tab closed"
                }
            }
            throw Notice("Close Tab was sent once. Check which tab is active before retrying.")
        } else if mode.needsReview() {
            try await review(prompt)
        }
        guard CFEqual(target, try checked()) else { throw Notice("The active window changed. Try again.") }
        if let (code, flags) = shortcut {
            try DesktopAction.sendShortcut(code: code, flags: flags, expected: front,
                                           avoidEditor: [.top, .bottom, .pageDown, .pageUp].contains(self))
        } else {
            guard let item = menuItem(in: app) else { throw Notice("The menu command is unavailable in this window.") }
            guard CFEqual(target, try checked()), !IsSecureEventInputEnabled(),
                  AXUIElementPerformAction(item, kAXPressAction as CFString) == .success
            else { throw Notice("The app didn’t confirm the menu command. Check the window before retrying.") }
        }
        return "\(profile.rawValue) · \(title)"
    }

    private func menuItem(in app: AXUIElement) -> AXUIElement? {
        let sections, commands: Set<String>
        switch self {
        case .closeTab:
            sections = ["File", "文件", "档案", "檔案"]
            commands = ["Close Tab", "关闭标签页", "关闭标签", "關閉分頁", "關閉標籤頁"]
        case .nextPage, .previousPage:
            sections = ["Go", "前往", "转到"]
            commands = self == .nextPage ? ["Next Page", "下一页", "下一頁"] : ["Previous Page", "上一页", "上一頁"]
        default: return nil
        }
        func children(_ el: AXUIElement) -> [AXUIElement] {
            BrowserLinks.attribute(el, kAXChildrenAttribute) as? [AXUIElement] ?? []
        }
        func title(_ el: AXUIElement) -> String { BrowserLinks.attribute(el, kAXTitleAttribute) as? String ?? "" }
        guard let menu = BrowserLinks.child(app, kAXMenuBarAttribute),
              let top = children(menu).first(where: { sections.contains(title($0)) }),
              let group = children(top).first else { return nil }
        let matches = children(group).filter {
            commands.contains(title($0)) && BrowserLinks.attribute($0, kAXEnabledAttribute) as? Bool == true
        }
        return matches.count == 1 ? matches[0] : nil
    }

    static func tabStrip<Node>(_ roots: [Node], deadline: ContinuousClock.Instant,
                               role: (Node) -> String?, children: (Node) -> [Node]?) throws -> [Node] {
        // Walk a group before the next sibling so a grouped tab at the
        // start of the strip stays ahead of ungrouped tabs that follow it.
        var nodes = Array(roots.reversed()), visited = 0, tabs = [Node]()
        while let node = nodes.popLast() {
            try Task.checkCancellation()
            visited += 1
            guard visited + nodes.count <= 512, ContinuousClock.now < deadline else { throw Notice("Could not verify the tab strip.") }
            guard let kind = role(node) else { throw Notice("The tab strip changed.") }
            if ["AXTab", kAXRadioButtonRole].contains(kind) { tabs.append(node) }
            else if [kAXScrollAreaRole, kAXGroupRole, kAXListRole, kAXSplitGroupRole].contains(kind) {
                guard let nested = children(node) else { throw Notice("Could not verify the tab group.") }
                nodes.append(contentsOf: nested.reversed())
            }
        }
        return tabs
    }

    /// A tab command cannot close the last tab. A window command can target a one-tab window.
    static func chromeTabs(in window: AXUIElement, requireSibling: Bool) throws -> ChromeTabs<AXUIElement> {
        let deadline = ContinuousClock.now + .milliseconds(500)
        var queue = [window], offset = 0
        while offset < queue.count, queue.count < 512, ContinuousClock.now < deadline {
            try Task.checkCancellation()
            let node = queue[offset]
            offset += 1
            guard let role = BrowserLinks.attribute(node, kAXRoleAttribute) as? String,
                  !["AXWebArea", kAXTextAreaRole, kAXTextFieldRole, kAXButtonRole, kAXMenuRole].contains(role),
                  let children = BrowserLinks.attribute(node, kAXChildrenAttribute) as? [AXUIElement] else { continue }
            if role == "AXTabGroup" {
                // Chrome can wrap both pinned and vertical tabs in scroll areas and
                // groups. Count only tab roles within this particular tab strip.
                let tabs = try Self.tabStrip(children, deadline: deadline, role: {
                    BrowserLinks.attribute($0, kAXRoleAttribute) as? String
                }, children: {
                    BrowserLinks.attribute($0, kAXChildrenAttribute) as? [AXUIElement]
                })
                guard let snapshot = ChromeTabs(tabs, requireSibling: false, selection: ChromeTabs<AXUIElement>.isSelected),
                      ContinuousClock.now < deadline else { throw Notice("Could not verify the active Chrome tab. Try a standard Chrome window.") }
                if requireSibling && tabs.count == 1 {
                    throw Notice("This is the last tab. Say “close the window” to close it too.")
                }
                return snapshot
            }
            if queue.count + children.count < 512 { queue += children }
        }
        throw Notice("Chrome’s tab strip is unavailable. Focus a standard Chrome window and check App control.")
    }
}

private extension ChromeTabs where Node == AXUIElement {
    func closeButton() -> AXUIElement? {
        let tab = items[selected]
        let declared = BrowserLinks.child(tab, kAXCloseButtonAttribute)
        let children = BrowserLinks.attribute(tab, kAXChildrenAttribute) as? [AXUIElement] ?? []
        let candidates = children.filter { item in
            guard BrowserLinks.attribute(item, kAXRoleAttribute) as? String == kAXButtonRole,
                  BrowserLinks.attribute(item, kAXEnabledAttribute) as? Bool == true,
                  let parent = BrowserLinks.child(item, kAXParentAttribute), CFEqual(parent, tab) else { return false }
            if let declared { return CFEqual(declared, item) }
            return BrowserLinks.attribute(item, kAXSubroleAttribute) as? String == kAXCloseButtonSubrole
        }
        return candidates.count == 1 ? candidates[0] : nil
    }

    static func isSelected(_ item: AXUIElement) -> Bool? {
        BrowserLinks.attribute(item, kAXSelectedAttribute) as? Bool ??
        BrowserLinks.attribute(item, kAXValueAttribute) as? Bool
    }

    func index(named name: String) throws -> Int {
        let deadline = ContinuousClock.now + .milliseconds(650)
        let titles: [String] = try items.map { tab in
            try Task.checkCancellation()
            guard ContinuousClock.now < deadline else { throw Notice("Reading Chrome tabs took too long. Try again.") }
            for attribute in [kAXTitleAttribute, kAXDescriptionAttribute] {
                if let text = BrowserLinks.attribute(tab, attribute) as? String, !text.isEmpty { return text }
            }
            throw Notice("Chrome did not expose a tab title. Check App control and try again.")
        }
        guard let index = TabTitle.match(name, in: titles) else {
            throw Notice("No matching tab in this Chrome window. Say part of its title.")
        }
        return index
    }
}
