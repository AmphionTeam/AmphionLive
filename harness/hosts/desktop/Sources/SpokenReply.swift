import Foundation

/// Only reply.text enters this buffer. The native decoder already separates tools.
/// Some compatible servers can still stream a literal XML/JSON call as reply text.
/// Hold split delimiters back and never render their payload, even for a single frame.
struct SpokenReply {
    private var raw = ""
    private(set) var finished = true
    private var full = false

    mutating func reset() { self = SpokenReply() }
    mutating func finish() { finished = true }

    mutating func append(_ delta: String) -> String {
        if finished {
            raw = ""
            full = false
            finished = false
        }
        if !full {
            if raw.utf8.count + delta.utf8.count <= 16_384 { raw += delta }
            else { full = true }
        }
        return String(Self.visible(raw).suffix(1200))
    }

    static func visible(_ text: String) -> String {
        var output = ""
        var rest = text[...]
        let envelopes = ["tool_call", "tool_response", "tool_result", "tool", "function", "parameter",
                         "arguments", "think", "analysis", "invoke"]
        while let first = rest.first {
            if first == "<" {
                let lower = rest.prefix(32).lowercased()
                if let tag = envelopes.first(where: { lower.hasPrefix("<" + $0) }) {
                    guard let close = rest.range(of: "</" + tag + ">", options: .caseInsensitive) else { break }
                    rest = rest[close.upperBound...]
                    continue
                }
                if lower.hasPrefix("<|tool_call_start|>") || lower.hasPrefix("<|tool_response_start|>") {
                    let endTag = lower.hasPrefix("<|tool_call") ? "<|tool_call_end|>" : "<|tool_response_end|>"
                    guard let end = rest.range(of: endTag, options: .caseInsensitive) else { break }
                    rest = rest[end.upperBound...]
                    continue
                }
                if lower.hasPrefix("<|") || lower.hasPrefix("</") {
                    guard let end = rest.firstIndex(of: ">") else { break }
                    rest = rest[rest.index(after: end)...]
                    continue
                }
                if envelopes.contains(where: { ("<" + $0).hasPrefix(lower) }) { break }
            }
            if first == "{" || (first == "[" && rest.dropFirst().drop(while: \.isWhitespace).first == "{") {
                let close: Character = first == "{" ? "}" : "]"
                var depth = 0, quoted = false, escaped = false
                repeat {
                    let ch = rest.removeFirst()
                    if escaped { escaped = false }
                    else if ch == "\\" && quoted { escaped = true }
                    else if ch == "\"" { quoted.toggle() }
                    else if !quoted {
                        if ch == first { depth += 1 }
                        if ch == close { depth -= 1 }
                    }
                } while depth > 0 && !rest.isEmpty
                continue
            }
            if first == "[" {
                let prefix = rest.dropFirst().drop(while: \.isWhitespace)
                let marker = prefix.prefix(7).lowercased()
                if marker.isEmpty || "paste #".hasPrefix(marker) || "image #".hasPrefix(marker) ||
                    marker.hasPrefix("paste #") || marker.hasPrefix("image #") {
                    guard let end = rest.firstIndex(of: "]") else { break }
                    rest = rest[rest.index(after: end)...]
                    continue
                }
            }
            if rest.hasPrefix("```") {
                guard let end = rest.dropFirst(3).range(of: "```") else { break }
                rest = rest[end.upperBound...]
                continue
            }
            if first == "`" && rest.count < 3 { break }
            output.append(rest.removeFirst())
        }
        return output.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

enum RobotLine: Equatable {
    case quiet
    case working
    case speech(String)
}
