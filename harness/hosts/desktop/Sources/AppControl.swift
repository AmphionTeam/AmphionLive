import AppKit
import ApplicationServices

struct ControlRequired: Error {
    let bundle: String
}

/// A limited grant for Chrome never implies control of Finder, or vice versa.
/// Ask macOS only about a supported bundle that the user brought to the front.
enum AppControl {
    // The 27.3 SDK adds kAXTrustedCheckOptionTargetBundleIdentifier. Resolve that public
    // constant at runtime so the app can still be built with earlier SDKs.
    static let targetKey: String? = {
        guard #available(macOS 27.3, *),
              let handle = dlopen(nil, RTLD_LAZY) else { return nil }
        defer { dlclose(handle) }
        guard let address = dlsym(handle, "kAXTrustedCheckOptionTargetBundleIdentifier") else { return nil }
        return address.assumingMemoryBound(to: Unmanaged<CFString>.self).pointee.takeUnretainedValue() as String
    }()

    static func supported(_ bundle: String?) -> String? {
        guard let bundle, AppProfile(bundle: bundle) != .other else { return nil }
        return bundle
    }

    static func options(_ bundle: String?, prompt: Bool, key: String? = targetKey) -> [String: Any] {
        var result: [String: Any] = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt]
        if let key, let target = supported(bundle) { result[key] = target }
        return result
    }

    static func granted(_ bundle: String?) -> Bool {
        guard let target = supported(bundle) else { return false }
        if AXIsProcessTrusted() { return true }
        guard targetKey != nil else { return false }
        return AXIsProcessTrustedWithOptions(options(target, prompt: false) as CFDictionary)
    }

    @MainActor static var frontAllowed: Bool {
        granted(NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
    }

    /// Only invoked by the setup panel after the user clicks App control.
    @MainActor static func request(_ target: String?) {
        _ = AXIsProcessTrustedWithOptions(options(target, prompt: true) as CFDictionary)
    }
}
