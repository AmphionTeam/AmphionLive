import AppKit
import SwiftUI

private let blue = Color(red: 0.40, green: 0.72, blue: 1.00)
private let gray = Color(red: 0.67, green: 0.71, blue: 0.78)
private let surface = Color(red: 0.085, green: 0.102, blue: 0.14)
private let ink = Color(red: 0.025, green: 0.065, blue: 0.14)

struct Avatar: View {
    let strength: CGFloat
    let waiting: Bool
    let active: Bool
    var listening = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var pulse: CGFloat { listening && !reduceMotion ? min(1, max(0, strength)) : 0 }
    var body: some View {
        let live = listening && !reduceMotion
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !live)) { clock in
            let breath = 0.018 * sin(clock.date.timeIntervalSinceReferenceDate * 2.4)
            face.scaleEffect(live ? 0.91 + 0.14 * pulse + breath : 1)
        }
    }

    private var face: some View {
        let glow = waiting ? Color.orange : blue
        return ZStack {
            Circle().fill(AngularGradient(colors: [glow, Color(red: 0.67, green: 0.84, blue: 1), .blue, .indigo, glow], center: .center))
            Circle().fill(RadialGradient(colors: [Color(red: 0.055, green: 0.19, blue: 0.38), ink, .black],
                                         center: .topLeading, startRadius: 2, endRadius: 80))
                .padding(3.2 + pulse * 1.6)
            Circle().trim(from: 0.56, to: 0.76)
                .stroke(.white.opacity(0.54), style: StrokeStyle(lineWidth: 1.6, lineCap: .round)).padding(5)
            HStack(spacing: 9) {
                ForEach(0..<2, id: \.self) { _ in
                    Capsule().fill(glow).frame(width: 6.5, height: waiting ? 7 : (active ? 18 : 14) + pulse * 4)
                        .shadow(color: glow.opacity(0.65), radius: 5)
                }
            }
        }
        .frame(width: 58, height: 58)
        .shadow(color: .black.opacity(0.32), radius: 4, y: 3)
        .shadow(color: blue.opacity(0.35 * pulse), radius: 4 + 3 * pulse)
    }
}

/// The tail always points to the robot. Status, approvals and execution details
/// live outside the speech surface, so tool payloads cannot become dialogue.
private struct BubbleTail: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 0, y: rect.minY))
        p.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.maxY - 1),
                       control: CGPoint(x: rect.minX + 3, y: rect.maxY - 4))
        p.addQuadCurve(to: CGPoint(x: rect.minX, y: rect.maxY - 2),
                       control: CGPoint(x: rect.midX, y: rect.maxY + 2))
        p.closeSubpath()
        return p
    }
}

private struct RobotBubble: View {
    let line: RobotLine
    let working: String
    private let fill = Color(red: 0.075, green: 0.155, blue: 0.285)
    var body: some View {
        HStack(spacing: 8) {
            if case .working = line {
                ProgressView().controlSize(.small).tint(blue)
                Text(verbatim: working).foregroundStyle(blue)
            } else if case .speech(let words) = line {
                let reply = Text(verbatim: words).lineSpacing(1.5).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                ViewThatFits(in: .vertical) {
                    reply
                    // Scroll the latest lines into view instead of dropping words from the middle.
                    ScrollView(.vertical, showsIndicators: false) { reply }
                        .defaultScrollAnchor(.bottom).id(words)
                        .frame(height: 74).allowsHitTesting(false)
                }
            }
        }
        .font(.system(size: 14, weight: .medium, design: .rounded))
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(fill, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
        .overlay(alignment: .bottomTrailing) {
            BubbleTail().fill(fill).frame(width: 13, height: 15).offset(x: 7, y: -7)
        }
        .shadow(color: .black.opacity(0.18), radius: 5, y: 2)
        .accessibilityElement(children: .combine)
    }
}

struct Orb: View {
    @ObservedObject var session: Session
    var panel: () -> NSWindow? = { nil }
    var showPortal: () -> Void = {}

    static let setupHeight: CGFloat = Freefall.configured ? 366 : 340
    static func panelSize(expanded: Bool, idle: Bool) -> NSSize {
        if !expanded { return idle ? NSSize(width: 72, height: 80) : NSSize(width: 370, height: 120) }
        return NSSize(width: 370, height: idle ? setupHeight + 88 : 478)
    }

    private func tr(_ en: String, _ zh: String) -> String { session.tr(en, zh) }

    private func name(_ mode: ApprovalMode) -> String {
        switch mode {
        case .manual: return tr("Manual approval", "手动批准")
        case .automatic: return tr("Auto approval", "自动批准")
        case .full: return tr("Full access", "完全访问")
        }
    }

    private var explanation: String {
        if session.useFreefall {
            return tr("Review each launch and check the Freefall target.", "使用 Freefall 时，每次打开应用都要确认。")
        }
        switch session.approvalMode {
        case .manual: return tr("Review each action before it runs.", "每次操作前都需要你的批准。")
        case .automatic: return tr("Verified Chrome and Finder windows close immediately.", "核实后立即关闭 Chrome 或访达窗口。")
        case .full: return tr("Actions run immediately. Shared tasks can click.", "原生操作立即执行。允许看屏后，本次任务可自动点击。")
        }
    }

    private var approvalSelector: some View {
        let warning = Color(red: 1, green: 0.75, blue: 0.38)
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(tr("Approval mode", "批准模式")).font(.system(size: 12, weight: .semibold))
                Spacer()
                Label(tr("Full access not recommended", "不建议使用完全访问"), systemImage: "exclamationmark.triangle")
                    .foregroundStyle(warning).font(.system(size: 11, weight: .medium))
            }
            HStack(spacing: 2) {
                ForEach(ApprovalMode.allCases, id: \.self) { mode in
                    let chosen = mode == session.approvalMode
                    let accent = mode == .full ? warning : blue
                    Button { session.approvalMode = mode } label: {
                        Text(name(mode)).font(.system(size: 11.5, weight: .semibold))
                            .lineLimit(1).minimumScaleFactor(0.86)
                            .foregroundStyle(chosen ? ink : (mode == .full ? warning : .white))
                            .padding(.horizontal, 5).frame(maxWidth: .infinity).frame(height: 28)
                            .background(chosen ? accent : Color.clear, in: RoundedRectangle(cornerRadius: 7))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
                }
            }.padding(3).background(.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                .disabled(session.useFreefall)
            Text(explanation).font(.system(size: 11))
                .foregroundStyle(session.approvalMode == .full ? warning : gray)
                .lineLimit(1).minimumScaleFactor(0.88)
        }
    }

    private var avatar: some View {
        Avatar(strength: CGFloat(session.level), waiting: session.pending != nil, active: session.ready,
               listening: session.phase == .live && session.microphone)
            .contentShape(Circle())
            .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
                .onChanged { _ in
                    guard let window = panel() else { return }
                    if session.dragOrigin == nil {
                        session.dragOrigin = window.frame.origin
                        session.mouseOrigin = NSEvent.mouseLocation
                    }
                    guard let from = session.dragOrigin, let mouse = session.mouseOrigin else { return }
                    let point = NSEvent.mouseLocation
                    window.setFrameOrigin(NSPoint(x: from.x + point.x - mouse.x, y: from.y + point.y - mouse.y))
                }
                .onEnded { value in
                    session.dragOrigin = nil
                    session.mouseOrigin = nil
                    if hypot(value.translation.width, value.translation.height) < 4 {
                        session.expanded.toggle()
                    }
                    session.resize?(session.expanded)
                })
            .accessibilityElement()
            .accessibilityLabel(tr("AmphionLive orb", "AmphionLive 悬浮球"))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { session.expanded.toggle() }
            .help(tr("Drag to move. Click to expand or collapse.", "拖动悬浮球，点按展开或收起"))
    }

    private func icon(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 26, height: 26)
                .background(.white.opacity(0.07), in: Circle())
        }.buttonStyle(.plain).foregroundStyle(gray).help(label).accessibilityLabel(label)
    }

    private var header: some View {
        HStack(spacing: 7) {
            VStack(alignment: .leading, spacing: 3) {
                Text("AmphionLive").font(.system(size: 17, weight: .bold, design: .rounded))
                if session.phase == .live, let step = session.step {
                    Text((session.hosted ? Connection.hostedModel : Connection.shortModel) + " · \(step)")
                        .font(.system(size: 10, weight: .medium)).foregroundStyle(gray)
                        .lineLimit(1).minimumScaleFactor(0.85)
                } else {
                    Text("DESKTOP").tracking(1.6).font(.system(size: 9, weight: .semibold)).foregroundStyle(gray)
                }
            }
            Spacer(minLength: 2)
            if session.phase == .live {
                Text(name(session.approvalMode)).font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(session.approvalMode == .full ? Color.orange : blue)
                    .lineLimit(1).padding(.horizontal, 8).padding(.vertical, 4)
                    .background(.white.opacity(0.07), in: Capsule())
            }
            icon("minus", tr("Collapse", "收起")) { session.expanded = false }
            icon("power", tr("Quit", "退出")) { session.stop(); NSApplication.shared.terminate(nil) }
        }
    }

    private func option(_ label: String, _ symbol: String, _ value: Binding<Bool>) -> some View {
        Toggle(isOn: value) {
            HStack(spacing: 8) {
                Image(systemName: symbol).foregroundStyle(gray).frame(width: 18)
                Text(label).font(.system(size: 13, weight: .medium))
                Spacer()
            }
        }.toggleStyle(.switch).controlSize(.small).tint(blue)
    }

    private var setup: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                if session.micDenied {
                    Button(tr("Microphone settings", "麦克风权限设置")) {
                        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") {
                            NSWorkspace.shared.open(url)
                        }
                    }.buttonStyle(.plain).foregroundStyle(.orange)
                } else {
                    let configured = Connection.valid(token: session.token, port: Int(session.port))
                    Circle().fill(configured ? blue : Color.orange).frame(width: 7, height: 7)
                    Text(configured ? tr("Ready to start", "可以开始") : tr("Set up in Web controls", "请先在网页控制台设置"))
                        .foregroundStyle(configured ? gray : Color.orange).font(.system(size: 12, weight: .medium))
                }
                Spacer()
                Picker(tr("Language", "语言"), selection: Binding(get: { session.language }, set: session.selectLanguage)) {
                    Text("中文").tag("zh")
                    Text("EN").tag("en")
                }.labelsHidden().frame(width: 65)
            }
            if Freefall.configured {
                option(tr("Freefall MCP · Review each action", "使用 Freefall MCP · 每次确认"), "macwindow", $session.useFreefall)
            }
            if !session.useFreefall {
                option(session.screenSharingLabel, "viewfinder", $session.vision)
                    .disabled(!session.canOfferScreenSharing)
                    .help(session.canOfferScreenSharing ?
                          tr("You’ll confirm each task before sharing your screen.", "每次任务共享屏幕前，都需要你确认。") :
                          tr("Configure a vision model to use screen sharing.", "请先配置视觉模型。"))
            }
            if session.vision || session.hosted {
                Text(session.vision ? VisualPlanner.destination : tr("Voice and text go to the hosted service.", "语音和文字会发送到已配置的托管服务。"))
                    .font(.system(size: 11)).foregroundStyle(gray).lineLimit(1).truncationMode(.middle)
            }
            approvalSelector
            Spacer(minLength: 0)
            HStack {
                Button {
                    PermissionGuide.shared.show(parent: panel(), chinese: session.language == "zh")
                } label: { controlLabel }
                .help("Accessibility · " + ControlPane().name)
                Spacer()
                Button(action: showPortal) {
                    Label(tr("Web controls", "网页控制台"), systemImage: "arrow.up.right.square")
                }.foregroundStyle(blue).help(tr("Voice model, endpoint and offline practice", "语音模型、服务地址和离线练习"))
            }.foregroundStyle(gray).buttonStyle(.plain).font(.system(size: 12, weight: .medium))
            HStack(spacing: 8) {
                Button { session.start() } label: {
                    Text(tr("Text only", "仅文字")).font(.system(size: 13, weight: .medium))
                        .frame(width: 102, height: 38)
                        .background(.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 11))
                }.buttonStyle(.plain)
                mainButton(tr("Start voice", "开始语音"), symbol: "mic.fill") { session.startVoice() }
                    .help(tr("Connect with the microphone on", "连接并开启麦克风"))
            }
        }
    }

    private func mainButton(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol).frame(maxWidth: .infinity).frame(height: 38)
                .font(.system(size: 13, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.86).foregroundStyle(ink)
                .background(blue, in: RoundedRectangle(cornerRadius: 11))
        }.buttonStyle(.plain)
    }

    private var practice: some View {
        let desk = session.practiceDesk
        let step = session.example
        let title = step.map { "“" + Session.examples[$0].0 + "”" } ?? "Desktop demo"
        return VStack(spacing: 10) {
            HStack {
                Text(title).font(.system(size: 15, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
                Spacer()
                Text(step.map { "\($0 + 1) / 5" } ?? "OFFLINE").monospacedDigit()
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(blue)
            }
            VStack(spacing: 9) {
                HStack(spacing: 5) {
                    ForEach(1...3, id: \.self) { i in
                        Text(i == 1 ? (desk.site.isEmpty ? "New tab" : desk.site) : (i == 2 ? "Docs" : "News")).frame(maxWidth: .infinity)
                            .padding(.vertical, 5).foregroundStyle(i == desk.tab ? ink : gray)
                            .background(i == desk.tab ? blue : .white.opacity(0.08), in: Capsule())
                    }
                }.font(.system(size: 11, weight: .medium))
                HStack {
                    Image(systemName: "globe").foregroundStyle(blue)
                    Text(desk.destination)
                    Image(systemName: "chevron.right").foregroundStyle(gray).font(.caption)
                    Text(desk.tab == 2 ? (desk.page == 1 ? "Overview" : "Reference") : (desk.site.isEmpty ? "Home" : desk.site))
                    Spacer()
                    Text("Page \(desk.page)").monospacedDigit().foregroundStyle(gray)
                }.font(.system(size: 13, weight: .medium))
                GeometryReader { geo in
                    Capsule().fill(.white.opacity(0.1)).overlay(alignment: .leading) {
                        Capsule().fill(blue).frame(width: geo.size.width * CGFloat(desk.page) / 9)
                    }
                }.frame(height: 4)
            }.padding(11).background(.white.opacity(0.055), in: RoundedRectangle(cornerRadius: 14))
            .animation(.easeInOut(duration: 0.22), value: desk.page)
            if step == nil {
                mainButton(tr("Play the 5-step demo", "播放英文演示 · 5 步"), symbol: "play.fill") { session.playDemo() }
                    .disabled(session.busy)
                HStack {
                    Button(tr("Scroll", "下滚")) { session.simulate("scroll", ["direction":"down"]) }
                    Button(tr("Next tab", "切页")) { session.simulate("browser_tab", ["direction":"next"]) }
                    Button(tr("Back", "返回")) { session.simulate("browser_navigation", ["direction":"back"]) }
                    Spacer()
                    Toggle(tr("Instant", "免确认"), isOn: $session.practiceInstant).toggleStyle(.switch).controlSize(.small).tint(blue).fixedSize()
                }.buttonStyle(.bordered).font(.system(size: 12))
            } else {
                Label(tr("Playing demo", "演示中"), systemImage: "arrow.turn.down.right")
                    .font(.system(size: 14, design: .monospaced)).foregroundStyle(blue)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Text(tr("This practice stays in the card. Your mic stays off.", "模拟操作仅改变卡片，不开麦、不截屏、不操作电脑。"))
                .font(.system(size: 11)).foregroundStyle(gray).frame(maxWidth: .infinity, alignment: .leading)
            Spacer(minLength: 0)
        }
    }

    private var controlLabel: some View {
        HStack(spacing: 4) {
            Text(tr("App control", "控制权限"))
            Image(systemName: "arrow.up.right.square").accessibilityHidden(true)
        }
        .foregroundStyle(blue)
        .lineLimit(1)
        .fixedSize()
        .accessibilityLabel(tr("App control", "控制权限"))
    }

    private func control(_ requested: String? = nil) {
        PermissionGuide.shared.show(parent: session.phase == .live ? nil : panel(),
                                     chinese: session.language == "zh", requested: requested)
    }

    @ViewBuilder private var conversation: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Label(session.activeProfile?.rawValue ?? "AmphionLive", systemImage: "macwindow")
                    .lineLimit(1)
                Spacer()
                if session.lastIssue != nil && !session.showingIssue {
                    Button(tr("Last issue", "上次问题")) { session.showingIssue = true }
                        .buttonStyle(.plain).foregroundStyle(.orange)
                }
                Button { control(session.lastIssue?.bundle) } label: { controlLabel }
                    .buttonStyle(.plain).foregroundStyle(blue).disabled(session.working)
                Label(session.microphone ? tr("Mic on", "麦克风开启") : tr("Text only", "仅文字"),
                      systemImage: session.microphone ? "mic.fill" : "mic.slash")
                    .foregroundStyle(blue)
            }.font(.caption).foregroundStyle(gray)
            ScrollView {
                VStack(alignment: .leading, spacing: 9) {
                    if let issue = session.lastIssue, session.showingIssue {
                        let enabled = issue.recovery == .screenSharing && session.vision
                        HStack {
                            Label(enabled ? tr("Screen sharing enabled", "屏幕共享权限已开启") : issue.title,
                                  systemImage: enabled ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                                .font(.headline).foregroundStyle(enabled ? blue : Color.orange)
                            Spacer()
                            icon("xmark", tr("Dismiss", "关闭")) { session.dismissIssue() }
                        }
                        Text(verbatim: enabled ?
                             tr("Repeat your request. You’ll confirm before anything is shared.",
                                "请再说一次。共享屏幕前仍需你确认。") : issue.detail)
                            .font(.system(size: 13)).lineSpacing(2).textSelection(.enabled)
                        switch issue.recovery {
                        case .appControl(let target):
                            mainButton(tr("Open App control", "设置控制权限"), symbol: "arrow.up.right.square") { control(target) }
                        case .screenSharing:
                            option(session.screenSharingLabel, "viewfinder", Binding(
                                get: { session.vision },
                                set: { session.setScreenSharing($0, for: issue) }
                            ))
                            .disabled(session.working || !session.canOfferScreenSharing)
                            .padding(10).background(blue.opacity(0.10), in: RoundedRectangle(cornerRadius: 10))
                        case .screenRecording:
                            mainButton(tr("Open Screen Recording settings", "打开录屏设置"), symbol: "arrow.up.right.square") {
                                if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                                    NSWorkspace.shared.open(url)
                                }
                            }
                        case nil:
                            EmptyView()
                        }
                    } else if session.working {
                        HStack(spacing: 10) {
                            ProgressView().controlSize(.small)
                            Text(verbatim: session.activity.isEmpty ? tr("Working…", "正在操作…") : session.activity)
                                .font(.system(size: 16, weight: .semibold))
                            queueLabel
                        }.padding(.vertical, 12).foregroundStyle(blue)
                    } else if let answer = session.visualAnswer {
                        Label(tr("Screen result", "看屏结果"), systemImage: "rectangle.viewfinder")
                            .font(.system(size: 13, weight: .semibold)).foregroundStyle(blue)
                        Text(verbatim: answer).font(.system(size: 16)).lineSpacing(4)
                            .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    } else if case .speech(let words) = session.robotLine {
                        Text(verbatim: words).font(.system(size: 15)).lineSpacing(4)
                            .textSelection(.enabled)
                    } else {
                        HStack {
                            Text(tr("Try saying", "试着说")).font(.caption).foregroundStyle(gray)
                            Spacer()
                            if let app = session.openedApp {
                                Label(tr("Opened \(app)", "已打开 \(app)"), systemImage: "checkmark.circle")
                                    .font(.caption).foregroundStyle(blue)
                            }
                        }
                        ForEach(session.suggestions.components(separatedBy: " · "), id: \.self) { suggestion in
                            Button { session.draft = suggestion } label: {
                                HStack {
                                    Text(verbatim: suggestion).lineLimit(1).minimumScaleFactor(0.8)
                                    Spacer()
                                    Image(systemName: "arrow.down.left").font(.caption).foregroundStyle(blue)
                                }.font(.system(size: 13, weight: .medium))
                                    .padding(.horizontal, 10).padding(.vertical, 6)
                                    .background(.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 9))
                            }.buttonStyle(.plain)
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack {
                TextField(tr("Type a command", "输入指令"), text: $session.draft).textFieldStyle(.plain).onSubmit(send)
                icon("arrow.up", tr("Send", "发送"), send)
            }.padding(9).background(.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private func send() {
        if session.type(session.draft) { session.draft = "" }
    }

    @ViewBuilder private var queueLabel: some View {
        if session.queuedSites > 0 {
            Text(tr("\(session.queuedSites) queued", "等待 \(session.queuedSites) 项"))
                .font(.system(size: 12, weight: .medium)).foregroundStyle(blue)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(blue.opacity(0.10), in: Capsule())
        }
    }

    private func decision(_ prompt: Session.Approval) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(session.phase == .practice ? tr("Practice action", "模拟操作") : tr("Review this action", "请核对操作和目标"), systemImage: "hand.raised.fill")
                    .foregroundStyle(.orange).font(.headline)
                Spacer()
                queueLabel
            }
            ScrollView {
                Text(verbatim: prompt.text).font(.system(size: 15)).lineSpacing(4).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if session.canSwitchToAuto {
                Button { session.allowAndSwitchToAuto(id: prompt.id) } label: {
                    Label(tr("Allow & switch to Auto", "允许并切换到自动批准"), systemImage: "checkmark.circle")
                        .font(.system(size: 13, weight: .semibold)).foregroundStyle(blue)
                        .frame(maxWidth: .infinity).frame(height: 34)
                        .background(blue.opacity(0.11), in: RoundedRectangle(cornerRadius: 10))
                }.buttonStyle(.plain)
                    .help(tr("Approve this request and automatically allow routine actions going forward.", "允许本次请求，后续常规操作将自动执行。"))
            }
            HStack(spacing: 15) {
                Button(tr("Decline", "拒绝")) { session.decide(false, id: prompt.id) }.frame(minWidth: 65)
                mainButton(tr("Allow once", "允许一次"), symbol: "checkmark") { session.decide(true, id: prompt.id) }
            }
        }
    }

    private func stopTask(_ ticket: UUID) -> some View {
        Button { session.stopWork(ticket) } label: {
            HStack(spacing: 6) {
                Image(systemName: "stop.fill").font(.system(size: 11, weight: .bold))
                Text(tr("Stop", "停止")).font(.system(size: 14, weight: .bold, design: .rounded))
            }.foregroundStyle(.white).padding(.horizontal, 13).frame(height: 36)
                .background(Color(red: 0.78, green: 0.15, blue: 0.22), in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain).fixedSize()
        // Cancel on mouse-down, even if the user releases after the deadline.
        // The action above also handles keyboard and accessibility activation.
        .simultaneousGesture(DragGesture(minimumDistance: 0).onChanged { _ in session.stopWork(ticket) })
        .accessibilityLabel(tr("Stop", "停止"))
        .help(tr("Stop the current task and stay connected", "停止当前任务并保持连接"))
    }

    private var disconnect: some View {
        Button { session.stop(tr("Disconnected", "已断开")) } label: {
            Image(systemName: "power").font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                .frame(width: 32, height: 32).background(surface, in: Circle())
        }.buttonStyle(.plain).help(tr("Disconnect", "断开连接")).accessibilityLabel(tr("Disconnect", "断开连接"))
    }

    private var footer: some View {
        HStack(alignment: .bottom, spacing: 12) {
            if session.phase == .live {
                if let ticket = session.activeTask {
                    stopTask(ticket).padding(.bottom, 11)
                } else if !session.expanded {
                    disconnect.padding(.bottom, 13)
                }
                if session.robotLine != .quiet {
                    RobotBubble(line: session.robotLine, working: !session.expanded && !session.activity.isEmpty ?
                                session.activity : tr("Working…", "正在操作…"))
                        .contentShape(Rectangle())
                        .onTapGesture { session.expanded = true }
                        .padding(.bottom, 8)
                } else if session.taskStopped {
                    Text(tr("Task stopped", "任务已停止"))
                        .font(.system(size: 13, weight: .medium)).foregroundStyle(blue)
                        .padding(.horizontal, 12).padding(.vertical, 9)
                        .background(surface, in: Capsule()).padding(.bottom, 11)
                } else if session.actionBlocked || session.pending != nil {
                    let title = session.actionBlocked ? session.lastIssue?.title ?? tr("View issue", "查看原因") : tr("Review action", "请核对操作")
                    Button {
                        session.showingIssue = session.actionBlocked
                        session.expanded = true
                    } label: {
                        HStack(spacing: 6) {
                            Text(verbatim: title).lineLimit(2)
                            Image(systemName: "chevron.up.circle")
                        }.font(.system(size: 12, weight: .medium)).foregroundStyle(.orange)
                            .padding(.horizontal, 12).padding(.vertical, 9)
                            .background(surface, in: Capsule())
                    }.buttonStyle(.plain).padding(.bottom, 11)
                        .help(session.lastIssue?.detail ?? title)
                } else if !session.expanded && session.visualAnswer != nil {
                    Button { session.expanded = true } label: {
                        Label(tr("View result", "查看结果"), systemImage: "chevron.up.circle")
                            .font(.system(size: 12, weight: .medium)).foregroundStyle(blue)
                            .padding(.horizontal, 12).padding(.vertical, 9)
                            .background(surface, in: Capsule())
                    }.buttonStyle(.plain).padding(.bottom, 11)
                } else if !session.expanded {
                    Text(verbatim: session.activeProfile?.rawValue ?? tr("Ready", "准备就绪"))
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(blue)
                        .padding(.horizontal, 12).padding(.vertical, 9)
                        .background(surface, in: Capsule()).padding(.bottom, 11)
                }
            } else if session.expanded || session.phase != .idle {
                Text(verbatim: session.visibleStatus)
                    .lineLimit(3).font(.system(size: 12, weight: .medium)).padding(.horizontal, 12).padding(.vertical, 9)
                    .background(surface, in: RoundedRectangle(cornerRadius: 15))
                    .frame(maxWidth: 235, alignment: .trailing).padding(.bottom, 10)
                if session.phase != .idle { disconnect.padding(.bottom, 13) }
            }
            avatar
        }.frame(height: session.phase == .live ? 104 : 66, alignment: .bottom)
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            if session.expanded {
                VStack(alignment: .leading, spacing: 15) {
                    header
                    Divider()
                    if let prompt = session.pending { decision(prompt).id(prompt.id) }
                    else if session.phase == .idle { setup }
                    else if session.phase == .connecting {
                        Spacer()
                        ProgressView(tr("Connecting", "正在连接")).frame(maxWidth: .infinity)
                        Spacer()
                    }
                    else if session.phase == .practice { practice }
                    else { conversation }
                    if session.phase != .idle {
                        Button { session.stop(tr("Disconnected", "已断开")) } label: {
                            Label(session.phase == .practice ? tr("Exit practice", "退出练习") : tr("Disconnect", "断开连接"), systemImage: "power")
                                .frame(maxWidth: .infinity).frame(height: 32)
                                .background(.red.opacity(0.13), in: RoundedRectangle(cornerRadius: 10))
                                .foregroundStyle(.red)
                        }.buttonStyle(.plain)
                    }
                }
                .padding(19).frame(width: 356, height: session.phase == .idle ? Self.setupHeight : (session.phase == .live ? 352 : 390), alignment: .top)
                .background(surface, in: RoundedRectangle(cornerRadius: 23, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 23).stroke(.white.opacity(0.15)))
            }
            footer
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
        .padding(7).preferredColorScheme(.dark).foregroundStyle(.white).tint(blue)
    }
}
