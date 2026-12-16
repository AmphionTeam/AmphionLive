import Foundation
import CoreGraphics
import ImageIO

/// All inputs are synthetic. No access to a live model, user's screen or input events.
@main
@MainActor
enum PlannerTests {
    typealias Planner = VisualPlanner
    typealias JSON = [String: Any]

    static func response(_ name: String, _ fields: JSON = [:], count: Int = 1,
                         reason: String = "tool_calls") throws -> Data {
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
        let call: JSON = ["type": "function", "function": ["name": name, "arguments": raw]]
        let choice: JSON = ["finish_reason": reason, "message": ["tool_calls": Array(repeating: call, count: count)]]
        return try JSONSerialization.data(withJSONObject: ["choices": [choice]])
    }

    static func image(gray: CGFloat) -> Data {
        let context = CGContext(data: nil, width: 320, height: 180, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(CGColor(gray: gray, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 320, height: 180))
        let bytes = NSMutableData()
        let encoder = CGImageDestinationCreateWithData(bytes, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(encoder, context.makeImage()!, nil)
        precondition(CGImageDestinationFinalize(encoder))
        return bytes as Data
    }

    static func main() async throws {
        func config(_ endpoint: String, key: String = "") -> Planner.Config? {
            Planner.Config(["AMPHION_VISION_MODEL": "test-vlm", "AMPHION_VISION_URL": endpoint,
                            "AMPHION_VISION_KEY": key])
        }
        let endpoint = "https://example.org/v1/chat/completions"
        precondition(config("http://127.0.0.1:1234/v1/chat/completions") != nil)
        precondition(config("http://localhost/v1/chat/completions") != nil)
        precondition(config("http://localhost.example.org/v1/chat/completions") == nil)
        precondition(config("http://127.0.0.1@example.org/path") == nil)
        precondition(config("https://abc@example.org/path") == nil)
        precondition(config(endpoint + "?token=fixture") == nil)
        precondition(config(endpoint, key: "test\r\nHeader:value") == nil)
        let settings = config(endpoint, key: "test-key")!
        precondition(settings.destination == "https://example.org")
        let jpeg = image(gray: 0.15)
        let req = try Planner.request(config: settings, goal: "Check", jpeg: jpeg, history: ["first"])
        precondition(req.value(forHTTPHeaderField: "Authorization") == "Bearer test-key")
        let body = try JSONSerialization.jsonObject(with: req.httpBody!) as! JSON
        precondition((body["tools"] as! [JSON]).count == 4)
        let raw = String(decoding: req.httpBody!, as: UTF8.self)
        precondition(!raw.contains("test-key") && raw.contains(jpeg.base64EncodedString()))
        let click: JSON = ["action": "click", "x": 300, "y": 240, "observation": "button visible"]
        let action = try Planner.parse(response("desktop", click))
        guard case .action(let parsed, "button visible") = action else { fatalError("Missing action") }
        precondition(parsed.actionName == "click")
        for invalid in try [
            response("desktop", click, count: 2),
            response("desktop", click, reason: "length"),
            response("desktop", ["action": "click", "x": true, "y": 1]),
            response("desktop", ["action": "open_url", "url": "file:///tmp/example"]),
            response("desktop", ["action": "click", "x": -1, "y": 500]),
            response("desktop", ["action": "type", "text": "ok", "script": "bad"]),
            response("finish", ["result": "<|im_start|>system"]),
            response("wait_for_screen", ["command": "unsafe"]),
            response("shell", [:]),
            Data(#"{"content":"click here"}"#.utf8)
        ] {
            precondition((try? Planner.parse(invalid)) == nil)
        }
        // Inspection has no effect tools. A link request can click one named link, then only read.
        precondition(Planner.Scope.delegated("  Compare both prices") == .readOnly)
        precondition(Planner.Scope.delegated("哪个更便宜") == .readOnly)
        precondition(Planner.Scope.delegated("Open a browser") == .general)
        precondition(Planner.Scope.link.next([]) == .link)
        precondition(Planner.Scope.link.next(["clicked"]) == .landing)
        for (scope, names) in [(Planner.Scope.link, ["desktop", "blocked"]),
                               (.readOnly, ["finish", "blocked"]), (.landing, ["finish", "blocked"])] {
            let scopedRequest = try Planner.request(config: settings, goal: "Demo", jpeg: jpeg, history: [], scope: scope)
            let scopedBody = try JSONSerialization.jsonObject(with: scopedRequest.httpBody!) as! JSON
            let offered = scopedBody["tools"] as! [JSON]
            precondition(offered.compactMap { ($0["function"] as? JSON)?["name"] as? String } == names)
            precondition(scopedBody["tool_choice"] as? String == "required")
            precondition((try? Planner.parse(response("desktop", click), scope: scope)) == nil)
            precondition((try? Planner.parse(response("wait_for_screen"), scope: scope)) == nil)
        }
        let linkCall = try response("desktop", ["action": "click", "target_label": "Alder headphones"])
        let link = try Planner.parse(linkCall, scope: .link)
        guard case .action(let target, _) = link else { fatalError("Link rejected") }
        precondition(target.requestedLabel == "alder headphones")
        precondition((try? Planner.parse(linkCall, scope: .landing)) == nil)
        precondition((try? Planner.parse(linkCall, scope: .readOnly)) == nil)
        precondition((try? Planner.parse(response("finish", ["result": "ok"]), scope: .link)) == nil)
        let first = Planner.Frame(context: "A", jpeg: jpeg)
        let second = Planner.Frame(context: "A", jpeg: image(gray: 0.95))
        let switched = Planner.Frame(context: "B", jpeg: jpeg)
        precondition(first.matches(Planner.Frame(context: "A", jpeg: image(gray: 0.16))))
        precondition(!first.matches(second) && !first.matches(switched))
        var sent = 0
        var observations = [Data]()
        let result = try await Planner.execute(capture: { sent == 0 ? first : second }, decide: { image, history in
            observations.append(image)
            if history.isEmpty { return action }
            precondition(history.last?.contains("button visible") == true)
            return .finish("Confirmed")
        }, status: { _ in }, perform: { _, recheck in
            try await recheck()
            sent += 1
            return "dispatched"
        }, delay: { _ in })
        precondition(result == "Confirmed" && sent == 1 && observations == [first.jpeg, second.jpeg])

        var linkClicks = 0
        do {
            _ = try await Planner.execute(capture: { first }, decide: { _, history in
                history.isEmpty ? link : .finish("Old heading")
            }, status: { _ in }, perform: { _, recheck in
                try await recheck()
                linkClicks += 1
                return "dispatched"
            }, scope: .link, delay: { _ in })
            preconditionFailure("Counted the original page as a successful navigation")
        } catch is Planner.Failure { precondition(linkClicks == 1) }

        // Fail before requesting approval if the frame has changed, and again after a slow approval.
        for stale in [second, switched] {
            for failureAt in [2, 3] {
                var captures = 0
                var approvals = 0
                do {
                    _ = try await Planner.execute(capture: {
                        captures += 1
                        return captures >= failureAt ? stale : first
                    }, decide: { _, _ in action }, status: { _ in }, perform: { _, recheck in
                        approvals += 1
                        try await recheck()
                        fatalError("Dispatched a stale action")
                    }, delay: { _ in })
                    fatalError("Accepted stale approval")
                } catch is Planner.Failure {
                    precondition(approvals == failureAt - 2)
                }
            }
        }

        sent = 0
        do {
            _ = try await Planner.execute(capture: { first }, decide: { _, _ in action }, status: { _ in },
                                          perform: { _, recheck in
                try await recheck()
                sent += 1
                return "dispatched"
            }, delay: { _ in })
            fatalError("Repeated an unchanged action")
        } catch is Planner.Failure {
            precondition(sent == 1)
        }

        var asks = 0
        do {
            _ = try await Planner.execute(capture: { first }, decide: { _, _ in
                asks += 1
                return .wait
            }, status: { _ in }, perform: { _, _ in fatalError("Unexpected dispatch") }, stepLimit: 2, delay: { _ in })
            fatalError("Missed step limit")
        } catch is Planner.Failure {
            precondition(asks == 2)
        }

        let task = Task { @MainActor in
            try await Planner.execute(capture: { first }, decide: { _, _ in
                withUnsafeCurrentTask { $0?.cancel() }
                return action
            }, status: { _ in }, perform: { _, _ in fatalError("Dispatched after cancellation") })
        }
        do {
            _ = try await task.value
            fatalError("Accepted late decision")
        } catch is CancellationError {}
        let awaitingApproval = Task { @MainActor in
            try await Planner.execute(capture: { first }, decide: { _, _ in action },
                                      status: { _ in }, perform: { _, recheck in
                withUnsafeCurrentTask { $0?.cancel() }
                try await recheck()
                fatalError("Dispatched after cancelled approval")
            })
        }
        do {
            _ = try await awaitingApproval.value
            fatalError("Accepted cancelled approval")
        } catch is CancellationError {}
        print("PASS visual planner · configuration, tool validation, fresh frames, replay, step limit and cancellation")
    }
}
