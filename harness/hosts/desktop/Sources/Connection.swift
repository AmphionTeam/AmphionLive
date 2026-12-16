import Foundation

typealias Message = [String: Any]

private final class LocalOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// All outbound data goes through one bounded FIFO, including tool receipts.
/// If transport falls behind, disconnect instead of replaying stale commands.
@MainActor
final class Connection {
    nonisolated static let hostedModel = "AmphionLive-1.0"
    nonisolated static let model = "AmphionLive-VoiceControl-9B"
    static let shortModel = "VoiceControl-9B"
    typealias Packet = URLSessionWebSocketTask.Message
    private let network: URLSession
    private let socket: URLSessionWebSocketTask
    private var reader: Task<Void, Never>?
    private var writer: Task<Void, Never>?
    private var deadline: Task<Void, Never>?
    private var pending = [Packet]()
    private var closed = false
    var onEvent: (Message) -> Void = { _ in }
    var onError: (String) -> Void = { _ in }

    nonisolated static func valid(token: String, port: Int?) -> Bool {
        (1...65535).contains(port ?? 0) && (24...256).contains(token.utf8.count) &&
            token.utf8.allSatisfy { (33...126).contains($0) }
    }

    init(token: String, port: Int) throws {
        guard Self.valid(token: token, port: port),
              let url = URL(string: "ws://127.0.0.1:\(port)/v1/voice-control") else {
            throw Notice("请填写本地端口和至少 24 位的会话密钥。")
        }
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        network = URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        socket = network.webSocketTask(with: request)
        socket.maximumMessageSize = 32_768
    }

    func start(lang: String, tools: [Message], model: String, context: [Message]? = nil) {
        socket.resume()
        var initial: Message = ["type": "session.start", "model": model, "lang": lang, "session_tools": tools]
        if let context {
            initial["context_tools"] = context
            initial["tool_progress"] = true
        }
        send(initial)
        deadline = Task {
            try? await Task.sleep(for: .seconds(180))
            if !Task.isCancelled { fail("连接超时，请检查语音服务。") }
        }
        reader = Task {
            do {
                while !Task.isCancelled {
                    let packet = try await socket.receive()
                    guard case .string(let text) = packet,
                          let json = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? Message
                    else { throw Notice("无法读取返回事件") }
                    if closed { return }
                    if json["type"] as? String == "session.ready" { deadline?.cancel() }
                    onEvent(json)
                }
            } catch {
                fail("连接已断开。请检查本地隧道、密钥和服务状态。")
            }
        }
    }

    func send(_ object: Message) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
              let value = String(data: data, encoding: .utf8) else { fail("消息格式错误"); return }
        enqueue(.string(value))
    }

    func enqueue(_ packet: Packet) {
        guard !closed else { return }
        guard pending.count < 20 else { fail("音频发送积压，已停止会话。"); return }
        pending.append(packet)
        guard writer == nil else { return }
        writer = Task {
            defer { writer = nil }
            while !closed && !pending.isEmpty {
                let first = pending.removeFirst()
                do { try await socket.send(first) }
                catch { fail("无法发送数据，已停止会话。"); return }
            }
        }
    }

    private func fail(_ message: String) {
        if !closed { close(); onError(message) }
    }

    func close() {
        closed = true
        deadline?.cancel()
        reader?.cancel()
        writer?.cancel()
        pending.removeAll()
        socket.cancel(with: .goingAway, reason: nil)
        network.invalidateAndCancel()
    }
}
