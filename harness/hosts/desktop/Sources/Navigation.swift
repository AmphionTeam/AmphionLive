import AppKit
import Carbon.HIToolbox

/// A query is data, never a key sequence, script, URL fragment or custom URL scheme.
/// These values are the only places the search tool can send it.
enum SearchSite: String, CaseIterable {
    case google = "Google", github = "GitHub", youtube = "YouTube", wikipedia = "Wikipedia"
    case bing = "Bing", reddit = "Reddit", amazon = "Amazon", hacker = "Hacker News"
    case stack = "Stack Overflow", arxiv = "arXiv"

    var endpoint: (String, String) {
        switch self {
        case .google: return ("https://www.google.com/search", "q")
        case .github: return ("https://github.com/search?type=repositories", "q")
        case .youtube: return ("https://www.youtube.com/results", "search_query")
        case .wikipedia: return ("https://en.wikipedia.org/wiki/Special:Search", "search")
        case .bing: return ("https://www.bing.com/search", "q")
        case .reddit: return ("https://www.reddit.com/search/", "q")
        case .amazon: return ("https://www.amazon.com/s", "k")
        case .hacker: return ("https://hn.algolia.com/", "query")
        case .stack: return ("https://stackoverflow.com/search", "q")
        case .arxiv: return ("https://arxiv.org/search/?searchtype=all", "query")
        }
    }

    func url(for query: String) -> URL? {
        let (base, field) = endpoint
        guard WebRequest.validText(query, limit: 128),
              var components = URLComponents(string: base) else { return nil }
        var items = components.queryItems ?? []
        items.append(URLQueryItem(name: field, value: query))
        components.queryItems = items
        // A literal + must survive form encoding, including queries like "C++".
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let raw = components.string else { return nil }
        return DesktopAction.webURL(raw)
    }
}

struct WebRequest: Equatable {
    let url: URL
    let query: String?

    static func validText(_ text: String, limit: Int) -> Bool {
        !text.isEmpty && text.unicodeScalars.count <= limit &&
        text == text.trimmingCharacters(in: .whitespacesAndNewlines) &&
        !text.contains("[paste #") && !text.contains("[image #") &&
        !text.unicodeScalars.contains { scalar in
            if scalar == " " { return false }
            switch scalar.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator, .spaceSeparator,
                 .surrogate, .privateUse, .unassigned: return true
            default: return scalar == "<" || scalar == ">"
            }
        }
    }

    init?(_ name: String, _ args: [String: String]) {
        switch name {
        case "search_web":
            guard args.count == 2, let raw = args["site"], let site = SearchSite(rawValue: raw),
                  let text = args["query"], let destination = site.url(for: text) else { return nil }
            url = destination
            query = text
        case "open_domain":
            guard args.count == 1, let domain = args["domain"], domain.utf8.count <= 128,
                  domain.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }),
                  !domain.lowercased().contains("xn--"),
                  let destination = DesktopAction.webURL("https://\(domain.lowercased())/"),
                  destination.host == domain.lowercased() else { return nil }
            url = destination
            query = nil
        default: return nil
        }
    }

    var preview: String {
        if let query { return "Search · \(url.host ?? "")\n\(query)" }
        return "Open website?\n\(url.absoluteString)"
    }

    var handsFree: Bool {
        if let query { return HandsFree.search(query) }
        return url.host.map(DesktopTools.knownDomain) == true
    }

    /// Use the running browser's bundle. No clipboard or Chrome scripting permission involved.
    @MainActor func open(mode: ApprovalMode, review: @MainActor (String) async throws -> Void) async throws -> String {
        let workspace = NSWorkspace.shared
        guard let browser = workspace.frontmostApplication, DesktopTools.supportsBrowser(browser.bundleIdentifier),
              let bundle = browser.bundleURL, let host = url.host else { throw Notice("Please focus a supported browser.") }
        let context = DesktopTools.context()
        if mode.needsReview(routine: handsFree) { try await review(preview) }
        try Task.checkCancellation()
        guard workspace.frontmostApplication == browser, !browser.isTerminated, DesktopTools.context() == context
        else { throw Notice("The browser window changed. Cancelled.") }
        let recipient = try await workspace.open([url], withApplicationAt: bundle, configuration: .init())
        guard recipient.processIdentifier == browser.processIdentifier else {
            throw Notice("The browser changed. Check the opened tab.")
        }
        return query == nil ? "Requested · \(host)" : "Search requested · \(host)"
    }
}

/// No dictated paths. Resolve these fixed folders locally, without listing the user's files.
enum FinderFolder: String, CaseIterable {
    case applications = "Applications", downloads = "Downloads", desktop = "Desktop"
    case documents = "Documents", home = "Home", utilities = "Utilities"

    /// Finder's Go menu changes the selected tab's location. A Launch
    /// Services open, in contrast, can create another window for every URL.
    var shortcut: (Int, CGEventFlags) {
        switch self {
        case .applications: return (kVK_ANSI_A, [.maskCommand, .maskShift])
        case .downloads: return (kVK_ANSI_L, [.maskCommand, .maskAlternate])
        case .desktop: return (kVK_ANSI_D, [.maskCommand, .maskShift])
        case .documents: return (kVK_ANSI_O, [.maskCommand, .maskShift])
        case .home: return (kVK_ANSI_H, [.maskCommand, .maskShift])
        case .utilities: return (kVK_ANSI_U, [.maskCommand, .maskShift])
        }
    }

    var url: URL {
        let home = FileManager.default.homeDirectoryForCurrentUser
        switch self {
        case .home: return home
        case .applications: return URL(fileURLWithPath: "/Applications", isDirectory: true)
        case .utilities: return URL(fileURLWithPath: "/System/Applications/Utilities", isDirectory: true)
        case .downloads, .desktop, .documents: return home.appendingPathComponent(rawValue, isDirectory: true)
        }
    }

    @MainActor func open(mode: ApprovalMode, review: @MainActor (String) async throws -> Void) async throws -> String {
        let workspace = NSWorkspace.shared
        guard let finder = workspace.frontmostApplication, finder.bundleIdentifier == "com.apple.finder",
              let bundle = finder.bundleURL else { throw Notice("Please focus Finder.") }
        let original = DesktopTools.frontWindow()
        let context = DesktopTools.context()
        if let original {
            guard original.pid == finder.processIdentifier, AppControl.granted(finder.bundleIdentifier) else {
                throw ControlRequired(bundle: "com.apple.finder")
            }
        }
        if mode.needsReview() { try await review("Finder · \(rawValue)") }
        try Task.checkCancellation()
        guard workspace.frontmostApplication == finder, !finder.isTerminated, DesktopTools.context() == context
        else { throw Notice("The Finder window changed. Cancelled.") }
        let target = url
        let values = try target.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .isAliasFileKey])
        guard values.isDirectory == true, values.isSymbolicLink != true, values.isAliasFile != true
        else { throw Notice("Folder unavailable.") }
        guard DesktopTools.frontWindow() == original else { throw Notice("The Finder window changed. Cancelled.") }
        if let original {
            let app = AXUIElementCreateApplication(original.pid)
            AXUIElementSetMessagingTimeout(app, 0.15)
            guard let focused = BrowserLinks.standardWindow(app), !IsSecureEventInputEnabled(),
                  DesktopTools.frontWindow() == original else { throw Notice("Finish the dialog or focus a Finder folder first.") }
            if let path = BrowserLinks.attribute(focused, kAXDocumentAttribute) as? String,
               let location = URL(string: path), location.isFileURL,
               location.standardizedFileURL.path == target.standardizedFileURL.path { return "Finder · \(rawValue)" }
            let (code, flags) = shortcut
            try DesktopAction.sendShortcut(code: code, flags: flags, expected: original, avoidEditor: true)
        } else {
            // Finder may be frontmost with only its desktop visible.
            _ = try await workspace.open([target], withApplicationAt: bundle, configuration: .init())
        }
        return "Finder · \(rawValue)"
    }
}
