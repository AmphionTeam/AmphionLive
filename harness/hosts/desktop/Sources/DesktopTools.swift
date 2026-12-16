import AppKit

/// These are the only desktop functions advertised to the audio model.
/// The visual planner has a separate, explicitly reviewed action format.
enum DesktopTools {
    private struct Tool {
        let name: String
        let description: String
        let parameter: String?
        let values: [String]
        let text: (field: String, limit: Int)?

        init(_ name: String, _ description: String, _ parameter: String? = nil, _ values: [String] = [],
             text: (String, Int)? = nil) {
            self.text = text
            self.name = name
            self.description = description
            self.parameter = parameter
            self.values = values
        }

        var schema: [String: Any] {
            var properties = [String: Any]()
            if let parameter {
                properties[parameter] = ["type": "string", "enum": values] as [String: Any]
            }
            if let text {
                properties[text.field] = ["type": "string", "maxLength": text.limit] as [String: Any]
            }
            let parameters: [String: Any] = [
                "type": "object", "additionalProperties": false,
                "properties": properties, "required": [parameter, text?.field].compactMap { $0 }
            ]
            return ["name": name, "description": description, "parameters": parameters]
        }
    }

    // The voice model can pick a name only. All destinations are local constants.
    private static let sites: [(name: String, url: String)] = [
        ("GitHub", "https://github.com/"),
        ("Wikipedia", "https://www.wikipedia.org/"),
        ("AmphionLive", "https://amphionlive.github.io/"),
        ("Google", "https://www.google.com/"),
        ("YouTube", "https://www.youtube.com/"), ("Reddit", "https://www.reddit.com/"),
        ("Hacker News", "https://news.ycombinator.com/"), ("Apple", "https://www.apple.com/"),
        ("Amazon", "https://www.amazon.com/"), ("Stack Overflow", "https://stackoverflow.com/"),
        ("Python", "https://www.python.org/"), ("MDN", "https://developer.mozilla.org/"),
        ("arXiv", "https://arxiv.org/"), ("Bing", "https://www.bing.com/"),
        ("BBC", "https://www.bbc.com/"), ("Gmail", "https://mail.google.com/")
    ]

    private static let moreSites: [(name: String, url: String)] = [
        ("OpenAI", "https://openai.com/"), ("ChatGPT", "https://chatgpt.com/"),
        ("Anthropic", "https://anthropic.com/"), ("Hugging Face", "https://huggingface.co/"),
        ("Google Maps", "https://maps.google.com/"), ("Swift", "https://swift.org/"),
        ("Rust", "https://rust-lang.org/"), ("LinkedIn", "https://linkedin.com/"),
        ("New York Times", "https://www.nytimes.com/"), ("Yahoo", "https://www.yahoo.com/"),
        ("eBay", "https://www.ebay.com/"), ("Airbnb", "https://www.airbnb.com/"),
        ("DuckDuckGo", "https://duckduckgo.com/"), ("Google Scholar", "https://scholar.google.com/"),
        ("CNN", "https://www.cnn.com/"), ("X", "https://x.com/")
    ]

    /// Only complete, independent site opens can wait behind another open.
    /// Use a common key for a named site and its equivalent bare domain.
    static func siteKey(_ name: String, _ args: [String:String]) -> String? {
        guard args.count == 1 else { return nil }
        if name == "open_website", let site = args["site"],
           let entry = (sites + moreSites).first(where: { $0.name == site }),
           let host = URL(string: entry.url)?.host {
            return HandsFree.siteHost(host)
        }
        guard name == "open_domain", let host = WebRequest(name, args)?.url.host else { return nil }
        return HandsFree.siteHost(host)
    }

    static func knownDomain(_ host: String) -> Bool {
        let expected = HandsFree.siteHost(host)
        return (sites + moreSites).contains { entry in
            guard let known = URL(string: entry.url)?.host else { return false }
            return HandsFree.siteHost(known) == expected
        }
    }

    private static let tools = [
        Tool("open_app", "Open or focus one allowed Mac app.", "app",
             ["Safari", "Chrome", "Finder", "Notes", "TextEdit", "Calculator", "Preview"]),
        Tool("scroll", "Scroll the front window up or down once.", "direction", ["up", "down"]),
        Tool("browser_tab", "Switch to the next or previous tab in the active browser.",
             "direction", ["next", "previous"]),
        Tool("browser_navigation", "Go back or forward in the active browser's history.",
             "direction", ["back", "forward"]),
        Tool("stop_action", "Immediately stop the current desktop task."),
        Tool("open_website", "Open a listed website in the active or default browser.", "site", sites.map(\.name))
    ]

    static var schemas: [[String: Any]] { tools.map(\.schema) }

    static let linkPositions = ["first", "second", "third"]
    private static let liveTools = tools + [
        Tool("close_window", "Ask to close the front browser window, including its tabs. Never quit the app."),
        Tool("open_link", "Open the first, second or third visible content link or search result on the current web page.",
             "position", linkPositions),
        Tool("new_tab", "Open a new empty tab in the active window."),
        Tool("close_tab", "Close the active Chrome tab only for an explicit affirmative request. If the user says don't, do not, wait or cancel, leave it open and make no call. Keep the window open."),
        Tool("reload_page", "Reload or refresh the current web page."),
        Tool("show_find", "Show the Find bar in the current app. No search terms or text entry."),
        Tool("zoom", "Adjust the page zoom or reset it to actual size.", "scale", ["in", "out", "reset"]),
        Tool("scroll_edge", "Go directly to the top or bottom of the page.", "edge", ["top", "bottom"]),
        Tool("change_page", "Go to the next or previous document page in Preview.", "direction", ["next", "previous"]),
        Tool("finder_view", "Change how Finder displays files.", "view", ["list", "icons", "columns"])
    ]

    // Hosted bridges retain the original enum-only contract.
    static var hostedSchemas: [[String: Any]] { liveTools.map(\.schema) }
    private static let nativeTools = liveTools.map { tool in
        tool.name == "open_website" ? Tool(tool.name, tool.description, "site", (sites + moreSites).map(\.name)) : tool
    } + [
        Tool("search_web", "Search for words or a repository on a site. Use GitHub for a named repository and Google for a general web search.",
             "site", SearchSite.allCases.map(\.rawValue), text: ("query", 128)),
        Tool("open_named_link", "Open a visible link by its exact words, such as Documentation or Getting Started. Use the words as the label.",
             text: ("label", 96)),
        Tool("open_domain", "Open another named website or a spoken domain, e.g. example.com. Only a bare public domain name.",
             text: ("domain", 128)),
        Tool("open_folder", "Show a specific common folder in Finder.", "folder", FinderFolder.allCases.map(\.rawValue)),
        Tool("new_window", "Open a new window in the current application."),
        Tool("switch_to_tab", "Switch to an existing Chrome tab by name or title. For 'Switch to the YouTube tab', use title YouTube. Never open a website.",
             text: ("title", 96)),
        Tool("open_video", "Click the first, second or third visible video on the current page, e.g. click on the first video on YouTube. Exclude ads, playlists and navigation.",
             "position", linkPositions),
        Tool("video_playback", "Control the current video. 'Pause the video' or 'pause' means action=pause. 'Play the video', 'resume' or 'play' means action=play. Never open another video.",
             "action", ["play", "pause"])
    ]
    static var liveSchemas: [[String: Any]] { nativeTools.map(\.schema) }

    static func tools(for profile: AppProfile) -> [[String: Any]] {
        var actions = nativeTools.filter { profile.permits($0.name) }
        if profile == .chrome {
            // Put site navigation first, followed by page actions and then app
            // switching. The same validated tools and approval modes still apply.
            let priority = ["open_website": 0, "open_app": 2]
            actions.sort { priority[$0.name, default: 1] < priority[$1.name, default: 1] }
        }
        return actions.map { tool in
            var schema = tool.schema
            if profile == .chrome && tool.name == "open_website" {
                schema["description"] = "Open websites by their spoken names, such as open GitHub, open YouTube, open Google. Call once per website in order."
            } else if profile == .chrome && tool.name == "open_app" {
                schema["description"] = "Launch or focus a Mac app. Active app is Chrome."
            } else if tool.name == "open_app" && profile != .other {
                schema["description"] = tool.description + " Active app is " + profile.rawValue + "."
            } else if profile.isBrowser && tool.name == "open_website" {
                schema["description"] = "Open a website by name. Call once per requested site, in order. Use open_domain for unlisted sites and search_web for queries."
            } else if profile.isBrowser && tool.name == "open_link" {
                schema["description"] = "Open a link or result by number. For a specific link label, use open_named_link instead."
            } else if profile.isBrowser && tool.name == "scroll" {
                schema["description"] = "Scroll down or scroll up once. Use direction down for 'Scroll down' and up for 'Scroll up'."
            } else if profile.isBrowser && tool.name == "close_window" {
                schema["description"] = "Close the current browser window and all its tabs only for an explicit affirmative request to close the window. If the user says don't, do not, wait or cancel, make no call."
            } else if profile == .finder && tool.name == "close_window" {
                schema["description"] = "Close the current Finder window only for an explicit affirmative request. If the user says don't, do not, wait or cancel, make no call. Never delete files or quit Finder."
            } else if tool.name == "browser_navigation" && profile == .finder {
                schema["description"] = "Go back or forward in the current Finder window."
            }
            return schema
        }
    }

    static func valid(_ name: String, _ args: [String: String], in profile: AppProfile) -> Bool {
        guard profile.permits(name), let tool = nativeTools.first(where: { $0.name == name }) else { return false }
        if let text = tool.text {
            guard let value = args[text.field], WebRequest.validText(value, limit: text.limit) else { return false }
            if name == "open_named_link" || name == "switch_to_tab" {
                return args.count == 1 && SemanticTarget.key(value) != nil
            }
            return WebRequest(name, args) != nil
        }
        guard let key = tool.parameter else { return args.isEmpty }
        return args.count == 1 && args[key].map(tool.values.contains) == true
    }

    // Opt-in, fixed English browser demo. Only export actions the local
    // provider can validate and perform without reading the screen.
    static let fixedActions: [(name: String, description: String, tool: String, args: [String:String])] = [
        ("open_chrome", "Open or focus Google Chrome.", "open_app", ["app": "Chrome"]),
        ("open_github", "Open the GitHub website in the active or default browser.", "open_website", ["site": "GitHub"]),
        ("scroll_down", "Scroll the front window down once.", "scroll", ["direction": "down"]),
        ("next_tab", "Switch to the next browser tab.", "browser_tab", ["direction": "next"]),
        ("go_back", "Go back one page in the active browser.", "browser_navigation", ["direction": "back"])
    ]
    static var fixedSchemas: [[String: Any]] {
        fixedActions.map { Tool($0.name, $0.description).schema } + tools.filter { $0.name == "stop_action" }.map(\.schema)
    }
    static var fixedDemo: Bool { ProcessInfo.processInfo.environment["AMPHION_QUICK_TOOLS"] == "1" }

    /// stop_action is a control message. The session handles it before any approval.
    static func parse(name: String, arguments: [String: Any], native: Bool = false) throws -> DesktopAction {
        guard let tool = (native ? nativeTools : tools).first(where: { $0.name == name }), let parameter = tool.parameter,
              arguments.count == 1, let choice = arguments[parameter] as? String, tool.values.contains(choice)
        else { throw DesktopAction.ArgumentFormat("工具名称或参数不符合当前桌面工具定义") }

        switch name {
        case "open_app":
            return try DesktopAction.parse(name: "desktop", arguments: ["action": "open_app", "app": choice])
        case "open_website":
            guard let site = (sites + moreSites).first(where: { $0.name == choice }) else {
                throw DesktopAction.ArgumentFormat("网站不在允许列表内")
            }
            return try DesktopAction.parse(name: "desktop", arguments: ["action": "open_url", "url": site.url])
        case "scroll":
            return DesktopAction.frontScroll(up: choice == "up")
        case "browser_tab":
            return try DesktopAction.parse(name: "desktop", arguments: [
                "action": "hotkey", "key": choice == "next" ? "cmd+shift+]" : "cmd+shift+["
            ])
        case "browser_navigation":
            return try DesktopAction.parse(name: "desktop", arguments: [
                "action": "hotkey", "key": choice == "back" ? "cmd+[" : "cmd+]"
            ])
        default:
            throw DesktopAction.ArgumentFormat("未知桌面工具")
        }
    }

    // Keep this subset in sync with OpenSkydive's browser allowlist.
    static func supportsBrowser(_ bundleID: String?) -> Bool {
        AppProfile(bundle: bundleID).isBrowser
    }

    struct Window: Equatable {
        let pid: pid_t
        let number: Int
        let bounds: CGRect

        /// A fixed point slightly below center avoids browser toolbars. Reject off-display targets.
        func scrollPoint(in display: CGRect) -> CGPoint? {
            let point = CGPoint(x: bounds.midX, y: bounds.minY + 0.6 * bounds.height)
            guard bounds.width >= 100, bounds.height >= 100, display.width > 1, display.height > 1,
                  display.contains(point), point.x <= display.maxX - 1, point.y <= display.maxY - 1
            else { return nil }
            return CGPoint(x: (point.x - display.minX) * 1000 / (display.width - 1),
                           y: (point.y - display.minY) * 1000 / (display.height - 1))
        }
    }

    /// Use only window-server identity and geometry. Never request Accessibility permission
    /// or inspect document titles to obtain the session's local context.
    @MainActor static func frontWindow() -> Window? {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier, pid != getpid(),
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                       kCGNullWindowID) as? [[String: Any]] else { return nil }
        for entry in windows {
            guard entry[kCGWindowOwnerPID as String] as? pid_t == pid,
                  entry[kCGWindowLayer as String] as? Int == 0,
                  let id = entry[kCGWindowNumber as String] as? Int, id > 0,
                  let rect = entry[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: rect), !bounds.isEmpty else { continue }
            return Window(pid: pid, number: id, bounds: bounds)
        }
        return nil
    }

    @MainActor static func context() -> String {
        guard let window = frontWindow() else {
            return "\(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0):no-window"
        }
        return "\(window.pid):\(window.number)"
    }
}
