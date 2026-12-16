import Foundation

/// Freefall e369e3e, stateless Streamable HTTP. Use a local provider and
/// FREEFALL_DECIDER=local on BOTH the Freefall brain and the MCP process.
/// The remote process controls its own safety checks and may otherwise send
/// frames to its decider. This adapter never requests a frame or changes mode.
enum Freefall {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ text: String) { errorDescription = text }
    }

    struct Endpoint {
        let url: URL
        let token: String

        init?(_ environment: [String: String]) {
            guard let raw = environment["AMPHION_FREEFALL_PORT"], let port = UInt16(raw),
                  port > 0, raw == String(port),
                  let url = URL(string: "http://127.0.0.1:\(port)/mcp"),
                  let token = environment["FREEFALL_MCP_TOKEN"], (32...512).contains(token.utf8.count),
                  token.utf8.allSatisfy({ (33...126).contains($0) }) else { return nil }
            self.url = url
            self.token = token
        }
    }

    static var configured: Bool { Endpoint(ProcessInfo.processInfo.environment) != nil }

    // Raw keyboard commands have no browser target. Scroll coordinates would
    // require importing screen frames. Keep both on the native provider.
    private static let bundles = [
        "Safari": "com.apple.Safari", "Chrome": "com.google.Chrome", "Finder": "com.apple.finder",
        "Notes": "com.apple.Notes", "TextEdit": "com.apple.TextEdit",
        "Calculator": "com.apple.calculator", "Preview": "com.apple.Preview"
    ]

    static var schemas: [[String: Any]] {
        DesktopTools.schemas.filter {
            guard let name = $0["name"] as? String else { return false }
            return name == "open_app" || name == "stop_action"
        }
    }

    private static func app(_ name: String, _ args: [String: String]) throws -> (name: String, line: String) {
        guard name == "open_app", args.count == 1, let name = args["app"], let id = bundles[name]
        else { throw Failure("Freefall 仅支持打开列表中的应用") }
        return (name, "open \"\(id)\"")
    }

    static func summary(_ name: String, _ args: [String: String]) throws -> String {
        let action = try app(name, args)
        return "打开 \(action.name)\n请确认 Freefall 已使用本地模型。云端安全检查可能上传屏幕。"
    }

    private final class LoopbackOnly: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    }

    static func perform(_ name: String, _ args: [String: String]) async throws -> String {
        guard let endpoint = Endpoint(ProcessInfo.processInfo.environment) else {
            throw Failure("请设置本地 Freefall MCP 端口和至少 32 位的密钥")
        }
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 40
        let network = URLSession(configuration: config, delegate: LoopbackOnly(), delegateQueue: nil)
        defer { network.invalidateAndCancel() }
        return try await invoke(name, args, at: endpoint) { request in
            let (bytes, response) = try await network.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.url == endpoint.url,
                  http.value(forHTTPHeaderField: "Mcp-Session-Id") == nil else {
                throw Failure("需要无状态的本地 Freefall MCP 服务")
            }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 65_536 else { throw Failure("Freefall 响应过长") }
                data.append(byte)
            }
            return (http.statusCode, http.mimeType ?? "", data)
        }
    }

    typealias Reply = (status: Int, mime: String, data: Data)
    typealias JSON = [String: Any]
    private static let version = "2025-06-18"

    /// Each permission grants one line and one POST to tools/call. No replay
    /// after cancellation, stale acknowledgements, transport loss or timeout.
    static func invoke(_ name: String, _ args: [String: String], at endpoint: Endpoint,
                       send: (URLRequest) async throws -> Reply) async throws -> String {
        let action = try app(name, args)
        var dispatched = false
        func post(_ method: String, _ params: JSON, notify: Bool = false) async throws -> JSON {
            let id = UUID().uuidString
            var body: JSON = ["jsonrpc": "2.0", "method": method, "params": params]
            if !notify { body["id"] = id }
            var request = URLRequest(url: endpoint.url, timeoutInterval: method == "tools/call" ? 40 : 4)
            request.httpMethod = "POST"
            request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if method != "initialize" {
                request.setValue(version, forHTTPHeaderField: "MCP-Protocol-Version")
            }
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            try Task.checkCancellation()
            if method == "tools/call" { dispatched = true }
            let reply = try await send(request)
            try Task.checkCancellation()
            if notify {
                guard reply.status == 202 else { throw Failure("握手失败") }
                return [:]
            }
            return try result(reply, id: id)
        }

        do {
            let info = try await post("initialize", [
                "protocolVersion": version, "capabilities": JSON(),
                "clientInfo": ["name": "AmphionLive", "version": "0.1"]
            ])
            guard info["protocolVersion"] as? String == version,
                  (info["serverInfo"] as? JSON)?["name"] as? String == "freefall",
                  (info["capabilities"] as? JSON)?["tools"] is JSON else { throw Failure("握手失败") }
            _ = try await post("notifications/initialized", [:], notify: true)
            let result = try await post("tools/call", [
                "name": "freefall_act", "arguments": ["lines": [action.line]]
            ])
            let outcome = try status(result, for: action.line)
            if outcome == "ok" {
                // Freefall returns "(ok)" even in dry-run for open (no key/mouse events).
                return "已派发到 Freefall · dry-run 只模拟，请自行核对 \(action.name) 是否打开"
            }
            return "Freefall dry-run · 仅模拟打开 \(action.name)"
        } catch {
            try Task.checkCancellation()
            // Never relay server text, credentials or request metadata to the model.
            throw Failure(dispatched ? "Freefall 未确认执行结果，请先核对，避免重复派发" : "Freefall MCP 握手失败，未派发")
        }
    }

    private static func result(_ reply: Reply, id: String) throws -> JSON {
        let invalid = Failure("无效的 Freefall 响应")
        guard reply.status == 200 else { throw invalid }
        let data: Data
        switch reply.mime {
        case "application/json":
            data = reply.data
        case "text/event-stream":
            // The stateless server emits one JSON-RPC reply. Ignore SSE framing
            // and comments, reject multiple independent results.
            guard let text = String(data: reply.data, encoding: .utf8) else { throw invalid }
            let parts = text.split(whereSeparator: \.isNewline).filter { $0.hasPrefix("data:") }
            data = Data(parts.map { $0.dropFirst(5) }.joined(separator: "\n").utf8)
        default: throw invalid
        }
        guard let message = try JSONSerialization.jsonObject(with: data) as? JSON,
              message["jsonrpc"] as? String == "2.0", message["id"] as? String == id,
              message["error"] == nil, let result = message["result"] as? JSON
        else { throw invalid }
        return result
    }

    private static func status(_ result: JSON, for line: String) throws -> String {
        let invalid = Failure("无效的 Freefall 回执")
        guard result["isError"] == nil || result["isError"] as? Bool == false,
              let blocks = result["content"] as? [JSON], blocks.count == 1,
              blocks[0]["type"] as? String == "text", let text = blocks[0]["text"] as? String
        else { throw invalid }
        // FastMCP's list[str] may also be represented as a JSON array.
        let list = (try? JSONDecoder().decode([String].self, from: Data(text.utf8))) ?? [text]
        if let structured = result["structuredContent"] {
            guard (structured as? JSON)?["result"] as? [String] == list else { throw invalid }
        }
        for status in ["ok", "ok, simulated", "ok, simulated, would ask user", "ok, would ask user"] {
            if list == ["\(line) (\(status))"] { return status }
        }
        throw invalid
    }
}
