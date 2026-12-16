import AppKit
import ApplicationServices
import Carbon.HIToolbox
import OSLog

/// Resolve ordinal requests in the visible web content. No app chrome, toolbar buttons,
/// arbitrary coordinates, JavaScript, URL submission or title text sent to the voice model.
enum BrowserLinks {
    private static let log = Logger(subsystem: "io.github.amphionteam.amphionlive.desktop", category: "Actions")
    @MainActor private static var prepared: NSRunningApplication?

    /// Chrome may expose its window and tabs before the web renderer is
    /// accessible. Ask for the renderer while the user is speaking. This
    /// is a browser AX attribute, never a request to change macOS permissions.
    @MainActor static func prepareChrome() {
        guard let browser = NSWorkspace.shared.frontmostApplication,
              browser.bundleIdentifier == "com.google.Chrome", !browser.isTerminated,
              prepared != browser, AppControl.granted(browser.bundleIdentifier) else { return }
        let app = AXUIElementCreateApplication(browser.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.10)
        guard attribute(app, kAXRoleAttribute) as? String == kAXApplicationRole else { return }
        if attribute(app, "AXEnhancedUserInterface") as? Bool != true {
            _ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        }
        prepared = browser
    }

    /// macOS can round a glyph frame outward at the edge of the viewport.
    /// Hit-test only the visible portion, and ignore mostly clipped results.
    static func visibleRect(_ rect: CGRect, in viewport: CGRect, screens: [CGRect]) -> CGRect? {
        let clipped = rect.intersection(viewport)
        guard clipped.width >= 4, clipped.height >= 5, clipped.width >= rect.width * 0.8,
              clipped.height >= rect.height * 0.8, screens.contains(where: { $0.contains(clipped) })
        else { return nil }
        return clipped
    }

    struct Link: Equatable {
        let label: String
        let url: String
        let rect: CGRect
        let main: Bool
        let heading: Bool
        let auxiliary: Bool

        static func words(_ text: String) -> String {
            let characters = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "+#"))
            return text.folding(options: [.diacriticInsensitive, .widthInsensitive], locale: nil)
                .components(separatedBy: characters.inverted).filter { !$0.isEmpty }.joined(separator: " ")
        }

        // Prefer the full accessible name, then a title without its count
        // badge, then a whole phrase. Never match inside an unrelated word.
        func rank(key: String, phrase: String) -> Int? {
            guard rect.width >= 4, rect.height >= 5, let title = SemanticTarget.key(label) else { return nil }
            if title == key { return 0 }
            guard !phrase.isEmpty else { return nil }
            let base = title.replacingOccurrences(of: #"\s*\([0-9]+(?:[,.][0-9]+)*[kmb万]?\+?\)$"#,
                                                 with: "", options: .regularExpression)
            let words = Self.words(base)
            if words == phrase { return 1 }
            if words.hasPrefix(phrase + " ") { return 2 }
            return (" " + words + " ").contains(" " + phrase + " ") ? 3 : nil
        }

        // Only direct video destinations count. A thumbnail and a title can have
        // different tracking parameters while pointing at the same recording.
        var videoID: String? {
            guard let url = DesktopAction.webURL(url),
                  let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let host = parts.host?.lowercased() else { return nil }
            switch host {
            case "youtube.com", "www.youtube.com", "m.youtube.com":
                guard parts.percentEncodedPath == "/watch" else { return nil }
                let params = parts.queryItems ?? []
                let ids = params.filter { $0.name == "v" }
                guard ids.count == 1, let id = ids[0].value, id.count == 11,
                      id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "-_".contains($0)) }),
                      !params.contains(where: { ["list", "adurl", "redirect", "next"].contains($0.name.lowercased()) })
                else { return nil }
                return "youtube/" + id
            case "vimeo.com", "www.vimeo.com":
                let id = parts.percentEncodedPath.dropFirst()
                guard !id.isEmpty && id.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
                return "vimeo/" + id
            case "www.bilibili.com":
                let path = parts.percentEncodedPath.split(separator: "/")
                guard path.count == 2, path[0] == "video", path[1].hasPrefix("BV"), path[1].count == 12,
                      path[1].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
                return "bilibili/" + path[1]
            default: return nil
            }
        }

        var destination: URL? {
            guard !label.unicodeScalars.contains(where: { $0.properties.isBidiControl }),
                  SemanticTarget.key(label) != nil,
                  let destination = DesktopAction.webURL(url), let host = destination.host,
                  !host.contains("xn--") else { return nil }
            let normalized = (label + " " + (url.removingPercentEncoding ?? url)).lowercased()
            let terms = normalized.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            let blocked = ["logout", "signout", "login", "signin", "unsubscribe", "delete", "remove",
                           "submit", "checkout", "purchase", "buy", "payment", "authorize", "download",
                           "grant", "token", "password", "oauth", "invite", "upload", "install", "confirm", "vote"]
            guard !terms.contains(where: { blocked.contains(String($0)) }),
                  !["sign in", "sign out", "log in", "log out", "退出", "登录", "注销", "下载", "提交", "安装"].contains(where: normalized.contains),
                  !["dmg", "pkg", "app", "zip", "exe", "sh", "command"].contains(destination.pathExtension.lowercased())
            else { return nil }
            return destination
        }

        // The page may finish layout while the review is open. The fresh
        // frame is hit-tested separately. Never reuse old click coordinates.
        func sameDestination(as current: Link) -> Bool {
            guard url == current.url, destination != nil, current.destination != nil else { return false }
            return label == current.label || (videoID != nil && videoID == current.videoID)
        }
    }

    /// Preserve the page's reading order. Result titles take priority over inline metadata
    /// (authors, badges and counts). Never replace a blocked target with the following link.
    static func select(_ links: [Link], position: String) throws -> Int? {
        guard let ordinal = DesktopTools.linkPositions.firstIndex(of: position) else {
            throw Notice("无效的链接序号")
        }
        let content = links.indices.filter { i in
            let link = links[i]
            return !link.auxiliary && !link.label.isEmpty && link.rect.width >= 4 && link.rect.height >= 5
                && !["skip to content", "skip to main content", "跳至正文"].contains(link.label.lowercased())
        }
        let main = content.filter { links[$0].main }
        let body = main.isEmpty ? content : main
        let headings = body.filter { links[$0].heading }
        let ranked: [Int]
        if !headings.isEmpty { ranked = headings }
        else if main.isEmpty, let titles = listTitles(in: links, candidates: body) { ranked = titles }
        else { ranked = body }
        var seen = Set<String>()
        let distinct = ranked.filter { links[$0].url.isEmpty || seen.insert(links[$0].url).inserted }
        guard distinct.indices.contains(ordinal) else { return nil }
        let index = distinct[ordinal]
        let link = links[index]
        guard !link.url.isEmpty else { return nil }
        guard link.destination != nil else { throw Notice("That destination can’t be opened automatically. Open it in the browser.") }
        return index
    }

    /// Table-based feeds can have neither landmarks nor headings. A repeated
    /// column of titles above smaller bylines distinguishes these story rows
    /// from a horizontal navigation bar, source domains and comment counts.
    private static func listTitles(in links: [Link], candidates: [Int]) -> [Int]? {
        let columns = Dictionary(grouping: candidates) { links[$0].rect.minX.rounded() }
        var best: [Int] = []
        for column in columns.values.sorted(by: { $0[0] < $1[0] }) where column.count >= 3 {
            var rows = [Int]()
            for i in column {
                let rect = links[i].rect
                // Wrapped source labels can start on the same line as the
                // title and occupy a second line in narrow windows.
                if let last = rows.last, rect.minY < links[last].rect.maxY { continue }
                rows.append(i)
            }
            guard rows.count >= 3, rows.count > best.count else { continue }
            let bylines = zip(rows, rows.dropFirst()).filter { current, next in
                let title = links[current].rect
                return links[(current + 1)..<next].contains { link in
                    link.rect.minY >= title.maxY - 1 && link.rect.minY < links[next].rect.minY &&
                        link.rect.height < title.height && !link.label.isEmpty
                }
            }
            if bylines.count * 2 >= rows.count - 1 { best = rows }
        }
        return best.isEmpty ? nil : best
    }

    enum Request {
        case ordinal(String)
        case video(String)
        case named(String)

        var named: Bool {
            if case .named = self { return true }
            return false
        }

        func select(from links: [Link]) throws -> Int? {
            switch self {
            case .ordinal(let position): return try BrowserLinks.select(links, position: position)
            case .video(let position):
                guard let ordinal = DesktopTools.linkPositions.firstIndex(of: position) else { throw Notice("Invalid video number.") }
                var seen = Set<String>()
                let candidates = links.indices.filter { i in
                    let link = links[i]
                    let label = link.label.lowercased()
                    return !link.auxiliary && link.videoID != nil && !label.isEmpty &&
                        link.rect.width >= 4 && link.rect.height >= 5 &&
                        !["sponsored", "advertisement", "ad ·", "ad •", "广告", "贊助"].contains(where: label.hasPrefix)
                }
                let main = candidates.filter { links[$0].main }
                let distinct = (main.isEmpty ? candidates : main).filter { seen.insert(links[$0].videoID!).inserted }
                guard distinct.indices.contains(ordinal) else { return nil }
                let index = distinct[ordinal]
                guard links[index].destination != nil else { throw Notice("Cannot confirm the requested video. No other video was opened.") }
                return index
            case .named(let label):
                guard WebRequest.validText(label, limit: 96), let key = SemanticTarget.key(label)
                else { throw Notice("Invalid link name.") }
                let phrase = Link.words(key)
                let ranked = links.indices.compactMap { i in
                    links[i].rank(key: key, phrase: phrase).map { (i, $0) }
                }
                guard let best = ranked.map(\.1).min() else { return nil }
                let matches = ranked.filter { $0.1 == best }.map(\.0)
                guard let index = matches.first else { return nil }
                // The same destination can have a thumbnail, title and
                // navigation link. Ties across destinations need clarification.
                guard matches.allSatisfy({ links[$0].url == links[index].url }) else { throw LookupFailure.ambiguous }
                guard matches.allSatisfy({ links[$0].destination != nil }) else { throw Notice("This link needs manual review.") }
                return index
            }
        }
    }

    struct Target {
        let window: DesktopTools.Window
        let focused: AXUIElement
        let document: AXUIElement
        let source: URL?
        let node: AXUIElement
        let link: Link

        func stillMatches(_ other: Target) -> Bool {
            guard window == other.window, source == other.source, CFEqual(focused, other.focused),
                  CFEqual(document, other.document), link.sameDestination(as: other.link) else { return false }
            // Video cards can replace a thumbnail with a preview during review.
            return CFEqual(node, other.node) || link.videoID != nil
        }
    }

    @MainActor static func open(_ request: Request, mode: ApprovalMode, english: Bool = false, review: @MainActor (String) async throws -> Void) async throws -> String? {
        guard let browser = NSWorkspace.shared.frontmostApplication,
              let bundle = browser.bundleIdentifier, AppProfile(bundle: bundle).isBrowser,
              let front = DesktopTools.frontWindow(), front.pid == browser.processIdentifier else {
            throw Notice(english ? "Bring the browser window to the front and try again." : "请先切到目标浏览器窗口再试。")
        }
        guard AppControl.granted(bundle) else { throw ControlRequired(bundle: bundle) }
        guard !IsSecureEventInputEnabled() else {
            throw Notice(english ? "Leave the secure input field and try again." : "请先退出安全输入框再试。")
        }
        let chrome = AppProfile(bundle: bundle) == .chrome
        if chrome { prepareChrome() }
        guard let selected = try await find(in: front, request: request, retryEmpty: chrome),
              let host = selected.link.destination?.host else { return nil }
        try Task.checkCancellation()
        guard DesktopTools.frontWindow() == front else { throw LookupFailure.window }
        if mode.needsReview(routine: HandsFree.link(selected.link, on: selected.source)) {
            try await review((english ? "Open link?" : "打开链接？") + "\n\(selected.link.label)\n\(host)")
        }
        try Task.checkCancellation()
        guard front == DesktopTools.frontWindow() else { throw LookupFailure.window }
        guard let current = try await find(in: front, request: request),
              selected.stillMatches(current) else { throw LookupFailure.changed }
        guard AppProfile.current.isBrowser, DesktopTools.frontWindow() == front,
              !IsSecureEventInputEnabled() else { throw LookupFailure.window }
        guard hit(current) else { throw LookupFailure.obscured }
        try Task.checkCancellation()
        guard DesktopTools.frontWindow() == front, !IsSecureEventInputEnabled() else { throw LookupFailure.window }
        // Reading an AX node is fast. A press can start navigation, so don't
        // reuse the scanner's 60 ms timeout or retry a possibly completed press.
        AXUIElementSetMessagingTimeout(current.node, 0.75)
        guard AXUIElementPerformAction(current.node, kAXPressAction as CFString) == .success else {
            throw LookupFailure.unconfirmed
        }
        return english ? "Link requested · \(host)" : "已请求打开链接 · \(host)"
    }

    /// AX hit testing protects against occlusion and stale page elements at dispatch.
    @MainActor private static func hit(_ target: Target) -> Bool {
        hit(window: target.window, node: target.node, rect: target.link.rect)
    }

    /// Wrapped text, badges and video overlays can cover the center of a link.
    /// These points only verify visibility. The app presses the AX element once.
    static func visiblePoint(in rect: CGRect, matches: (CGPoint) -> Bool) -> Bool {
        guard rect.width >= 4, rect.height >= 5 else { return false }
        for (x, y) in [(0.5, 0.5), (0.2, 0.5), (0.8, 0.5), (0.25, 0.25), (0.75, 0.75)] {
            if matches(CGPoint(x: rect.minX + rect.width * x, y: rect.minY + rect.height * y)) { return true }
        }
        return false
    }

    @MainActor static func hit(window: DesktopTools.Window, node: AXUIElement, rect: CGRect) -> Bool {
        let app = AXUIElementCreateApplication(window.pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let height = CGDisplayBounds(CGMainDisplayID()).height
        let deadline = ContinuousClock.now + .milliseconds(450)
        return visiblePoint(in: rect) { point in
            let local = NSPoint(x: point.x, y: height - point.y)
            var element: AXUIElement?
            guard !Task.isCancelled, ContinuousClock.now < deadline,
                  NSWindow.windowNumber(at: local, belowWindowWithWindowNumber: 0) == window.number,
                  AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &element) == .success else { return false }
            for _ in 0..<10 {
                guard let item = element, owner(item) == window.pid else { return false }
                if CFEqual(item, node) { return true }
                guard let role = attribute(item, kAXRoleAttribute) as? String,
                      [kAXStaticTextRole, kAXImageRole, kAXGroupRole, "AXHeading"].contains(role) else { return false }
                element = child(item, kAXParentAttribute)
            }
            return false
        }
    }

    static func attribute(_ item: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(item, key as CFString, &value) == .success else { return nil }
        return value
    }

    static func child(_ item: AXUIElement, _ key: String) -> AXUIElement? {
        guard let raw = attribute(item, key), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return (raw as! AXUIElement)
    }

    static func standardWindow(_ app: AXUIElement) -> AXUIElement? {
        guard let window = child(app, kAXFocusedWindowAttribute),
              attribute(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
              attribute(window, kAXModalAttribute) as? Bool != true,
              let children = attribute(window, kAXChildrenAttribute) as? [AXUIElement],
              !children.contains(where: { attribute($0, kAXRoleAttribute) as? String == kAXSheetRole })
        else { return nil }
        return window
    }

    private static func owner(_ node: AXUIElement) -> pid_t? {
        var pid: pid_t = 0
        return AXUIElementGetPid(node, &pid) == .success ? pid : nil
    }

    private static func frame(_ position: AnyObject, _ size: AnyObject) -> CGRect? {
        var origin = CGPoint.zero
        var extent = CGSize.zero
        guard CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: origin, size: extent)
    }

    struct Path {
        var item: AXUIElement
        var document: AXUIElement?
        var source: URL?
        var viewport: CGRect
        var main = false
        var heading = false
    }

    enum LookupFailure: LocalizedError {
        case window, busy, incomplete, dialog, link, page, destination, ambiguous, changed, obscured, unconfirmed
        var errorDescription: String? {
            switch self {
            case .window: return "Focus a normal browser window and try again."
            case .busy: return "The page took too long to respond. Wait for it to load and try again."
            case .incomplete: return "Couldn’t read this page’s controls. Focus the page and try again."
            case .dialog: return "Finish or dismiss the browser dialog first."
            case .link: return "No matching link in view. Scroll it into view or say the link’s name."
            case .page: return "Chrome hasn’t exposed the page links. Focus the page, wait a moment and try again."
            case .destination: return "The browser didn’t provide an address for this link. Try the link’s title."
            case .ambiguous: return "Several links match. Say a few more words from the one you want."
            case .changed: return "The page or destination changed during approval. Check the link and try again."
            case .obscured: return "The link may be covered. Move the orb or scroll until the link is visible."
            case .unconfirmed: return "The browser didn’t confirm the link press. Check whether a page opened before trying again."
            }
        }
    }

    /// All descendants inherit the same page and URL. Never inspect nested web frames.
    /// Read AXChildren in the same round trip as the role. Some Chrome tab layouts
    /// expose empty "visible children" even though their document is on screen.
    @discardableResult
    static func scan(in window: DesktopTools.Window, role wanted: String, named: Bool = false,
                     visit: (AXUIElement, Path, CGRect) throws -> Bool) async throws -> AXUIElement? {
        let deadline = ContinuousClock.now + .milliseconds(1150)
        let app = AXUIElementCreateApplication(window.pid)
        AXUIElementSetMessagingTimeout(app, 0.12)
        guard let focused = standardWindow(app) else { throw LookupFailure.window }
        let attrs = [kAXRoleAttribute, kAXSubroleAttribute, kAXPositionAttribute, kAXSizeAttribute,
                     kAXHiddenAttribute, kAXEnabledAttribute, "AXProtectedContent", kAXChildrenAttribute] as CFArray
        let ignored: Set<String> = [kAXToolbarRole, kAXMenuBarRole, kAXButtonRole, kAXStaticTextRole,
                                    kAXTextAreaRole, kAXTextFieldRole, kAXComboBoxRole, "AXSearchField",
                                    kAXImageRole, kAXMenuRole, kAXScrollBarRole, "AXTabGroup", "AXLink"]
        let auxiliary: Set<String> = ["AXLandmarkBanner", "AXLandmarkNavigation", "AXLandmarkComplementary",
                                      "AXLandmarkContentInfo", "AXLandmarkSearch", kAXSecureTextFieldSubrole]
        // AX uses a single global coordinate space, including negative display origins.
        var displays = [CGDirectDisplayID](repeating: 0, count: 32)
        var count: UInt32 = 0
        guard CGGetDisplaysWithRect(window.bounds, UInt32(displays.count), &displays, &count) == .success,
              count > 0 else { throw LookupFailure.window }
        let screens = displays.prefix(Int(count)).map { CGDisplayBounds($0) }
        // Resolve a focused web document directly when possible. Walking Chrome's
        // tab strip first can spend the entire AX budget before the first result.
        func pageContaining(_ element: AXUIElement?) throws -> AXUIElement? {
            var ancestor = element
            var page: AXUIElement?
            for _ in 0..<32 {
                guard let item = ancestor, owner(item) == window.pid else { break }
                if CFEqual(item, focused) { return page }
                let role = attribute(item, kAXRoleAttribute) as? String
                if role == kAXSheetRole || role == "AXDialog" { throw LookupFailure.dialog }
                if role == kAXToolbarRole || role == "AXTabGroup" { break }
                if role == "AXWebArea" { page = item }
                ancestor = child(item, kAXParentAttribute)
            }
            return nil
        }
        var page = try pageContaining(child(app, kAXFocusedUIElementAttribute))
        if page == nil, NSRunningApplication(processIdentifier: window.pid)?.bundleIdentifier == "com.google.Chrome" {
            // Focus may still be in Chrome's address bar. A read-only AX
            // hit test gives us an ancestry chain into the rendered document.
            // It never picks a link or moves the pointer.
            var element: AXUIElement?
            if AXUIElementCopyElementAtPosition(app, Float(window.bounds.midX), Float(window.bounds.midY),
                                                &element) == .success {
                page = try pageContaining(element)
            }
        }
        var document: AXUIElement?
        var stack = [Path(item: page ?? focused, viewport: window.bounds)]
        var visited = 0
        while var path = stack.popLast() {
            try Task.checkCancellation()
            visited += 1
            guard visited <= 2000, ContinuousClock.now < deadline else { throw LookupFailure.busy }
            let node = path.item
            guard owner(node) == window.pid else { continue }
            AXUIElementSetMessagingTimeout(node, 0.06)
            var raw: CFArray?
            guard AXUIElementCopyMultipleAttributeValues(node, attrs, [], &raw) == .success,
                  let values = raw as? [AnyObject], values.count == 8, let role = values[0] as? String else {
                // Ignore stale browser chrome. Inside the page a missing node could
                // change the ordinal or uniqueness, so do not guess.
                if path.document != nil { throw LookupFailure.incomplete }
                continue
            }
            let sub = values[1] as? String ?? ""
            if role == kAXSheetRole || role == "AXDialog" || ["AXApplicationAlertDialog", "AXApplicationDialog"].contains(sub) {
                throw LookupFailure.dialog
            }
            let navigation = ["AXLandmarkNavigation", "AXLandmarkBanner", "AXLandmarkContentInfo",
                              "AXLandmarkComplementary"].contains(sub)
            if (ignored.contains(role) && role != wanted) || (auxiliary.contains(sub) && !(named && navigation)) ||
                values[4] as? Bool == true || values[5] as? Bool == false || values[6] as? Bool == true { continue }
            let bounds = frame(values[2], values[3])
            if let bounds, !bounds.isEmpty && !bounds.intersects(path.viewport) { continue }
            if role == "AXWebArea" {
                guard path.document == nil, let bounds, !bounds.isEmpty else { continue }
                document = node
                path.document = node
                let location = attribute(node, kAXURLAttribute)
                path.source = (location as? URL) ?? (location as? String).flatMap(URL.init(string:))
                path.viewport = path.viewport.intersection(bounds)
            }
            path.main = path.main || sub == "AXLandmarkMain" || sub == "AXDocumentArticle" || role == "AXArticle"
            path.heading = path.heading || role == "AXHeading"
            if role == wanted {
                guard path.document != nil, let bounds,
                      let rect = visibleRect(bounds, in: path.viewport, screens: screens) else { continue }
                if try visit(focused, path, rect) { return document }
                continue
            }
            guard let children = values[7] as? [AXUIElement] else {
                // AX reports noValue / unsupported for leaves. A messaging error
                // when retrieving page children must not change the target order.
                if path.document != nil, CFGetTypeID(values[7]) == AXValueGetTypeID() {
                    let value = values[7] as! AXValue
                    var code = AXError.success
                    if AXValueGetType(value) == .axError, AXValueGetValue(value, .axError, &code),
                       code != .noValue && code != .attributeUnsupported { throw LookupFailure.incomplete }
                }
                continue
            }
            guard stack.count + children.count <= 2000 else { throw LookupFailure.busy }
            for descendant in children.reversed() {
                var next = path
                // The source must travel through groups, headings and nested spans.
                next.item = descendant
                stack.append(next)
            }
        }
        return document
    }

    private static func linkLabel(_ node: AXUIElement) -> String {
        for key in [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] {
            if let text = attribute(node, key) as? String {
                let label = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !label.isEmpty { return label }
            }
        }
        // A link can have no own AX title, but contain the visible text in
        // a heading or group. Read only its text descendants, never form fields.
        var stack = [node], parts: [String] = []
        for _ in 0..<16 {
            guard let next = stack.popLast() else { break }
            if !CFEqual(next, node) {
                switch attribute(next, kAXRoleAttribute) as? String {
                case kAXStaticTextRole:
                    if let text = attribute(next, kAXValueAttribute) as? String { parts.append(text) }
                    continue
                case kAXGroupRole, "AXHeading": break
                default: continue
                }
            }
            if let items = attribute(next, kAXChildrenAttribute) as? [AXUIElement] {
                stack.append(contentsOf: items.prefix(16).reversed())
            }
        }
        return parts.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @MainActor private static func find(in window: DesktopTools.Window, request: Request,
                                        retryEmpty: Bool = false) async throws -> Target? {
        var targets: [Target] = []
        func collect() async throws -> AXUIElement? {
            try await scan(in: window, role: "AXLink", named: request.named) { focused, path, rect in
                guard let document = path.document else { return false }
                let node = path.item
                let label = linkLabel(node)
                let url = attribute(node, kAXURLAttribute)
                let link = Link(label: label, url: (url as? URL)?.absoluteString ?? (url as? String) ?? "",
                                rect: rect, main: path.main, heading: path.heading, auxiliary: false)
                targets.append(Target(window: window, focused: focused, document: document, source: path.source, node: node, link: link))
                // No later result can outrank a main heading that already satisfies an
                // ordinal. Named lookups must still examine every visible match.
                guard !request.named, path.main else { return false }
                if case .ordinal = request, !path.heading { return false }
                return try request.select(from: targets.map(\.link)) != nil
            }
        }
        var document = try await collect()
        if retryEmpty {
            // Retry discovery only. Never repeat a press or change a target
            // after approval. A ready page pays no waiting penalty.
            for delay in [120, 300, 600] {
                if targets.contains(where: { !$0.link.label.isEmpty && !$0.link.url.isEmpty }) { break }
                try await Task.sleep(for: .milliseconds(delay))
                guard DesktopTools.frontWindow() == window, !IsSecureEventInputEnabled() else { throw LookupFailure.window }
                targets.removeAll(keepingCapacity: true)
                let updated = try await collect()
                if let document, let updated, !CFEqual(document, updated) { throw LookupFailure.changed }
                document = updated ?? document
            }
        }
        guard let index = try request.select(from: targets.map(\.link)) else {
            let page = document != nil
            let usable = targets.filter { !$0.link.label.isEmpty && !$0.link.url.isEmpty }.count
            log.notice("AmphionLive link lookup missed (page \(page, privacy: .public), visible \(targets.count, privacy: .public), readable \(usable, privacy: .public))")
            if retryEmpty && !page { throw LookupFailure.page }
            if !targets.isEmpty && usable == 0 { throw LookupFailure.destination }
            return nil
        }
        return targets[index]
    }
}
