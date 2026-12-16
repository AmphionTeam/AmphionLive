import AppKit
import ApplicationServices
import Carbon.HIToolbox

/// A player button describes its next action. A repeated request must never toggle
/// in the wrong direction. No page injection, global media keys or Space fallback.
enum VideoPlayback: String {
    case play, pause

    static func offered(by labels: [String]) -> Self? {
        let matches: [Self] = labels.compactMap {
            var label = $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            for hint in ["(k)", "（k）", "(space)", "(空格)"] where label.hasSuffix(hint) {
                label.removeLast(hint.count)
                label = label.trimmingCharacters(in: .whitespaces)
                break
            }
            switch label {
            case "play", "play video", "resume", "resume video", "播放", "继续播放", "繼續播放": return .play
            case "pause", "pause video", "暂停", "暫停": return .pause
            default: return nil
            }
        }
        guard let first = matches.first, matches.allSatisfy({ $0 == first }) else { return nil }
        return first
    }

    static func player(_ page: URL?) -> Bool {
        guard let page, page.scheme == "https", page.port == nil,
              page.user == nil, page.password == nil else { return false }
        return BrowserLinks.Link(label: "Video", url: page.absoluteString, rect: .zero,
                                 main: true, heading: false, auxiliary: false).videoID != nil
    }

    private struct Button {
        let window: AXUIElement
        let document: AXUIElement
        let page: URL
        let node: AXUIElement
        let rect: CGRect
        let action: VideoPlayback

        func matches(_ other: Button) -> Bool {
            page == other.page && rect == other.rect && CFEqual(window, other.window) &&
                CFEqual(document, other.document) && CFEqual(node, other.node)
        }
    }

    private static func read(_ button: AXUIElement) -> Self? {
        offered(by: [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute].compactMap {
            BrowserLinks.attribute(button, $0) as? String
        })
    }

    private static func find(_ front: DesktopTools.Window) async throws -> Button? {
        var results: [Button] = []
        try await BrowserLinks.scan(in: front, role: kAXButtonRole) { focused, path, rect in
            guard let doc = path.document, let page = path.source, player(page),
                  let offered = read(path.item) else { return false }
            results.append(Button(window: focused, document: doc, page: page, node: path.item,
                                  rect: rect, action: offered))
            return results.count > 1
        }
        return results.count == 1 ? results[0] : nil
    }

    @MainActor func perform(mode: ApprovalMode, english: Bool, review: @MainActor (String) async throws -> Void) async throws -> String {
        let unavailable = Notice(english ? "Show the video controls on YouTube, Vimeo or Bilibili. I need one visible Play or Pause button." :
                                    "请显示 YouTube、Vimeo 或哔哩哔哩的视频控件，确保只有一个播放或暂停按钮可见。")
        let changed = Notice(english ? "The video or player changed. Please try again." : "视频或播放器已切换，请重试。")
        guard AppProfile.current == .chrome, let front = DesktopTools.frontWindow(),
              !IsSecureEventInputEnabled(), AppControl.frontAllowed, let target = try await Self.find(front) else { throw unavailable }
        func current(_ button: Button) -> Bool {
            guard AppProfile.current == .chrome, AppControl.frontAllowed,
                  DesktopTools.frontWindow() == front, !IsSecureEventInputEnabled(),
                  let focused = BrowserLinks.standardWindow(AXUIElementCreateApplication(front.pid)), CFEqual(focused, button.window),
                  let page = BrowserLinks.attribute(button.document, kAXURLAttribute),
                  ((page as? URL) ?? (page as? String).flatMap(URL.init(string:))) == button.page else { return false }
            return BrowserLinks.hit(window: front, node: button.node, rect: button.rect)
        }
        let complete = self == .pause ? (english ? "Video paused" : "视频已暂停") : (english ? "Video playing" : "视频播放中")
        try Task.checkCancellation()
        guard current(target), Self.read(target.node) == target.action else { throw changed }
        if target.action != self { return complete }
        if mode.needsReview() {
            try await review(self == .pause ? (english ? "Pause this video?" : "暂停当前视频？") :
                                              (english ? "Play this video?" : "播放当前视频？"))
        }
        try Task.checkCancellation()
        guard DesktopTools.frontWindow() == front, let checked = try await Self.find(front),
              target.matches(checked), current(checked), let offered = Self.read(checked.node) else { throw changed }
        if offered != self { return complete }
        try Task.checkCancellation()
        guard DesktopTools.frontWindow() == front, !IsSecureEventInputEnabled(),
              AXUIElementPerformAction(checked.node, kAXPressAction as CFString) == .success else { throw unavailable }
        // A slow player may take several frames to update the same control.
        // Never retry the press, even if Chrome replaces its accessible node.
        for _ in 0..<8 {
            try await Task.sleep(for: .milliseconds(55))
            guard current(checked) else { break }
            if let next = Self.read(checked.node), next != self { return complete }
        }
        throw Notice(english ? "The player received one press. Check playback before trying again." : "已按一次，请先确认播放状态再重试。")
    }
}
