import Foundation

/// The authenticated portal writes a private, endpoint-bound registration.
/// The orb reads the same file. Keys never appear in a portal response.
struct DesktopRegistration: Codable, Equatable {
    let model: String
    let endpoint: String
    let apiKey: String

    var port: Int? {
        guard let value = URL(string: endpoint)?.port,
              endpoint == "ws://127.0.0.1:\(value)/v1/voice-control",
              Connection.valid(token: apiKey, port: value),
              [Connection.model, Connection.hostedModel].contains(model) else { return nil }
        return value
    }
}

struct DesktopSettings {
    let file: URL
    let launcher: DesktopRegistration?
    let manager = FileManager.default

    init(directory: URL, launcher: DesktopRegistration?) {
        file = directory.appendingPathComponent(".desktop-connection.json")
        self.launcher = launcher?.port != nil ? launcher : nil
    }

    static func local() -> Self {
        let env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser
        let directory: URL
        if let path = env["AMPHIONLIVE_CONFIG"], !path.isEmpty {
            directory = URL(fileURLWithPath: path).deletingLastPathComponent()
        } else {
            let config = env["XDG_CONFIG_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, relativeTo: home) }
            directory = (config ?? home.appendingPathComponent(".config")).appendingPathComponent("amphionlive")
        }
        let port = env["AMPHION_PORT"] ?? "8768"
        let temporary = DesktopRegistration(model: Connection.model, endpoint: "ws://127.0.0.1:\(port)/v1/voice-control",
                                            apiKey: env["AMPHION_TOKEN"] ?? "")
        return Self(directory: directory, launcher: temporary)
    }

    enum Invalid: Error { case settings }

    var languageFile: URL { file.deletingLastPathComponent().appendingPathComponent(".desktop-language.json") }
    struct Stamp: Equatable {
        let inode: ino_t
        let time: time_t
        let nanos: Int
        let permissions: mode_t
        init(_ file: URL) {
            var s = stat()
            _ = lstat(file.path, &s)
            inode = s.st_ino; time = s.st_mtimespec.tv_sec; nanos = s.st_mtimespec.tv_nsec
            permissions = s.st_mode
        }
    }
    var revision: [Stamp] { [file, languageFile].map(Stamp.init) }

    func language() throws -> String? {
        guard let data = try readPrivate(languageFile) else { return nil }
        let preferences = try JSONDecoder().decode([String:String].self, from: data)
        switch preferences["language"] {
        case "en": return "en"
        case "zh-CN": return "zh"
        default: throw Invalid.settings
        }
    }

    func setLanguage(_ value: String) throws {
        guard ["zh", "en"].contains(value) else { throw Invalid.settings }
        try save(JSONEncoder().encode(["language":value == "zh" ? "zh-CN" : "en"]), to: languageFile)
    }

    func saved() throws -> DesktopRegistration? {
        guard let bytes = try readPrivate(file) else { return nil }
        guard let record = try? JSONDecoder().decode(DesktopRegistration.self, from: bytes), record.port != nil
        else { throw Invalid.settings }
        return record
    }

    private func readPrivate(_ file: URL) throws -> Data? {
        let descriptor = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if descriptor < 0 && errno == ENOENT { return nil }
        guard descriptor >= 0 else { throw Invalid.settings }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(),
              info.st_mode & 0o077 == 0, info.st_size <= 4096,
              let bytes = try handle.read(upToCount: 4097), bytes.count <= 4096
        else { throw Invalid.settings }
        return bytes
    }

    private func save(_ bytes: Data, to file: URL) throws {
        let folder = file.deletingLastPathComponent()
        try manager.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let temp = folder.appendingPathComponent(".desktop-\(UUID().uuidString).tmp")
        let descriptor = open(temp.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw Invalid.settings }
        defer { _ = unlink(temp.path) }
        let output = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        try output.write(contentsOf: bytes)
        try output.close()
        guard rename(temp.path, file.path) == 0 else { throw Invalid.settings }
    }
}
