import Foundation

/// User-selected for this process only. This affects review prompts, never the
/// registered tools, argument validation, target checks or macOS permissions.
enum ApprovalMode: CaseIterable {
    case manual, automatic, full

    func needsReview(routine: Bool = true) -> Bool {
        switch self {
        case .manual: return true
        case .automatic: return !routine
        case .full: return false
        }
    }
}

/// Hands-free mode is limited to deterministic, local actions and public navigation.
/// Full page URLs, selected titles and search strings are never added to the voice context.
enum HandsFree {
    static func siteHost(_ value: String) -> String {
        let host = value.lowercased()
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    static func search(_ query: String) -> Bool {
        guard WebRequest.validText(query, limit: 96), query.utf8.count <= 192 else { return false }
        // Ask before sending likely contact details, links, credentials or identifiers.
        guard query.unicodeScalars.allSatisfy({
            CharacterSet.alphanumerics.contains($0) || " .,-+#&'’".unicodeScalars.contains($0)
        }), query.filter(\.isNumber).count < 7 else { return false }
        let words = query.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        let sensitive: Set<Substring> = ["password", "secret", "token", "passcode", "private", "key", "pin",
                                          "account", "payment", "card", "address", "phone", "bank", "ssn", "otp"]
        return !words.isEmpty && !words.contains(where: { sensitive.contains($0) || $0.count > 32 }) &&
            !["密码", "验证码", "密钥", "手机号", "身份证", "银行卡", "住址"].contains(where: query.contains)
    }

    /// Limit automatic link activation to recognizable read-only content paths. This is
    /// deliberately narrower than allowing every same-origin link in a signed-in browser.
    static func link(_ candidate: BrowserLinks.Link, on document: URL?) -> Bool {
        guard let target = candidate.destination, let page = document,
              DesktopAction.webURL(page.absoluteString) != nil,
              let source = page.host, let host = target.host?.lowercased(),
              source.lowercased() == host else { return false }
        if let key = candidate.videoID, key.hasPrefix("youtube/"),
           let components = URLComponents(url: target, resolvingAgainstBaseURL: false),
           components.fragment == nil, components.queryItems?.count == 1,
           components.percentEncodedQuery == "v=" + String(key.dropFirst(8)) { return true }
        guard target.query == nil, target.fragment == nil,
              !target.absoluteString.contains("%"), !target.path.contains("//"),
              target.path.utf8.count <= 256,
              target.path.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "/._-".contains($0)) })
        else { return false }
        let path = target.path.split(separator: "/").map { $0.lowercased() }
        guard !path.isEmpty, !path.contains(where: { $0 == "." || $0 == ".." || $0.isEmpty })
        else { return false }
        switch host {
        case "github.com":
            // Public repository landing pages, issues and read-only source views.
            let reserved = ["account", "apps", "billing", "codespaces", "features", "login", "new", "notifications",
                            "organizations", "orgs", "settings", "sessions", "sponsors", "users", "security", "marketplace"]
            guard path.count >= 2, !reserved.contains(path[0]), !["new","settings","edit"].contains(path[1]) else { return false }
            if path.count == 2 { return true }
            if path.count == 3, path[2] == "issues" { return true }
            if path.count == 4, path[2] == "issues" { return path[3].allSatisfy(\.isNumber) }
            return path.count >= 4 && ["blob", "tree"].contains(path[2])
        case "en.wikipedia.org", "zh.wikipedia.org":
            return path.count == 2 && path[0] == "wiki"
        case "developer.mozilla.org": return path.count >= 3 && path[1] == "docs"
        case "docs.python.org": return path[0].first?.isNumber == true && path.last?.hasSuffix(".html") == true
        case "git-scm.com": return path.first == "book"
        case "arxiv.org": return path.count == 2 && path[0] == "abs"
        case "huggingface.co": return path.count == 2 && !["settings","join","new","login","orgs"].contains(path[0])
        case "www.apple.com": return path.count == 1 && ["iphone", "ipad", "watch", "mac", "airpods"].contains(path[0])
        case "books.toscrape.com": return path[0] == "catalogue" && path.last == "index.html"
        default: return false
        }
    }
}
