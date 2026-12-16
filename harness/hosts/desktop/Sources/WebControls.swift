import AppKit

/// Open the normal AmphionLive portal in the default browser. One loopback
/// serve.mjs child belongs to the orb, with no WebView or custom web bridge.
@MainActor final class WebControls {
    private let settings: DesktopSettings
    private var host: Process?
    private var input: Pipe?
    private var route: Route?
    private var launching = false
    private var watch: Task<Void, Never>?
    private var revision: [DesktopSettings.Stamp]?

    struct Route: Decodable {
        let port: Int
        let control: String

        func url(language: String) throws -> URL {
            guard (1...65535).contains(port), control.utf8.count == 32,
                  control.utf8.allSatisfy({ (65...90).contains($0) || (97...122).contains($0) ||
                      (48...57).contains($0) || $0 == 45 || $0 == 95 }) else { throw DesktopSettings.Invalid.settings }
            let lang = language == "zh" ? "zh-CN" : "en"
            return URL(string: "http://localhost:\(port)/app/?lang=\(lang)#control=\(control)&settings=desktop")!
        }
    }

    init(settings: DesktopSettings) { self.settings = settings }

    func observe(_ session: Session) {
        refresh(session)
        watch?.cancel()
        watch = Task { [weak self, weak session] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                guard let self, let session else { return }
                self.refresh(session)
            }
        }
    }

    /// Changes made while live wait for the idle panel or the next connection.
    func refresh(_ session: Session) {
        guard session.phase == .idle else { return }
        let stamp = settings.revision
        guard revision != stamp else { return }
        revision = stamp
        session.loadRegistration()
    }

    func show(_ session: Session) {
        guard !launching else { return }
        launching = true
        Task {
            defer { launching = false }
            do {
                let route = try await start()
                let url = try route.url(language: session.language)
                guard NSWorkspace.shared.open(url) else { throw DesktopSettings.Invalid.settings }
            } catch {
                session.status = session.tr("Couldn’t open AmphionLive Web. Check Node.js 22.19 or later.",
                                            "无法打开 AmphionLive 网页端，请检查 Node.js 22.19 或更高版本。")
            }
        }
    }

    func start() async throws -> Route {
        if host?.isRunning == true, let route { return route }
        stopHost()
        let fm = FileManager.default
        let paths = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/opt/homebrew/opt/node@24/bin/node",
                     "/usr/local/opt/node@24/bin/node", "/opt/homebrew/opt/node@22/bin/node", "/usr/local/opt/node@22/bin/node"]
        guard let node = paths.first(where: fm.isExecutableFile(atPath:)),
              let script = Bundle.main.url(forResource: "serve", withExtension: "mjs", subdirectory: "Portal/harness/hosts/web")
        else { throw DesktopSettings.Invalid.settings }
        let child = Process()
        let out = Pipe(), lifetime = Pipe()
        child.executableURL = URL(fileURLWithPath: node)
        child.arguments = [script.path, "--port", "0", "--no-open", "--desktop-portal"]
        child.currentDirectoryURL = script.deletingLastPathComponent()
        let env = ProcessInfo.processInfo.environment
        // No microphone data, session tokens, vision keys or Node preload hooks.
        var allowed = env.filter { ["HOME", "TMPDIR", "USER", "LOGNAME", "LANG", "XDG_CONFIG_HOME", "AMPHIONLIVE_CONFIG"].contains($0.key) }
        // Pass only a location, even if a custom config directory was used.
        if settings.file != DesktopSettings.local().file {
            allowed["HOME"] = settings.file.deletingLastPathComponent().path
            allowed.removeValue(forKey: "XDG_CONFIG_HOME")
            allowed["AMPHIONLIVE_CONFIG"] = settings.file.deletingLastPathComponent().appendingPathComponent("config.json").path
        }
        allowed["PATH"] = [URL(fileURLWithPath: node).deletingLastPathComponent().path, "/opt/homebrew/bin",
                           "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
                           fm.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path].joined(separator: ":")
        if let temporary = settings.launcher {
            allowed["AMPHIONLIVE_DESKTOP_MODEL"] = temporary.model
            allowed["AMPHIONLIVE_DESKTOP_ENDPOINT"] = temporary.endpoint
        }
        child.environment = allowed
        child.standardOutput = out
        child.standardInput = lifetime
        child.standardError = FileHandle.nullDevice
        try child.run()
        host = child
        input = lifetime
        let timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            if self?.host === child, self?.route == nil { self?.stopHost() }
        }
        defer { timeout.cancel() }
        let data = await Task.detached { () -> Data in
            var buffer = Data()
            while buffer.count <= 256 {
                let part = out.fileHandleForReading.availableData
                if part.isEmpty { break }
                buffer.append(part)
                if let end = buffer.firstIndex(of: 10) { return Data(buffer[..<end]) }
            }
            return Data()
        }.value
        guard child.isRunning, host === child, data.count <= 256,
              let result = try? JSONDecoder().decode(Route.self, from: data),
              (try? result.url(language: "en")) != nil else {
            if host === child { stopHost() }
            throw DesktopSettings.Invalid.settings
        }
        route = result
        return result
    }

    private func stopHost() {
        try? input?.fileHandleForWriting.close()
        input = nil
        if let host, host.isRunning { host.terminate() }
        host = nil
        route = nil
    }

    func close() {
        watch?.cancel()
        watch = nil
        stopHost()
    }
}
