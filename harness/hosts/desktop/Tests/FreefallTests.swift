import Foundation

/// In-memory transport only. These tests never contact an MCP server.
@main
struct FreefallTests {
    typealias JSON = [String: Any]
    static let sample = String(repeating: "t", count: 32)
    static func endpoint(_ port: String = "8766", _ token: String = sample) -> Freefall.Endpoint? {
        Freefall.Endpoint(["AMPHION_FREEFALL_PORT": port, "FREEFALL_MCP_TOKEN": token])
    }

    enum Fixture {
        case json, sse, simulated, wrongServer, auth, redirect, wrongID, malformed,
             denied, toolError, disconnect, conflictingResult, stopBefore, stopAfter
    }

    /// One invocation owns all its requests. Verify request bodies and the
    /// number of attempts even when an acknowledgement is ambiguous.
    static func check(_ test: Fixture, expectedAttempts: Int, success: Bool = false) async {
        var methods = [String]()
        do {
            let status = try await Freefall.invoke("open_app", ["app": "Chrome"], at: endpoint()!) { request in
                precondition(request.httpMethod == "POST" && request.url?.absoluteString == "http://127.0.0.1:8766/mcp")
                precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + sample)
                precondition(request.value(forHTTPHeaderField: "Accept") == "application/json, text/event-stream")
                let call = try JSONSerialization.jsonObject(with: request.httpBody!) as! JSON
                let method = call["method"] as! String
                methods.append(method)
                let params = call["params"] as! JSON
                precondition(call["jsonrpc"] as? String == "2.0")
                var id = call["id"] as? String
                var result: JSON
                switch method {
                case "initialize":
                    if test == .auth { return (401, "", Data()) }
                    guard let version = params["protocolVersion"] as? String, version == "2025-06-18" else {
                        preconditionFailure()
                    }
                    result = ["protocolVersion": version,
                              "serverInfo": ["name": test == .wrongServer ? "untrusted" : "freefall"],
                              "capabilities": ["tools": JSON()]]
                case "notifications/initialized":
                    precondition(id == nil)
                    if test == .stopBefore { withUnsafeCurrentTask { $0?.cancel() } }
                    return (202, "", Data())
                case "tools/call":
                    precondition(params["name"] as? String == "freefall_act")
                    precondition(request.value(forHTTPHeaderField: "MCP-Protocol-Version") == "2025-06-18")
                    let args = params["arguments"] as! JSON
                    let line = "open \"com.google.Chrome\""
                    precondition(args.count == 1 && args["lines"] as? [String] == [line])
                    if test == .stopAfter { withUnsafeCurrentTask { $0?.cancel() } }
                    if test == .disconnect { throw URLError(.networkConnectionLost) }
                    if test == .redirect { return (307, "", Data()) }
                    if test == .malformed { return (200, "application/json", Data("not-json".utf8)) }
                    if test == .wrongID { id = "stale" }
                    let label = test == .denied ? "denied: private data" : (test == .simulated ? "ok, simulated" : "ok")
                    let ack = "\(line) (\(label))"
                    var text = ack
                    if test == .json { text = String(decoding: try JSONEncoder().encode([ack]), as: UTF8.self) }
                    result = ["content": [["type": "text", "text": text]], "isError": test == .toolError,
                              "structuredContent": ["result": [test == .conflictingResult ? "different" : ack]]]
                default:
                    preconditionFailure("Unexpected Freefall command")
                }
                let data = try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id!, "result": result])
                if test == .sse {
                    return (200, "text/event-stream", Data((": ping\r\nevent: message\r\ndata: " +
                                                              String(decoding: data, as: UTF8.self) + "\r\n\r\n").utf8))
                }
                return (200, "application/json", data)
            }
            precondition(success && status.contains("dry-run"))
            precondition(status.contains(test == .simulated ? "仅模拟" : "已派发"))
        } catch {
            precondition(!success && !error.localizedDescription.contains("private data"))
            if test == .stopBefore || test == .stopAfter { precondition(error is CancellationError) }
        }
        precondition(methods == Array(["initialize", "notifications/initialized", "tools/call"].prefix(expectedAttempts)))
    }

    static func main() async throws {
        precondition(Freefall.Endpoint([:]) == nil)
        for port in ["", "0", "-1", "65536", "1@host", "8766/path", " 123", "8766\n", "0008"] {
            precondition(endpoint(port) == nil)
        }
        for token in ["short", sample + "\r\n", sample + " ", sample + "é"] {
            precondition(endpoint("8766", token) == nil)
        }
        let schemas = Freefall.schemas
        precondition(schemas.compactMap { $0["name"] as? String } == ["open_app", "stop_action"])
        let params = schemas[0]["parameters"] as! JSON
        let properties = params["properties"] as! JSON
        let choices = (properties["app"] as! JSON)["enum"] as! [String]
        precondition(choices.count == 7)
        for choice in choices {
            let summary = try Freefall.summary("open_app", ["app": choice])
            precondition(summary.contains(choice) && summary.contains("屏幕"))
        }
        for (name, args) in [("open_app", ["app": "Finder\npress cmd+q"]),
                             ("open_app", ["app": "Terminal"]),
                             ("open_app", ["app": "Chrome", "lines": "press cmd+q"]),
                             ("browser_tab", ["direction": "next"]), ("scroll", ["direction": "down"]),
                             ("delegate", ["text": "open"]), ("stop_action", [:])] {
            precondition((try? Freefall.summary(name, args)) == nil)
            let status = try? await Freefall.invoke(name, args, at: endpoint()!) { _ in
                preconditionFailure("Invalid call reached transport")
            }
            precondition(status == nil)
        }
        for fixture in [Fixture.sse, .json, .simulated] {
            await check(fixture, expectedAttempts: 3, success: true)
        }
        for fixture in [Fixture.wrongServer, .auth] { await check(fixture, expectedAttempts: 1) }
        for fixture in [Fixture.redirect, .wrongID, .malformed, .denied, .toolError, .disconnect, .conflictingResult] {
            await check(fixture, expectedAttempts: 3)
        }
        await Task { await check(.stopBefore, expectedAttempts: 2) }.value
        await Task { await check(.stopAfter, expectedAttempts: 3) }.value
        print("Freefall tests passed. Fixed app allowlist, loopback auth, JSON/SSE, dry-run, failures and cancellation without retry.")
    }
}
