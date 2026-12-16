import AppKit

struct Notice: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

/// Only these coarse labels can leave Desktop. Unknown applications share a minimal profile.
/// Names of documents, window titles, bundle paths and browser URLs never enter the voice prompt.
enum AppProfile: String, CaseIterable {
    case chrome = "Chrome", safari = "Safari", browser = "Browser", finder = "Finder"
    case notes = "Notes", textEdit = "TextEdit", preview = "Preview", calculator = "Calculator", other = "Other"

    init(bundle: String?) {
        switch bundle {
        case "com.google.Chrome": self = .chrome
        case "com.apple.Safari": self = .safari
        case "org.mozilla.firefox", "com.microsoft.edgemac", "com.brave.Browser", "company.thebrowser.Browser": self = .browser
        case "com.apple.finder": self = .finder
        case "com.apple.Notes": self = .notes
        case "com.apple.TextEdit": self = .textEdit
        case "com.apple.Preview": self = .preview
        case "com.apple.calculator": self = .calculator
        default: self = .other
        }
    }

    var isBrowser: Bool { self == .chrome || self == .safari || self == .browser }

    func permits(_ name: String) -> Bool {
        switch name {
        case "open_app", "open_website", "stop_action": return true
        case "scroll": return isBrowser || [.finder, .preview, .textEdit, .notes].contains(self)
        case "show_find": return permits("scroll")
        case "new_tab", "new_window", "browser_navigation", "close_window": return isBrowser || self == .finder
        case "close_tab", "switch_to_tab", "video_playback": return self == .chrome
        case "browser_tab", "reload_page", "scroll_edge", "open_link", "open_video": return isBrowser
        case "zoom": return isBrowser || self == .preview
        case "change_page": return self == .preview
        case "finder_view", "open_folder": return self == .finder
        case "search_web", "open_domain", "open_named_link": return isBrowser
        default: return false
        }
    }

    @MainActor static var current: AppProfile {
        AppProfile(bundle: NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
    }
}

/// Retain the process identity only on-device. Two windows in the same app share one voice
/// prompt. Individual approvals bind to a specific window in the action provider.
struct AppFocus: Equatable {
    let profile: AppProfile
    let pid: pid_t

    @MainActor static func current() -> AppFocus {
        let front = NSWorkspace.shared.frontmostApplication
        return AppFocus(profile: AppProfile(bundle: front?.bundleIdentifier), pid: front?.processIdentifier ?? 0)
    }

    var tools: [[String: Any]] { DesktopTools.tools(for: profile) }
    var names: [String] { tools.compactMap { $0["name"] as? String } }
}
