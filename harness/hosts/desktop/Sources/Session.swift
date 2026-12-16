import AppKit
import OSLog
import SwiftUI

@MainActor
final class Session: ObservableObject {
    private static let actions = Logger(subsystem: "io.github.amphionteam.amphionlive.desktop", category: "Actions")
    enum Phase { case idle, connecting, live, practice }
    @Published var phase = Phase.idle {
        didSet { if (phase == .idle) != (oldValue == .idle) { resize?(expanded) } }
    }
    @Published var status = "准备就绪"
    @Published var caption = ""
    @Published var level = Float(0)
    private var closeReview = CloseReview()
    private var recentInput = RecentInput()
    var prepareBrowser: @MainActor () -> Void = {}

    func observeLevel(_ rms: Float) {
        recentInput.observe(rms)
        closeReview.observe(rms)
        // The voice service gets no pixels or visual answer. Keep the
        // local result in view until a new request, even while it narrates
        // a receipt. This meter only gates text display, never tool calls.
        if visualAnswer != nil && speechAfterResult < 4 {
            speechAfterResult = rms >= Float(164 * 8) / 32768 ? speechAfterResult + 1 : 0
        }
        let next = VoiceLevel.next(rms, after: level)
        if next != level { level = next }
    }
    struct Approval: Identifiable {
        let id = UUID()
        let text: String
    }
    @Published private(set) var pending: Approval?
    @Published var visualAnswer: String? {
        didSet { speechAfterResult = 0; hidingReceipt = false }
    }
    private var speechAfterResult = 0
    private var hidingReceipt = false

    func presentVisualAnswer(_ answer: String) {
        spoken.reset()
        caption = ""
        visualAnswer = SpokenReply.visible(answer)
        expanded = true
    }
    @Published var draft = ""
    var dragOrigin: NSPoint?
    var mouseOrigin: NSPoint?
    @Published var busy = false
    @Published private(set) var activity = ""
    @Published private(set) var openedApp: String?

    // Local status uses a fixed action vocabulary. The speech bubble still
    // receives only the model's prose. Never show its raw arguments or XML.
    func activityTitle(_ name: String, _ args: [String:String]) -> String {
        switch name {
        case "open_app":
            if let app = args["app"], ["Chrome","Safari","Calculator","Finder","Preview","TextEdit","Notes"].contains(app) {
                return tr("Opening \(app)…", "正在打开 \(app)…")
            }
        case "open_website":
            if let site = args["site"], DesktopTools.siteKey(name, args) != nil {
                return tr("Opening \(site)…", "正在打开 \(site)…")
            }
            return tr("Opening website…", "正在打开网站…")
        case "open_domain": return tr("Opening website…", "正在打开网站…")
        case "search_web": return tr("Searching…", "正在搜索…")
        case "open_link", "open_named_link": return tr("Opening link…", "正在打开链接…")
        case "open_video": return tr("Opening video…", "正在打开视频…")
        case "browser_tab", "switch_to_tab": return tr("Switching tabs…", "正在切换标签页…")
        case "new_tab": return tr("Opening a new tab…", "正在打开新标签页…")
        case "new_window": return tr("Opening a window…", "正在打开窗口…")
        case "close_tab": return tr("Closing tab…", "正在关闭标签页…")
        case "close_window": return tr("Closing window…", "正在关闭窗口…")
        case "video_playback": return tr("Checking video playback…", "正在确认视频状态…")
        case "scroll", "scroll_edge": return tr("Scrolling…", "正在滚动…")
        case "browser_navigation": return args["direction"] == "back" ? tr("Going back…", "正在返回…") : tr("Going forward…", "正在前进…")
        default: break
        }
        return tr("Working…", "正在操作…")
    }
    private var closing: Bool { busy && (route == "close_tab" || route == "close_window") }
    @Published private(set) var taskStopped = false
    var canShowStop: @MainActor () -> Bool = { false }
    // A header is a progress hint only. It carries no action, arguments or
    // approval. Keep Stop bound to the same ticket through validation.
    @Published private(set) var preparing: UUID?
    var working: Bool { busy || preparing != nil }
    var activeTask: UUID? { phase == .live ? (busy ? revision : preparing) : nil }
    private var reviewAfterStop = false
    @Published var practiceDesk = PracticeProvider()
    @Published var useFreefall = false {
        didSet {
            if useFreefall { approvalMode = .manual; vision = false }
        }
    }
    private var provider: any ActionProvider
    init(provider: (any ActionProvider)? = nil, audioInput: (any AudioInput)? = nil) {
        self.provider = provider ?? MacProvider()
        mic = audioInput ?? Microphone()
    }
    private var typed: [String] = []
    var toolNames: [String] {
        if contextID != nil, let focus { return focus.names }
        return provider.tools.compactMap { $0["name"] as? String }
    }
    var providerName: String { provider.title }
    @Published var token = ProcessInfo.processInfo.environment["AMPHION_TOKEN"] ?? ""
    @Published var port = ProcessInfo.processInfo.environment["AMPHION_PORT"] ?? "8768"
    @Published private(set) var microphone = false
    @Published private(set) var micDenied = false
    // Always start in Manual, including when using the demo launcher.
    @Published var approvalMode = ApprovalMode.manual
    @Published var practiceInstant = false
    @Published var vision = false
    var screenSharingLabel: String { tr("Screen sharing permission", "屏幕共享权限") }
    var canOfferScreenSharing: Bool { !useFreefall && VisualPlanner.configured }
    @Published var language = DesktopTools.fixedDemo || Locale.preferredLanguages.first?.hasPrefix("zh") != true ? "en" : "zh"
    @Published private(set) var actionBlocked = false
    struct Issue: Identifiable {
        enum Recovery: Equatable {
            case appControl(String), screenSharing, screenRecording
        }
        let id = UUID()
        let title: String
        let detail: String
        let recovery: Recovery?
        var bundle: String? {
            if case .appControl(let bundle) = recovery { return bundle }
            return nil
        }
    }
    @Published private(set) var lastIssue: Issue?
    @Published var showingIssue = false

    func dismissIssue() {
        showingIssue = false
        lastIssue = nil
        if actionBlocked { caption = ""; actionBlocked = false }
    }

    // Change only the preference used when creating the next task's policy.
    // The failed task has already received a result. Never replay it or use
    // this toggle as consent to capture a frame.
    func setScreenSharing(_ enabled: Bool, for issue: Issue) {
        guard phase == .live, showingIssue, lastIssue?.id == issue.id,
              issue.recovery == .screenSharing, !working, pending == nil, canOfferScreenSharing else { return }
        vision = enabled
        if actionBlocked { caption = "" }
        actionBlocked = !enabled
        status = enabled ? tr("Screen sharing enabled. Repeat your request.", "已开启屏幕共享权限，请再说一次。") : issue.detail
    }

    // Keep a local explanation even after the foreground changes or the next turn starts.
    // Never log action arguments, links, tab titles, credentials or generated text.
    func block(_ title: String, _ detail: String, tool: String? = nil, category: String, recovery: Issue.Recovery? = nil) {
        let key = tool.flatMap { (toolNames.contains($0) || $0 == "delegate") ? $0 : nil } ?? "invalid"
        Self.actions.notice("AmphionLive action declined (\(key, privacy: .public), \(category, privacy: .public))")
        lastIssue = Issue(title: title, detail: detail, recovery: recovery)
        showingIssue = phase == .live
        status = detail
        actionBlocked = true
        if phase == .live { expanded = true }
    }

    func explain(_ error: Error, tool: String) {
        if let denied = error as? ControlRequired {
            let app = AppProfile(bundle: denied.bundle).rawValue
            block(tr("Allow \(app) control", "允许控制 \(app)"),
                  tr("Auto approval can’t grant macOS access.",
                     "自动批准无法授予 macOS 控制权限。"),
                  tool: tool, category: "app-control", recovery: .appControl(denied.bundle))
        } else if error is VisualPlanner.ScreenRecordingDenied {
            block(tr("Screen recording permission", "录屏权限"),
                  tr("Allow AmphionLive in macOS Screen Recording, then try again.",
                     "请在 macOS 录屏设置中允许 AmphionLive，然后重试。"),
                  tool: tool, category: "screen-recording", recovery: .screenRecording)
        } else if tool == "delegate" && (!vision || !VisualPlanner.configured) {
            if canOfferScreenSharing {
                block(tr("Screen sharing is off", "屏幕共享未开启"),
                      tr("Turn it on below. You’ll confirm each task before sharing your screen.",
                         "可在下方开启。每次任务共享屏幕前，都需要你确认。"),
                      tool: tool, category: "visual-off", recovery: .screenSharing)
            } else {
                block(tr("Screen sharing unavailable", "屏幕共享不可用"),
                      tr("This connection has no visual assistant. Try a direct app command.",
                         "当前连接没有配置视觉助手，请尝试直接控制应用。"),
                      tool: tool, category: "visual-unavailable")
            }
        } else {
            let detail = failureMessage(error)
            let title: String
            if detail.hasPrefix("No matching tab") { title = tr("Tab not found", "未找到标签页") }
            else if detail.hasPrefix("This is the last tab") { title = tr("Last Chrome tab", "仅剩一个标签页") }
            else if tool == "open_link" || tool == "open_named_link" { title = tr("Couldn’t verify link", "无法确认链接") }
            else if tool == "open_video" || tool == "video_playback" { title = tr("Video unavailable", "无法控制视频") }
            else if tool == "switch_to_tab" { title = tr("Couldn’t switch tabs", "无法切换标签页") }
            else if tool == "close_tab" { title = tr("Couldn’t confirm tab close", "无法确认关闭标签页") }
            else if tool == "close_window" { title = tr("Couldn’t close window", "未能关闭窗口") }
            else if tool == "scroll" || tool == "scroll_edge" { title = tr("Couldn’t scroll", "未能滚动") }
            else if tool == "browser_navigation" { title = tr("Navigation failed", "无法切换页面") }
            else if tool == "open_website" || tool == "open_domain" { title = tr("Couldn’t open website", "未能打开网站") }
            else if tool == "search_web" { title = tr("Couldn’t start search", "未能搜索") }
            else if tool == "open_app" { title = tr("Couldn’t open app", "未能打开应用") }
            else if tool == "delegate" { title = tr("Screen task stopped", "屏幕任务已停止") }
            else { title = tr("Action unavailable", "无法执行操作") }
            // Only an unmatched ordinal link supports a visual fallback. Other
            // link errors (busy browser, dialogs, changed windows) stay local.
            let fallback = tool == "open_link" && (error as? BrowserLinks.LookupFailure) == .link
                && !vision && canOfferScreenSharing
            let category = (error as? BrowserLinks.LookupFailure).map { "link-\($0)" } ?? "target"
            block(title, detail, tool: tool, category: category, recovery: fallback ? .screenSharing : nil)
        }
    }
    func tr(_ en: String, _ zh: String) -> String { language == "en" ? en : zh }
    var visibleStatus: String { status == "准备就绪" ? tr("Ready", status) : status }
    @Published var hosted = false {
        didSet {
            if port == "8768" || port == "8769" { port = hosted ? "8769" : "8768" }
        }
    }
    var modelName: String { hosted ? Connection.hostedModel : Connection.model }
    @Published var step: Int?
    @Published private(set) var route: String?
    @Published private(set) var example: Int?
    private var playback: Task<Void, Never>?
    static let examples: [(String,String,[String:String])] = [
        ("Open Chrome", "open_app", ["app": "Chrome"]),
        ("Open the GitHub website", "open_website", ["site": "GitHub"]),
        ("Scroll down once", "scroll", ["direction": "down"]),
        ("Switch to the next browser tab", "browser_tab", ["direction": "next"]),
        ("Go back", "browser_navigation", ["direction": "back"])
    ]

    func playDemo(interval: Duration = .milliseconds(1800)) {
        guard phase == .practice, !busy, playback == nil, provider is PracticeProvider else { return }
        let id = sessionID
        practiceDesk = PracticeProvider()
        provider = practiceDesk
        lastAction = nil
        playback = Task {
            for (index, item) in Self.examples.enumerated() {
                guard !Task.isCancelled, sessionID == id, !busy, phase == .practice else { break }
                example = index
                simulate(item.1, item.2)
                try? await Task.sleep(for: interval)
            }
            guard sessionID == id else { return }
            example = nil
            playback = nil
        }
    }
    @Published var expanded = true { didSet { resize?(expanded) } }
    var resize: ((Bool) -> Void)?
    var ready: Bool { phase == .live || phase == .practice }

    private var sessionID = UUID()
    private var source: Connection?
    private let mic: any AudioInput
    private var recording = false
    var chime: @MainActor (Bool) -> Void = { _ in }
    private var audio: Task<Void, Never>?
    private var operation: Task<Void, Never>?
    private var revision = UUID()
    private var activeID: String?

    private struct SiteOpen {
        let id: String
        let name: String
        let args: [String:String]
        let key: String
        let window: String
    }
    var browserContext: @MainActor () -> String = DesktopTools.context
    private var opening: SiteOpen?
    @Published private var siteQueue: [SiteOpen] = []
    var queuedSites: Int { siteQueue.count }

    private var launching: AppProfile?
    private var approval: CheckedContinuation<Bool, Never>?
    private var timeout: Task<Void, Never>?
    private var received = Set<String>()
    private var lastAction: (String, TimeInterval)?
    private var spoken = SpokenReply()
    var robotLine: RobotLine {
        guard phase == .live, pending == nil else { return .quiet }
        if working { return .working }
        guard !actionBlocked, !caption.isEmpty else { return .quiet }
        return .speech(caption)
    }
    private var pointer: NSPoint?
    private var eventMonitor: Any?
    private var localMonitor: Any?
    private var lastEscape: TimeInterval = 0
    private var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }

    // Session-scoped catalog negotiation is optional. Older servers, hosted models and
    // third-party providers keep their original tool list and enforce local guards.
    private var contextID: Int?
    private var focus: AppFocus?
    private var focusTask: Task<Void, Never>?
    private var focusTimeout: Task<Void, Never>?
    private var focusMonitor: NSObjectProtocol?
    // The app label and suggestions depend on this flag, even when a Stop or
    // failure message must remain visible after the next session.updated.
    @Published private var awaitingContext = false
    private var heldAudio: [Data] = []
    var foreground: @MainActor () -> AppFocus = AppFocus.current
    var activeProfile: AppProfile? { contextID == nil || awaitingContext || focusTask != nil ? nil : focus?.profile }

    var suggestions: String {
        let example: (String, String)
        switch activeProfile {
        case .chrome: example = ("Switch to the YouTube tab · Click on the first video · Go back", "切换到 YouTube 标签页 · 点开第一个视频 · 返回上一页")
        case .safari, .browser: example = ("Search GitHub for Swift · Open the first link · Go back", "打开第一个链接 · 返回上一页 · 新建标签页")
        case .finder: example = ("Open Applications · Switch to list view", "切换到列表视图 · 返回")
        case .preview: example = ("Next page · Zoom in · Zoom out", "下一页 · 放大 · 缩小")
        case .notes, .textEdit: example = ("Scroll down · Open the find bar", "往下滚动 · 打开查找栏")
        case .calculator, .other: example = ("Open Chrome · Open Finder", "打开 Chrome · 打开访达")
        case nil: example = ("Open Chrome · Scroll down · Go back", "打开 Chrome · 向下滚动 · 返回上一页")
        }
        return language == "en" ? example.0 : example.1
    }

    private func sendControl(_ body: Message) {
        var event = body
        if let contextID { event["context_id"] = contextID }
        source?.send(event)
    }

    private func sendAudio(_ data: Data) {
        if focusTask != nil {
            // At most 200 ms of fresh mic packets from this app. Keep them in the same
            // FIFO after session.context. Never replay audio from before an app switch.
            if heldAudio.count == 10 { heldAudio.removeFirst() }
            heldAudio.append(data)
        } else {
            source?.enqueue(.data(data))
        }
    }

    func foregroundChanged(force: Bool = false) {
        guard phase == .live, contextID != nil, let current = focus else { return }
        let next = foreground()
        guard force || current != next || focusTask != nil else { return }
        focusTask?.cancel()
        focusTimeout?.cancel()
        // Launch Services can activate the requested app before its async callback.
        // A matching activation is the successful outcome of that one launch. Every
        // unrelated switch must still retire outstanding approvals and actions.
        if !force, launching == next.profile, pending == nil, let id = activeID {
            revision = UUID()
            finish(id, "done", "Application activated")
            openedApp = next.profile.rawValue
        } else {
            openedApp = nil
            cancelJob()
        }
        heldAudio.removeAll()
        recentInput = RecentInput()
        closeReview = CloseReview()
        typed.removeAll()
        lastAction = nil
        actionBlocked = false
        taskStopped = false
        caption = ""
        spoken.reset()
        route = nil
        visualAnswer = nil
        status = language == "en" ? "Switching apps…" : "正在切换应用…"
        let id = sessionID
        focusTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(140)) } catch { return }
            guard let self, self.sessionID == id, let revision = self.contextID else { return }
            guard self.foreground() == next else { self.foregroundChanged(); return }
            self.focusTask = nil
            self.focus = next
            if next.profile == .chrome { self.prepareBrowser() }
            self.contextID = revision + 1
            self.awaitingContext = true
            self.sendControl(["type": "session.context", "context_tools": next.tools])
            for data in self.heldAudio { self.source?.enqueue(.data(data)) }
            self.heldAudio.removeAll()
            self.focusTimeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(12)) } catch { return }
                guard let self, self.sessionID == id, self.awaitingContext else { return }
                self.stop(tr("App switch timed out. Please reconnect.", "应用上下文切换超时，请重新连接"))
            }
        }
    }

    private func acceptContext(_ message: Message) -> Bool {
        guard let contextID else { return true }
        if focusTask == nil, focus != foreground() { foregroundChanged() }
        guard let revision = message["context_id"] as? Int else {
            stop(tr("Missing app context. Please reconnect.", "会话上下文缺失"))
            return false
        }
        guard focusTask == nil, revision >= contextID else { return false }
        guard revision == contextID else { stop(tr("Unexpected app context. Please reconnect.", "会话上下文不匹配")); return false }
        if message["type"] as? String == "session.updated" {
            guard awaitingContext, let focus, message["tools"] as? [String] == focus.names else {
                stop(tr("Could not load actions for this app.", "当前应用的工具协商失败"))
                return false
            }
            awaitingContext = false
            focusTimeout?.cancel()
            guard !actionBlocked && !taskStopped else { return false }
            status = language == "en" ? "\(focus.profile.rawValue) · \(focus.names.count) tools" :
                "\(focus.profile.rawValue) · \(focus.names.count) 个操作"
            return false
        }
        return !awaitingContext
    }

    func practice() {
        stop()
        phase = .practice
        practiceInstant = false
        practiceDesk = PracticeProvider()
        provider = practiceDesk
        status = tr("Practice · On this card only", "离线练习 · 仅操作练习卡片")
    }

    var settings: DesktopSettings?

    func selectLanguage(_ value: String) {
        guard phase == .idle, ["zh", "en"].contains(value) else { return }
        language = value
        do { try settings?.setLanguage(value) }
        catch { status = tr("Couldn’t sync language.", "无法同步语言设置。") }
    }

    func loadRegistration() {
        guard let settings, phase == .idle else { return }
        if let choice = try? settings.language() { language = choice }
        do {
            let connection = try settings.saved() ?? settings.launcher
            hosted = connection?.model == Connection.hostedModel
            port = String(connection?.port ?? 8768)
            token = connection?.apiKey ?? ""
        } catch {
            token = ""
            status = tr("Check the private Desktop settings file.", "请检查桌面端私有连接设置文件。")
        }
    }

    func startVoice() { start(microphone: true) }
    func start(using custom: (any ActionProvider)? = nil, microphone: Bool = false) {
        stop()
        loadRegistration()
        if let custom { provider = custom }
        else if useFreefall { provider = FreefallProvider() }
        else { provider = MacProvider(fixed: DesktopTools.fixedDemo, hosted: hosted) }
        guard Connection.valid(token: token, port: Int(port)) else {
            status = tr("Register an endpoint and key in Web controls.", "请在网页控制台配置服务地址和密钥。")
            return
        }
        do {
            let connection = try Connection(token: token, port: Int(port) ?? 0)
            self.microphone = microphone
            if microphone { micDenied = false }
            source = connection
            phase = .connecting
            status = tr("Connecting to ", "正在连接 ") + modelName
            connection.onEvent = { [weak self, weak connection] event in
                guard let self, let connection, self.source === connection else { return }
                self.receive(event)
            }
            connection.onError = { [weak self, weak connection] message in
                guard let self, let connection, self.source === connection else { return }
                self.stop(self.language == "en" && message.unicodeScalars.contains(where: { $0.value >= 0x3400 }) ?
                    "Connection failed. Check the endpoint in Web controls." : message)
            }
            if !hosted, let mac = provider as? MacProvider, !mac.fixed { focus = foreground() }
            connection.start(lang: language, tools: provider.tools, model: modelName, context: focus?.tools)
        } catch { status = error.localizedDescription }
    }

    private func startAudio() {
        let id = sessionID
        audio = Task { [self] in
            guard !Task.isCancelled, id == sessionID else { return }
            if microphone {
                do {
                    try await mic.start(packet: { [weak self] data, rms in
                        guard let self, self.sessionID == id else { return }
                        self.observeLevel(rms)
                        self.sendAudio(data)
                    }, failure: { [weak self] in
                        if let self, self.sessionID == id { self.stop(self.tr("Could not read microphone audio.", "无法读取麦克风音频。")) }
                    })
                    guard id == sessionID, !Task.isCancelled else { return }
                    recording = true
                    chime(true)
                } catch MicrophoneError.permission {
                    guard id == sessionID else { return }
                    stop(tr("Allow Microphone in Settings or choose Text only.", "请在系统设置中允许麦克风，或使用仅文字。"))
                    micDenied = true
                } catch {
                    if id == sessionID { stop(error.localizedDescription) }
                }
            } else {
                // Duplex decisions still need an audio clock for typed input.
                let silence = Data(count: 640)
                while id == sessionID && !Task.isCancelled {
                    sendAudio(silence)
                    try? await Task.sleep(for: .milliseconds(20))
                }
            }
        }
    }

    @discardableResult func type(_ text: String) -> Bool {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard phase == .live, !value.isEmpty else { return false }
        guard value.count <= 1024, !value.contains("<|") else { status = tr("Input is too long or contains a reserved token.", "输入过长或含特殊标记"); return false }
        if contextID != nil && focus != foreground() && focusTask == nil { foregroundChanged() }
        guard focusTask == nil else { status = tr("Switching apps. Try again shortly.", "正在切换应用，请稍后提交"); return false }
        closeReview = CloseReview()
        visualAnswer = nil
        typed.append(value)
        recentInput.typed()
        sendControl(["type":"input.text", "role":"user", "text": value])
        status = tr("Text sent", "已提交文字")
        return true
    }

    func simulate(_ name: String, _ args: [String:String]) {
        guard phase == .practice else { return }
        receive(["type":"tool_call", "name": name, "arguments": args, "call_id": UUID().uuidString])
    }

    func receive(_ message: Message) {
        guard let kind = message["type"] as? String, phase != .idle else { return }
        if kind == "session.ready" {
            if message["context_id"] as? Int == 0, focus != nil {
                contextID = 0
            } else if message["context_id"] != nil {
                stop(tr("Unexpected initial app context.", "初始应用上下文不匹配"))
                return
            } else {
                focus = nil
            }
            guard phase == .connecting, let n = message["step"] as? Int, n > 0,
                  let names = message["tools"] as? [String],
                  message["model"] as? String == modelName, names == toolNames else {
                stop(tr("Could not verify the action list.", "工具协商失败")); return
            }
            step = n
            phase = .live
            if provider is MacProvider { prepareBrowser() }
            if observeManualInput { monitor() }
            status = microphone ? tr("Listening", "正在听") : tr("Text only · Mic off", "文字模式 · 麦克风关闭")
            startAudio()
            if contextID != nil {
                focusMonitor = NSWorkspace.shared.notificationCenter.addObserver(
                    forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
                ) { [weak self] _ in
                    Task { @MainActor in self?.foregroundChanged() }
                }
                foregroundChanged()
            }
            return
        }
        guard ready else { stop(tr("Service not ready", "服务未就绪")); return }
        guard acceptContext(message) else { return }
        switch kind {
        case "tool_call.started":
            guard source == nil || recentInput.containsInput() else { return }
            guard contextID != nil, !working else { return }
            taskStopped = false
            showingIssue = false
            visualAnswer = nil
            activity = ""
            preparing = UUID()
        case "reply.text":
            preparing = nil
            guard let delta = message["delta"] as? String else { return }
            if visualAnswer != nil {
                // Suppress the entire receipt reply once it starts. Never
                // reveal just its tail if the next utterance overlaps it.
                guard !hidingReceipt, speechAfterResult >= 4 else {
                    hidingReceipt = true
                    return
                }
                visualAnswer = nil
            }
            if spoken.finished { actionBlocked = false; taskStopped = false; showingIssue = false }
            caption = spoken.append(delta)
        case "reply.done":
            hidingReceipt = false
            preparing = nil
            closeReview = CloseReview()
            spoken.finish()
            if message["reason"] as? String == "error" { status = tr("Response interrupted", "回复生成中止") }
        case "tool_call.rejected":
            preparing = nil
            if let ticket = activeTask, closing { stopWork(ticket); return }
            // Drop a malformed tool prefix from the model history. Never revoke
            // an earlier accepted request or discard its queued website opens.
            if !busy && opening == nil && siteQueue.isEmpty && contextID != nil { foregroundChanged(force: true) }
            taskStopped = false
            if spoken.finished { caption = spoken.append("") }
            let reason = message["reason"] as? String
            if reason == "unregistered" {
                block(tr("Unavailable here", "此处不可用"),
                      tr("The requested action is unavailable in this app. Focus the right window and try again.", "当前应用不支持该操作。请切到目标窗口后重试。"), category: "unregistered")
            } else if reason == "invalid_arguments" {
                block(tr("Invalid action", "操作参数有误"),
                      tr("The target or direction was invalid. This action didn’t run. Please repeat the command.", "目标或方向无效，该操作未执行。请重复指令。"), category: "invalid-arguments")
            } else {
                block(tr("Incomplete action", "操作不完整"),
                      tr("I couldn’t read the full action. This action didn’t run. Please repeat the command.", "指令不完整，该操作未执行。请重复一次。"), category: "invalid")
            }
        case "yield":
            visualAnswer = nil
            closeReview = CloseReview()
            actionBlocked = false
            taskStopped = false
            spoken.reset()
            caption = ""
            // A speech interruption ends the spoken reply. It can also be
            // the start of "and open …". Keep validated opens and their
            // reviews alive. Explicit Stop and context changes still cancel.
            if opening != nil { return }
            cancelJob()
            status = tr("Interrupted · Pending actions cancelled", "已打断 · 已取消后续操作")
        case "tool_call":
            guard let id = message["call_id"] as? String, !id.isEmpty, id.utf8.count <= 64,
                  let name = message["name"] as? String, let args = message["arguments"] as? [String:String] else {
                stop(tr("Invalid action request", "无效的操作请求")); return
            }
            let ticket = preparing
            preparing = nil
            guard received.insert(id).inserted else { return }
            guard received.count <= 512 else { stop(tr("Please reconnect", "请重新连接")); return }
            // A connected backend cannot initiate work or show a sharing
            // prompt during idle time, even in Full access. Stop remains available.
            if source != nil, name != "stop_action", !recentInput.containsInput() {
                Self.actions.notice("AmphionLive action declined (no recent input)")
                result(id, "stopped", "")
                return
            }
            visualAnswer = nil
            dispatch(id, name, args, ticket: ticket)
        default: stop(tr("Unknown service event", "不兼容的服务事件"))
        }
    }

    private func dispatch(_ id: String, _ name: String, _ args: [String:String], ticket: UUID?) {
        if name == "stop_action" && args.isEmpty {
            actionBlocked = false
            if let ticket = activeTask { stopWork(ticket) } else { cancelJob() }
            route = "stop_action"
            status = tr("Desktop task stopped", "已停止桌面任务")
            result(id, "done", "Stopped")
            return
        }
        if let ticket = activeTask, closing {
            // A second instruction while closing invalidates the original intent.
            result(id, "stopped", "Close cancelled")
            stopWork(ticket)
            return
        }
        taskStopped = false
        var params = args
        if name == "delegate" {
            guard args.count == 2, let kind = args["kind"], ["task","interrupt","cancel"].contains(kind),
                  let text = args["text"], !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.count <= 2048 else { result(id, "failed", "Invalid delegate"); return }
            if kind != "task" { cancelJob() }
            if kind == "cancel" {
                status = tr("Task cancelled", "已取消委派")
                result(id, "stopped", "")
                return
            }
            var expandedText = text
            for (offset, paste) in typed.enumerated().reversed() {
                let marker = "[paste #\(offset + 1)]"
                if expandedText.contains(marker) {
                    guard !paste.contains("[paste #") else {
                        result(id, "failed", "Nested paste"); return
                    }
                    expandedText = expandedText.replacingOccurrences(of: marker, with: paste)
                    if expandedText.count > 2048 { result(id, "failed", "Input too long"); return }
                }
            }
            guard !expandedText.contains("[paste #"), !expandedText.contains("[image #") else {
                result(id, "failed", "Unknown reference"); return
            }
            params["text"] = expandedText
        } else if !toolNames.contains(name) || name == "stop_action" {
            if spoken.finished { caption = spoken.append("") }
            block(tr("Unavailable here", "当前应用不支持"),
                  tr("This action isn’t available for the front app. Focus its window and try again.", "未注册的操作或参数错误。请先切换到目标窗口。"), category: "unavailable")
            result(id, "failed", "Invalid tool request")
            return
        }
        var site: SiteOpen?
        if phase == .live, !useFreefall, focus?.profile.isBrowser != false,
           let key = DesktopTools.siteKey(name, args) {
            site = SiteOpen(id: id, name: name, args: args, key: key, window: browserContext())
        }
        if busy {
            guard let opening, let site, opening.window == site.window else {
                result(id, "failed", "Another operation is still active")
                return
            }
            if opening.key == site.key || siteQueue.contains(where: { $0.key == site.key }) {
                result(id, "stopped", "Repeated website")
            } else if siteQueue.count >= 3 {
                result(id, "failed", "Website queue full")
            } else {
                siteQueue.append(site)
            }
            return
        }
        let signature = site.map { "site|" + $0.key } ??
            (name + "|" + args.sorted { $0.key < $1.key }.map { $0.value }.joined(separator: "|"))
        if let prior = lastAction, prior.0 == signature, uptime - prior.1 < 1.25 {
            if spoken.finished { caption = spoken.append("") }
            block(tr("Repeated action", "重复操作"), tr("The same action just ran. Wait a moment to repeat it.", "已拦截重复操作。请稍候再试。"), tool: name, category: "repeated")
            result(id, "stopped", "")
            return
        }
        let turn = ticket ?? UUID()
        if spoken.finished { caption = spoken.append("") }
        openedApp = nil
        activity = activityTitle(name, args)
        if phase == .live {
            // Registered operation names only. Never record parameters, text or media.
            Self.actions.notice("AmphionLive action selected (\(name, privacy: .public))")
        }
        opening = site
        revision = turn; activeID = id; busy = true; actionBlocked = false; showingIssue = false
        route = name == "delegate" ? tr("delegate · Vision", "delegate · 视觉任务") : name
        status = tr("Request · ", "收到操作请求 · ") + name
        let pausedClose = phase == .live && approvalMode == .automatic && closeReview.needsReview(name)
        closeReview = CloseReview()
        let mode: ApprovalMode
        if phase == .practice {
            mode = practiceInstant || example != nil ? .automatic : .manual
        } else {
            mode = reviewAfterStop || useFreefall || pausedClose ? .manual : approvalMode
        }
        var policy = Policy(mode: mode, visual: vision, review: { [weak self] prompt in
            guard let self, self.revision == turn else { throw CancellationError() }
            let why = self.tr("I heard a pause. Please confirm the close.", "语音中有停顿，请确认是否关闭。")
            try await self.review(pausedClose ? why + "\n" + prompt : prompt)
            self.pointer = self.phase == .live ? NSEvent.mouseLocation : nil
        }, progress: { [weak self] note in
            guard let self, self.revision == turn else { return }
            self.pointer = NSEvent.mouseLocation
            self.status = note
        }, english: language == "en", willActivate: { [weak self] profile in
            guard let self, self.revision == turn else { return }
            self.launching = profile
        })
        policy.visible = { [weak self] in
            guard let self, self.activeTask == turn else { return false }
            return self.canShowStop()
        }
        let selected = provider
        operation = Task {
            do {
                try Task.checkCancellation()
                if let site, site.window != browserContext() { throw CancellationError() }
                if contextID != nil && focus != foreground() {
                    foregroundChanged()
                    return
                }
                let response = try await selected.run(name: name, arguments: params, policy: policy)
                guard revision == turn else { return }
                lastAction = (signature, uptime)
                status = response.status
                if let answer = response.answer { presentVisualAnswer(answer) }
                // Screen content and visual answers stay out of the voice model's feedback.
                finish(id, "done", name == "delegate" ? "Visual result displayed locally" : "Action dispatched")
            } catch {
                guard revision == turn else { return }
                let cancelled = error is CancellationError
                finish(id, cancelled ? "stopped" : "failed", cancelled ? "" : "Action unavailable or blocked")
                // Discard generated follow-ups to a failed action. A local failure must
                // not be replaced by a guessed explanation or a later "done" reply.
                if contextID != nil { foregroundChanged(force: true) }
                if cancelled {
                    status = tr("Cancelled", "已取消")
                    taskStopped = true
                } else {
                    explain(error, tool: name)
                }
            }
        }
    }

    private func failureMessage(_ error: Error) -> String {
        if language == "zh", let problem = error as? BrowserLinks.LookupFailure {
            switch problem {
            case .window: return "请先切到普通浏览器窗口。"
            case .busy: return "页面响应超时，请等待加载完成后重试。"
            case .incomplete: return "暂时无法读取页面控件。请点击页面后重试。"
            case .dialog: return "请先处理浏览器中的对话框。"
            case .link: return "未找到匹配的可见链接。请先滚动到该链接，或说出链接名称。"
            case .page: return "Chrome 尚未提供网页链接。请点击网页，稍等片刻后重试。"
            case .destination: return "浏览器没有提供这个链接的地址。请尝试说出链接标题。"
            case .ambiguous: return "多个链接都匹配，请多说几个标题中的词。"
            case .changed: return "确认期间页面或链接目标已改变，请核对后重试。"
            case .obscured: return "链接可能被遮挡。请移开悬浮球，或滚动到链接清晰可见的位置。"
            case .unconfirmed: return "浏览器没有确认打开链接。重试前请先检查页面是否已打开。"
            }
        }
        let detail = error.localizedDescription
        guard language == "en", detail.unicodeScalars.contains(where: { (0x3400...0x9fff).contains($0.value) }) else {
            return detail
        }
        if detail.contains("权限") || detail.contains("辅助功能") {
            return "Check App control for the front app and try again."
        }
        if detail.contains("编辑框") { return "Click the page outside the text field, then try scrolling again." }
        if detail.contains("安全输入") { return "Leave the secure input field, then try again." }
        if detail.contains("对话框") { return "Finish or dismiss the dialog first." }
        if detail.contains("键盘焦点") { return "Click inside the page so it can receive keyboard commands." }
        if detail.contains("改变") || detail.contains("已切换") || detail.contains("变化") {
            return "The active window or page changed. Bring it to the front and try again."
        }
        if detail.contains("链接") { return "Could not verify the link. Scroll it into view and try again." }
        if detail.contains("视觉") { return "This task needs visual access. Check your vision setup." }
        if detail.contains("标签页") { return "Could not verify a second tab. The window stays open." }
        if detail.contains("参数") || detail.contains("不支持") { return "This action is unavailable here." }
        return "Could not verify the action. Check the selected window."
    }

    private func review(_ prompt: String) async throws {
        try Task.checkCancellation()
        expanded = true
        let request = Approval(text: prompt)
        pending = request
        status = tr("Waiting for your approval", "等待你的确认")
        let granted = await withCheckedContinuation { continuation in
            approval = continuation
            timeout = Task {
                try? await Task.sleep(for: .seconds(30))
                if !Task.isCancelled { decide(false, id: request.id) }
            }
        }
        guard granted else { throw CancellationError() }
        try Task.checkCancellation()
    }

    var canSwitchToAuto: Bool {
        phase == .live && pending != nil && approvalMode == .manual && !useFreefall
    }

    func allowAndSwitchToAuto(id: UUID) {
        guard canSwitchToAuto, pending?.id == id else { return }
        approvalMode = .automatic
        decide(true, id: id)
    }

    func decide(_ approve: Bool, id: UUID) {
        guard pending?.id == id else { return }
        if !approve, let ticket = activeTask {
            stopWork(ticket)
            return
        }
        if approve { reviewAfterStop = false }
        resolveReview(approve)
    }

    private func resolveReview(_ approve: Bool) {
        timeout?.cancel(); timeout = nil
        let wait = approval
        approval = nil; pending = nil
        wait?.resume(returning: approve)
    }

    private func result(_ id: String, _ outcome: String, _ note: String) {
        sendControl(["type": "tool.result", "call_id": id, "status": outcome, "detail": note])
    }

    private func finish(_ id: String, _ outcome: String, _ note: String) {
        if phase == .live, let route {
            let operation = toolNames.contains(route) ? route : "delegate"
            Self.actions.notice("AmphionLive action result (\(operation, privacy: .public), \(outcome, privacy: .public))")
        }
        operation = nil; busy = false; activeID = nil; pointer = nil; launching = nil
        opening = nil
        result(id, outcome, note)
        guard !siteQueue.isEmpty else { return }
        // Finish the first receipt before starting the next request. Re-enter
        // dispatch for a fresh ticket, policy, and (in Manual) approval.
        if outcome == "done", phase == .live, siteQueue[0].window == browserContext() {
            let next = siteQueue.removeFirst()
            dispatch(next.id, next.name, next.args, ticket: nil)
            if busy { return }
        }
        for item in siteQueue { result(item.id, "stopped", "Website sequence cancelled") }
        siteQueue.removeAll()
    }

    func cancelJob() {
        preparing = nil
        revision = UUID()
        operation?.cancel()
        if pending != nil { resolveReview(false) }
        if let id = activeID { finish(id, "stopped", "") }
    }

    /// A Stop click is tied to the work the user saw. Releasing an old button
    /// cannot stop a later command. Cancel queued follow-ups as well as the local job.
    func stopWork(_ ticket: UUID) {
        guard activeTask == ticket, activeID != nil || preparing != nil else { return }
        if contextID != nil {
            foregroundChanged(force: true)
        } else {
            cancelJob()
            // Static providers cannot invalidate a buffered reply. Require a fresh
            // approval before accepting another action on the existing connection.
            reviewAfterStop = true
            spoken.reset()
            caption = ""
            visualAnswer = nil
        }
        actionBlocked = false
        taskStopped = true
        status = tr("Task stopped", "任务已停止")
    }

    func stop(_ message: String = "准备就绪") {
        sessionID = UUID()
        recentInput = RecentInput()
        if let eventMonitor { NSEvent.removeMonitor(eventMonitor); self.eventMonitor = nil }
        if let localMonitor { NSEvent.removeMonitor(localMonitor); self.localMonitor = nil }
        closeReview = CloseReview()
        if let monitor = focusMonitor { NSWorkspace.shared.notificationCenter.removeObserver(monitor) }
        focusMonitor = nil
        focusTask?.cancel(); focusTask = nil
        focusTimeout?.cancel(); focusTimeout = nil
        heldAudio.removeAll()
        focus = nil; contextID = nil; awaitingContext = false
        playback?.cancel(); playback = nil; example = nil; route = nil
        audio?.cancel(); audio = nil
        mic.stop()
        if recording { recording = false; chime(false) }
        microphone = false
        source?.close()
        source = nil
        cancelJob()
        phase = .idle; status = message; step = nil; actionBlocked = false
        showingIssue = false; lastIssue = nil; activity = ""; openedApp = nil
        taskStopped = false; reviewAfterStop = false
        caption = ""; visualAnswer = nil; draft = ""; level = 0; spoken.reset()
        lastAction = nil; received.removeAll(); typed.removeAll()
        expanded = true
    }

    /// Legacy streams cannot retire buffered actions independently. Native contextual sessions
    /// can discard a pending approval and refresh without tearing down the audio transport.
    var observeManualInput = false
    private func monitor() {
        guard phase == .live, eventMonitor == nil, localMonitor == nil else { return }
        eventMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .mouseMoved, .scrollWheel]) { [weak self] event in
            self?.takeover(event)
        }
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53 { self?.takeover(event) }
            return event
        }
    }

    private func takeover(_ event: NSEvent) {
        guard phase == .live, event.cgEvent?.getIntegerValueField(.eventSourceUserData) != DesktopAction.pointerEventTag else { return }
        handleIntervention(event.type, escape: event.type == .keyDown && event.keyCode == 53)
    }

    func handleIntervention(_ type: NSEvent.EventType, escape: Bool = false) {
        guard phase == .live else { return }
        if escape {
            if uptime - lastEscape <= 1 { stop(tr("Emergency stop · Disconnected", "紧急停止 · 已断开")); return }
            lastEscape = uptime
        }
        guard working else { return }
        if type == .mouseMoved {
            guard pending == nil, let pointer else { return }
            let now = NSEvent.mouseLocation
            guard hypot(now.x - pointer.x, now.y - pointer.y) > 6 else { return }
        }
        if let ticket = activeTask, escape || preparing != nil || closing || type == .mouseMoved {
            stopWork(ticket)
            return
        }
        // Launch Services can still be confirming a launch when the user starts
        // interacting with its window. Stop queued work, retire the old context
        // and keep the voice connection. Never replay a stale action or approval.
        let launch = ["open_app", "open_website", "open_folder", "open_domain", "search_web"].contains(route ?? "")
        if contextID != nil && (pending != nil || launch) {
            NSLog("AmphionLive: retiring active context on manual input (event %ld)", type.rawValue)
            foregroundChanged(force: focus == foreground())
            return
        }
        stop(tr("Manual control · Disconnected", "已手动接管 · 已断开"))
    }
}
