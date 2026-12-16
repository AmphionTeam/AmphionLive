import AppKit
import Carbon.HIToolbox

/// The speech service receives only the selected provider's exported schemas.
/// Implementations own local validation, approval and execution.
@MainActor
protocol ActionProvider {
    var title: String { get }
    var tools: [Message] { get }
    func run(name: String, arguments: [String: String], policy: Policy) async throws -> Outcome
}

struct Outcome {
    let status: String
    var answer: String? = nil
}

struct Policy {
    let mode: ApprovalMode
    let visual: Bool
    let review: @MainActor (String) async throws -> Void
    let progress: @MainActor (String) -> Void
    var english = false
    var visible: @MainActor () -> Bool = { false }
    var willActivate: @MainActor (AppProfile) -> Void = { _ in }

    /// Translate only the driver's built-in summary. Leave user text and targets verbatim.
    func summary(_ action: DesktopAction) -> String {
        guard english else { return action.summary }
        let text = action.summary
        for (prefix, replacement) in [("打开网页 ", "Open website · "), ("打开 ", "Open "),
                                      ("按下 ", "Press "), ("双击 ", "Double-click "), ("点击 ", "Click "),
                                      ("拖动 ", "Drag "), ("移动鼠标到 ", "Move pointer to "), ("标出位置 ", "Point to ")] {
            if text.hasPrefix(prefix) { return replacement + text.dropFirst(prefix.count) }
        }
        if action.actionName == "scroll" {
            return text.contains("向上") ? "Scroll up" : "Scroll down"
        }
        if action.actionName == "type" { return "Type the following text" }
        return text
    }
}

/// This value lives inside a single planner run. It cannot authorize the next
/// screenshot task, and a rejected request never reaches the capture code.
struct VisualConsent {
    private let automaticClicks: Bool

    @MainActor init(goal: String, destination: String, scope: VisualPlanner.Scope, policy: Policy) async throws {
        guard policy.visual else { throw Notice("Screen sharing is off.") }
        automaticClicks = policy.mode == .full && scope != .readOnly
        var text = policy.english ? "Share the main display and task with \(destination)?" :
            "将主屏截图和任务发给 \(destination)？"
        if automaticClicks {
            text += policy.english ? "\nFull access will allow clicks for this task." : "\n完全访问会自动允许本次任务中的点击。"
        }
        try Task.checkCancellation()
        try await policy.review(text + "\n" + goal)
        try Task.checkCancellation()
    }

    func needsReview(_ action: DesktopAction) -> Bool {
        !automaticClicks || !["click", "double_click"].contains(action.actionName)
    }
}

/// Adapted OpenSkydive action driver. The voice model never supplies key codes or coordinates.
struct MacProvider: ActionProvider {
    var fixed = false
    var hosted = false
    var title: String { fixed ? "OpenSkydive · Demo" : "OpenSkydive" }
    var tools: [Message] { fixed ? DesktopTools.fixedSchemas : (hosted ? DesktopTools.hostedSchemas : DesktopTools.liveSchemas) }

    func run(name: String, arguments args: [String:String], policy: Policy) async throws -> Outcome {
        let context = DesktopTools.context()
        let profile = AppProfile.current
        if !fixed && name != "delegate" {
            guard DesktopTools.valid(name, args, in: profile) else {
                throw Notice("当前应用不支持此操作，或参数无效")
            }
            if let request = WebRequest(name, args) {
                return Outcome(status: try await request.open(mode: policy.mode, review: policy.review))
            }
            if name == "open_folder", let raw = args["folder"], let folder = FinderFolder(rawValue: raw) {
                return Outcome(status: try await folder.open(mode: policy.mode, review: policy.review))
            }
            if !["open_app", "open_website"].contains(name),
               let bundle = AppControl.supported(NSWorkspace.shared.frontmostApplication?.bundleIdentifier),
               !AppControl.granted(bundle) { throw ControlRequired(bundle: bundle) }
            if name == "video_playback", let raw = args["action"], let requested = VideoPlayback(rawValue: raw) {
                let result = try await requested.perform(mode: policy.mode, english: policy.english, review: policy.review)
                return Outcome(status: result)
            }
            if name == "open_video", let position = args["position"] {
                guard let status = try await BrowserLinks.open(.video(position), mode: policy.mode, english: policy.english, review: policy.review) else {
                    throw Notice(policy.english ? "No matching video in view. Scroll to a video on YouTube, Vimeo or Bilibili and try again." :
                        "未找到可核实的视频，请在 YouTube、Vimeo 或哔哩哔哩滚动到该视频后重试。")
                }
                return Outcome(status: status)
            }
            if name == "open_named_link", let label = args["label"] {
                guard let status = try await BrowserLinks.open(.named(label), mode: policy.mode, english: policy.english, review: policy.review) else {
                    throw BrowserLinks.LookupFailure.link
                }
                return Outcome(status: status)
            }
            if let command = NativeCommand.resolve(name, args, for: profile) {
                return Outcome(status: try await command.perform(in: profile, mode: policy.mode, visible: policy.visible, review: policy.review))
            }
            if name == "open_link", let position = args["position"] {
                if let status = try await BrowserLinks.open(.ordinal(position), mode: policy.mode, english: policy.english, review: policy.review) {
                    return Outcome(status: status)
                }
                // Visual fallback is possible only before any click and after a separate review.
                guard context == DesktopTools.context() else { throw BrowserLinks.LookupFailure.window }
                guard policy.visual && VisualPlanner.configured else { throw BrowserLinks.LookupFailure.link }
            }
        }
        if !fixed && name == "close_window" {
            guard args.isEmpty else { throw Notice("关闭窗口不接受参数") }
            return Outcome(status: try await DesktopTools.closeWindow(policy: policy, profile: profile))
        }
        if name != "delegate" && name != "open_link" {
            let action: DesktopAction
            if fixed {
                guard args.isEmpty, let entry = DesktopTools.fixedActions.first(where: { $0.name == name }) else {
                    throw Notice("无效的演示指令")
                }
                action = try DesktopTools.parse(name: entry.tool, arguments: entry.args)
            } else {
                action = try DesktopTools.parse(name: name, arguments: args, native: !hosted)
            }
            let front = name == "open_website" ? NSWorkspace.shared.frontmostApplication : nil
            let browser = DesktopTools.supportsBrowser(front?.bundleIdentifier) ? front : nil
            // An unsupported request outside a browser can be misheard as a named site.
            // Ask in Auto when this would switch to the default browser.
            let ask = policy.mode.needsReview(routine: action.actionName != "open_url" || browser != nil)
            let target = name == "open_app" ? args["app"].flatMap(AppProfile.init(rawValue:)) : nil
            return Outcome(status: try await perform(action, review: ask, policy: policy,
                                                     browser: browser, activation: target, recheck: {
                if browser != nil && context != DesktopTools.context() {
                    throw Notice("The browser window changed. Cancelled.")
                }
            }))
        }
        guard policy.visual && VisualPlanner.configured else {
            throw Notice("此任务需要视觉模型，当前未开启看屏")
        }
        let goal: String
        let scope: VisualPlanner.Scope
        if name == "open_link" {
            guard !fixed, args.count == 1, let position = args["position"],
                  DesktopTools.linkPositions.contains(position),
                  DesktopTools.supportsBrowser(NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
            else { throw Notice("请先切换到受支持的浏览器并检查链接位置") }
            goal = "Open the \(position) link."
            scope = .link
        } else {
            guard let text = args["text"] else { throw Notice("缺少任务描述") }
            goal = text
            scope = .delegated(text)
        }
        let consent = try await VisualConsent(goal: goal, destination: VisualPlanner.destination,
                                              scope: scope, policy: policy)
        guard context == DesktopTools.context() else { throw Notice("前台窗口已改变") }
        let answer = try await VisualPlanner.run(goal: goal, scope: scope, status: policy.progress) { action, recheck in
            try await perform(action, review: consent.needsReview(action), policy: policy,
                              linkOnly: scope == .link, recheck: recheck)
        }
        return Outcome(status: policy.english ? "Check the visual result" : "视觉任务已返回 · 请核对结果", answer: answer)
    }

    private func perform(_ action: DesktopAction, review required: Bool, policy: Policy,
                         browser: NSRunningApplication? = nil, activation: AppProfile? = nil, linkOnly: Bool = false,
                         recheck: @escaping VisualPlanner.Recheck) async throws -> String {
        let resolved = try await action.resolvingTarget()
        if linkOnly {
            guard resolved.isResolvedLink,
                  DesktopTools.supportsBrowser(NSWorkspace.shared.frontmostApplication?.bundleIdentifier) else {
                throw Notice("目标不是已验证的浏览器链接")
            }
        }
        try Task.checkCancellation()
        if required {
            let extra = (resolved.reviewText ?? resolved.requestedLabel).map { "\n" + $0 } ?? ""
            try await policy.review(policy.summary(resolved) + extra)
        }
        try Task.checkCancellation()
        try await recheck()
        try Task.checkCancellation()
        try resolved.verifyTarget()
        // Keep an explicit "open Chrome, open GitHub" sequence in Chrome.
        // The upstream driver handles default-browser selection for other apps.
        if let browser {
            let workspace = NSWorkspace.shared
            guard resolved.actionName == "open_url", let raw = resolved.reviewText,
                  let url = DesktopAction.webURL(raw), let location = browser.bundleURL,
                  !browser.isTerminated, workspace.frontmostApplication == browser
            else { throw Notice("浏览器已改变，未打开网页") }
            _ = try await workspace.open([url], withApplicationAt: location, configuration: .init())
            return policy.english ? "Requested · \(policy.summary(resolved))" : "已向当前浏览器请求\(resolved.summary)"
        }
        if let activation { policy.willActivate(activation) }
        let result = try await resolved.perform()
        return policy.english ? "Requested · \(policy.summary(resolved))" : result
    }
}

private extension DesktopTools {
    /// Closing a window is intentionally outside the generic hotkey and vision APIs.
    /// Keep the same AX object and Window Server identity across the user's review.
    @MainActor static func closeWindow(policy: Policy, profile: AppProfile) async throws -> String {
        let english = policy.english
        func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
            return value
        }
        func child(_ element: AXUIElement, _ name: String) -> AXUIElement? {
            guard let value = attr(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
            return (value as! AXUIElement)
        }
        guard let front = frontWindow(), let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier == front.pid, AppProfile(bundle: app.bundleIdentifier) == profile,
              profile.isBrowser || profile == .finder,
              let name = app.localizedName, AppControl.frontAllowed, !IsSecureEventInputEnabled()
        else { throw Notice(english ? "Focus a browser or Finder window and try again." : "请先切到浏览器或访达窗口。") }
        let target = AXUIElementCreateApplication(front.pid)
        AXUIElementSetMessagingTimeout(target, 0.25)
        func focused() -> AXUIElement? {
            guard !app.isTerminated, !IsSecureEventInputEnabled(), frontWindow() == front,
                  let window = child(target, kAXFocusedWindowAttribute),
                  attr(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
                  (attr(window, kAXModalAttribute) as? Bool) != true,
                  let children = attr(window, kAXChildrenAttribute) as? [AXUIElement],
                  !children.contains(where: { attr($0, kAXRoleAttribute) as? String == kAXSheetRole })
            else { return nil }
            return window
        }
        guard let window = focused(), let button = child(window, kAXCloseButtonAttribute),
              attr(button, kAXEnabledAttribute) as? Bool == true else {
            throw Notice(english ? "Focus a normal window and finish any open dialog first." : "请先关闭对话框，切到普通窗口。")
        }
        // Only the system close button on a standard window. Never send
        // Command-W, quit Finder, touch files, or confirm a follow-up sheet.
        func folder(_ window: AXUIElement) -> URL? {
            guard profile == .finder, let raw = attr(window, kAXDocumentAttribute) as? String,
                  let url = URL(string: raw), url.isFileURL else { return nil }
            return url
        }
        let location = folder(window)
        let checkTabs = profile == .chrome
        let tabs = checkTabs ? try NativeCommand.chromeTabs(in: window, requireSibling: false) : nil
        let prompt = profile == .finder
            ? (english ? "Close this Finder window and its tabs?" : "关闭当前访达窗口及其中的标签页？")
            : (english ? "Close this \(name) window and all of its tabs?\nYou handle any save or leave prompts." :
               "关闭当前 \(name) 窗口及其中所有标签页？\n不会确认后续的保存或离开提示。")
        func verify() throws {
            try Task.checkCancellation()
            guard AppControl.frontAllowed, let current = focused(), CFEqual(current, window),
                  let checked = child(current, kAXCloseButtonAttribute), CFEqual(checked, button),
                  attr(checked, kAXEnabledAttribute) as? Bool == true, frontWindow() == front, folder(current) == location
            else { throw Notice("窗口已改变，未关闭") }
            if let tabs {
                guard tabs.matches(try NativeCommand.chromeTabs(in: current, requireSibling: false),
                                   by: { CFEqual($0, $1) }) else { throw Notice("Chrome tabs changed. Nothing was closed.") }
            }
        }
        try await ClosePolicy.authorize(in: profile, mode: policy.mode, visible: policy.visible,
                                        prompt: prompt, finderFolder: location != nil, review: policy.review, recheck: verify)
        try Task.checkCancellation()
        guard frontWindow() == front, !IsSecureEventInputEnabled() else { throw Notice("窗口已改变，未关闭") }
        guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
            throw Notice("浏览器没有接受关闭请求")
        }
        return english ? "Close requested · Check \(name)" : "已请求关闭 \(name) 窗口，请检查浏览器提示"
    }
}

/// Only narrow, deterministic operations. No agent prompt or open command channel.
struct FreefallProvider: ActionProvider {
    let title = "Freefall MCP"
    var tools: [Message] { Freefall.schemas }
    func run(name: String, arguments: [String:String], policy: Policy) async throws -> Outcome {
        let description = try Freefall.summary(name, arguments)
        let context = DesktopTools.context()
        try await policy.review("Freefall · \(description)\n将按 Freefall 当前的目标和授权模式执行")
        try Task.checkCancellation()
        guard context == DesktopTools.context() else { throw Notice("窗口已变化，未派发") }
        return Outcome(status: try await Freefall.perform(name, arguments))
    }
}

@MainActor
final class PracticeProvider: ActionProvider {
    let title = "练习"
    var tools: [Message] { DesktopTools.schemas }
    private(set) var tab = 1
    private(set) var page = 1
    private(set) var destination = "Safari"
    private(set) var site = ""
    func run(name: String, arguments: [String:String], policy: Policy) async throws -> Outcome {
        let action = try DesktopTools.parse(name: name, arguments: arguments)
        let description = policy.english ? policy.summary(action) : name == "scroll" ? (arguments["direction"] == "down" ? "向下滚动" : "向上滚动") : action.summary
        if policy.mode.needsReview() { try await policy.review((policy.english ? "Practice · " : "练习 · ") + description) }
        try Task.checkCancellation()
        switch name {
        case "browser_tab": tab = 1 + ((tab - 1 + (arguments["direction"] == "next" ? 1 : 2)) % 3)
        case "scroll": page = min(9, max(1, page + (arguments["direction"] == "down" ? 1 : -1)))
        case "browser_navigation": page = arguments["direction"] == "back" ? 1 : 2
        case "open_app":
            destination = arguments["app"] ?? ""
            site = ""
            page = 1
        case "open_website":
            if !["Chrome", "Safari"].contains(destination) { destination = "Safari" }
            site = arguments["site"] ?? ""
            page = 1
        default: throw Notice("未注册的练习操作")
        }
        return Outcome(status: (policy.english ? "Practice · " : "练习完成 · ") + description)
    }
}
