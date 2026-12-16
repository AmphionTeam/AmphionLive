import AppKit

/// Use a disposable configuration and the signed bundle's real local host.
/// No browser interaction, model, microphone or persistent registration.
@main @MainActor
struct PortalTests {
    static func main() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let launcher = DesktopRegistration(model: Connection.model, endpoint: "ws://127.0.0.1:28768/v1/voice-control",
                                           apiKey: String(repeating: "x", count: 32))
        let settings = DesktopSettings(directory: dir, launcher: launcher)
        let session = Session()
        session.settings = settings
        session.language = "en"
        let portal = WebControls(settings: settings)
        defer { portal.close() }
        portal.observe(session)
        let route = try await portal.start()
        let url = try route.url(language: session.language)
        let next = try await portal.start()
        precondition(url.path == "/app" && url.host == "localhost" && next.port == route.port)
        let origin = "http://127.0.0.1:\(route.port)"
        let client = URLSession(configuration: .ephemeral)
        defer { client.invalidateAndCancel() }
        let (index, _) = try await client.data(from: URL(string: origin + "/app/")!)
        precondition(String(decoding: index, as: UTF8.self).contains("controlDesktop"))
        func call(_ path: String, body: Message? = nil) async throws -> Message {
            var request = URLRequest(url: URL(string: origin + "/control/" + path)!)
            request.setValue(route.control, forHTTPHeaderField: "X-AmphionLive-Control")
            if let body {
                request.httpMethod = "PUT"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.setValue(origin, forHTTPHeaderField: "Origin")
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
            }
            let (data, response) = try await client.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200, let result = try JSONSerialization.jsonObject(with: data) as? Message,
                  result["apiKey"] == nil else { throw Notice("Unexpected portal response.") }
            return result
        }
        let initial = try await call("desktop-model")
        precondition(initial["temporary"] as? Bool == true && initial["endpoint"] as? String == launcher.endpoint)
        session.selectLanguage("zh")
        let lang = try await call("desktop-language")
        precondition(lang["language"] as? String == "zh-CN")
        _ = try await call("desktop-language", body: ["language":"en"])
        let key = String(repeating: "y", count: 32)
        _ = try await call("desktop-model", body: ["model":Connection.hostedModel, "endpoint":"ws://127.0.0.1:8769/v1/voice-control", "apiKey":key])
        let deadline = ContinuousClock.now + .seconds(5)
        while !session.hosted && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(100)) }
        precondition(session.hosted && session.port == "8769" && session.token == key && session.language == "en")
        session.phase = .live
        _ = try await call("desktop-model", body: ["reset":true])
        portal.refresh(session)
        precondition(session.hosted && session.token == key)
        session.stop()
        portal.refresh(session)
        precondition(!session.hosted && session.port == "28768" && session.token == launcher.apiKey)
        precondition(!session.microphone && !session.vision && session.approvalMode == .manual)
        print("PASS real AmphionLive portal, one server, private registration, two-way language sync, live session isolation and reset")
    }
}
