import Foundation

/// Pure validation only. Never inspects a real desktop or requests permissions.
@main
struct DesktopTests {
    static func main() throws {
        let cases: [(String, String, [String])] = [
            ("open_app", "app", ["Safari", "Chrome", "Finder", "Notes", "TextEdit", "Calculator", "Preview"]),
            ("scroll", "direction", ["up", "down"]),
            ("browser_tab", "direction", ["next", "previous"]),
            ("browser_navigation", "direction", ["back", "forward"]),
            ("stop_action", "", []),
            ("open_website", "site", ["GitHub", "Wikipedia", "AmphionLive", "Google", "YouTube", "Reddit",
                                      "Hacker News", "Apple", "Amazon", "Stack Overflow", "Python", "MDN",
                                      "arXiv", "Bing", "BBC", "Gmail"])
        ]
        let wire = try JSONSerialization.data(withJSONObject: DesktopTools.schemas)
        let schemas = try JSONSerialization.jsonObject(with: wire) as! [[String: Any]]
        precondition(schemas.compactMap { $0["name"] as? String } == cases.map { $0.0 })
        var accepted = 0, rejected = 0

        func reject(_ name: String, _ args: [String: Any]) {
            do {
                _ = try DesktopTools.parse(name: name, arguments: args)
                preconditionFailure("Unexpectedly accepted \(name)")
            } catch { rejected += 1 }
        }

        for (schema, (name, field, options)) in zip(schemas, cases) {
            let parameters = schema["parameters"] as! [String: Any]
            precondition(parameters["type"] as? String == "object")
            precondition(parameters["additionalProperties"] as? Bool == false)
            precondition(parameters["required"] as? [String] == (options.isEmpty ? [] : [field]))
            let properties = parameters["properties"] as! [String: Any]
            reject(name, [:]) // The session intercepts an empty stop_action before desktop dispatch.
            reject(name, ["action": "click"])
            if options.isEmpty {
                precondition(properties.isEmpty)
                continue
            }
            let specification = properties[field] as! [String: Any]
            precondition(properties.count == 1)
            precondition(specification["type"] as? String == "string")
            precondition(specification["enum"] as? [String] == options)
            for choice in options {
                let op = try DesktopTools.parse(name: name, arguments: [field: choice])
                switch name {
                case "open_app":
                    precondition(op.opensApplication && op.summary.hasSuffix(choice))
                case "open_website":
                    let urls = ["GitHub": "https://github.com/", "Wikipedia": "https://www.wikipedia.org/",
                                "AmphionLive": "https://amphionlive.github.io/", "Google": "https://www.google.com/",
                                "YouTube": "https://www.youtube.com/", "Reddit": "https://www.reddit.com/",
                                "Hacker News": "https://news.ycombinator.com/", "Apple": "https://www.apple.com/",
                                "Amazon": "https://www.amazon.com/", "Stack Overflow": "https://stackoverflow.com/",
                                "Python": "https://www.python.org/", "MDN": "https://developer.mozilla.org/",
                                "arXiv": "https://arxiv.org/", "Bing": "https://www.bing.com/",
                                "BBC": "https://www.bbc.com/", "Gmail": "https://mail.google.com/"]
                    precondition(op.opensApplication && !op.needsAccessibility && op.actionName == "open_url")
                    precondition(op.reviewText == urls[choice])
                case "scroll":
                    precondition(op.actionName == "scroll" && op.target == nil && op.needsAccessibility)
                    precondition(op.summary.contains(choice == "up" ? "向上" : "向下"))
                case "browser_tab", "browser_navigation":
                    let keys = ["next": "cmd+shift+]", "previous": "cmd+shift+[", "back": "cmd+[", "forward": "cmd+]"]
                    let expected = try DesktopAction.parse(name: "desktop",
                                                          arguments: ["action": "hotkey", "key": keys[choice]!])
                    precondition(op.sameOperation(as: expected))
                default:
                    preconditionFailure()
                }
                accepted += 1
                reject(name, [field: choice, "key": "cmd+q"])
                reject(name, [field: choice, "x": 42])
                reject(name, [field: choice + "\n"])
            }
            let invalid: [Any] = [NSNull(), false, 1, [options[0]], ["value": options[0]], " ", options[0].uppercased()]
            for value in invalid { reject(name, [field: value]) }
        }
        reject("open_app", ["app": "Terminal"])
        reject("open_app", ["app": "/Applications/Notes.app"])
        reject("hotkey", ["key": "cmd+q"])
        reject("desktop", ["action": "click", "x": 2, "y": 3])
        reject("browser_navigation", ["direction": "next"])
        reject("scroll", ["direction": "up", "lines": "30"])
        reject("open_website", ["url": "https://github.com/"])
        reject("open_website", ["site": "https://github.com/"])
        reject("open_website", ["site": "GitHub", "url": "https://example.com/"])
        reject("open_website", ["site": "file:///etc/hosts"])
        reject("open_url", ["url": "https://github.com/"])
        precondition(accepted == 29 && rejected == 145)
        precondition(DesktopTools.supportsBrowser("com.google.Chrome"))
        precondition(DesktopTools.supportsBrowser("com.apple.Safari"))
        precondition(!DesktopTools.supportsBrowser("com.google.Chrome.helper"))
        precondition(!DesktopTools.supportsBrowser("com.apple.Terminal"))
        precondition(!DesktopTools.supportsBrowser(nil))

        let display = CGRect(x: 0, y: 0, width: 1920, height: 1080)
        let window = DesktopTools.Window(pid: 123, number: 22, bounds: CGRect(x: 100, y: 60, width: 720, height: 500))
        let normalized = window.scrollPoint(in: display)!
        let actual = DesktopAction.position(normalized, in: display)
        precondition(abs(actual.x - 460) < 0.001 && abs(actual.y - 360) < 0.001)
        precondition(window.scrollPoint(in: CGRect(x: 1920, y: 0, width: 800, height: 600)) == nil)
        precondition(DesktopTools.Window(pid: 123, number: 23, bounds: .zero).scrollPoint(in: display) == nil)
        precondition(DesktopTools.Window(pid: 123, number: 23, bounds: window.bounds) != window)

        let blocked: [[String: Any]] = [
            ["action": "hotkey", "key": "cmd+q"],
            ["action": "open_url", "url": "file:///tmp/script"],
            ["action": "open_url", "url": "https://127.0.0.1/"],
            ["action": "type", "text": "hello\n"],
            ["action": "click", "x": true, "y": 5],
            ["action": "click", "target_label": "Delete"],
            ["action": "click", "x": 6, "y": 1, "target_label": "Next"]
        ]
        for args in blocked {
            let action = try? DesktopAction.parse(name: "desktop", arguments: args, allowSemanticTarget: true)
            precondition(action == nil)
        }
        let scroll = try DesktopTools.parse(name: "scroll", arguments: ["direction": "down"])
        let up = try DesktopTools.parse(name: "scroll", arguments: ["direction": "up"])
        let screen = ScreenFingerprint(Data([1, 2]))
        var attempts = DesktopAttempts()
        attempts.record(scroll, on: screen)
        precondition(attempts.wouldReplay(scroll, on: screen))
        precondition(!attempts.wouldReplay(up, on: screen))
        print("Desktop tests passed. \(accepted) valid direct actions, \(rejected) invalid or control-only calls, geometry, planner safeguards and replay checks.")
    }
}
