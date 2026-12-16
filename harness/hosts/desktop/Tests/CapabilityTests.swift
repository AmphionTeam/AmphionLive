import Foundation
import Carbon.HIToolbox

@main struct CapabilityTests {
    static func main() throws {
        precondition(ApprovalMode.allCases.map { $0.needsReview() } == [true, false, false])
        precondition(ApprovalMode.allCases.map { $0.needsReview(routine: false) } == [true, true, false])
        let full = DesktopTools.liveSchemas.compactMap { $0["name"] as? String }
        precondition(Set(full).count == 24 && full.count == 24)
        precondition(AppProfile(bundle: "com.google.Chrome.helper") == .other)
        precondition(AppProfile(bundle: nil) == .other)
        precondition(AppProfile(bundle: "com.apple.finder") == .finder)
        let chromeTools = DesktopTools.tools(for: .chrome)
        precondition(chromeTools.first?["name"] as? String == "open_website" && chromeTools.last?["name"] as? String == "open_app")
        precondition(!DesktopTools.valid("open_app", ["app":"GitHub"], in: .chrome))
        precondition(!DesktopTools.valid("open_website", ["site":"Notes"], in: .chrome))
        let site = try DesktopTools.parse(name: "open_website", arguments: ["site":"GitHub"], native: true)
        precondition(site.actionName == "open_url" && site.reviewText == "https://github.com/")
        precondition(FinderFolder.applications.shortcut.0 == kVK_ANSI_A)
        precondition(FinderFolder.applications.shortcut.1 == [.maskCommand, .maskShift])
        precondition(FinderFolder.downloads.shortcut.1 == [.maskCommand, .maskAlternate])
        precondition(Set(FinderFolder.allCases.map { $0.shortcut.0 }).count == FinderFolder.allCases.count)
        precondition(VideoPlayback.offered(by: ["Pause (k)", "pause video"]) == .pause)
        precondition(VideoPlayback.offered(by: ["播放（K）"]) == .play)
        precondition(VideoPlayback.offered(by: ["Play (k)", "Pause"]) == nil)
        for label in ["Replay", "Autoplay", "Play playlist", "Play next", "Pause ads", "Play and subscribe", ""] {
            precondition(VideoPlayback.offered(by: [label]) == nil)
        }
        precondition(VideoPlayback.player(URL(string: "https://www.youtube.com/watch?v=a1234567890&t=23s")))
        for site in ["https://www.youtube.com/", "https://youtube.com.example/watch?v=a1234567890",
                     "http://youtube.com/watch?v=a1234567890", "https://youtube.com/watch?v=a1234567890&list=123"] {
            precondition(!VideoPlayback.player(URL(string: site)))
        }
        precondition(DesktopTools.valid("video_playback", ["action":"pause"], in: .chrome))
        precondition(!DesktopTools.valid("video_playback", ["action":"toggle"], in: .chrome))
        precondition(!DesktopTools.valid("video_playback", ["action":"play"], in: .finder))
        precondition(AppProfile(bundle: "com.apple.Preview") == .preview)
        let global: Set = ["open_app", "stop_action", "open_website"]
        let browser = global.union(["scroll", "browser_tab", "browser_navigation", "close_window",
                                    "new_window", "open_video", "search_web", "open_named_link", "open_domain",
                                    "open_link", "new_tab", "reload_page", "show_find", "zoom", "scroll_edge"])
        var exercised = Set<String>()
        for profile in AppProfile.allCases {
            let focus = AppFocus(profile: profile, pid: 123)
            let allowed: Set<String>
            switch profile {
            case .chrome: allowed = browser.union(["close_tab", "switch_to_tab", "video_playback"])
            case .browser, .safari: allowed = browser
            case .finder: allowed = global.union(["scroll", "show_find", "new_tab", "browser_navigation", "finder_view", "new_window", "open_folder", "close_window"])
            case .preview: allowed = global.union(["scroll", "zoom", "show_find", "change_page"])
            case .notes, .textEdit: allowed = global.union(["scroll", "show_find"])
            case .calculator, .other: allowed = global
            }
            precondition(Set(focus.names) == allowed && focus.tools.count == allowed.count)
            for tool in DesktopTools.liveSchemas {
                let name = tool["name"] as! String
                let params = tool["parameters"] as! [String: Any]
                let props = params["properties"] as! [String: [String: Any]]
                let args: [[String: String]]
                if name == "search_web" {
                    precondition(props["query"]?["maxLength"] as? Int == 128)
                    args = (props["site"]!["enum"] as! [String]).map { ["site":$0, "query":"music"] }
                } else if name == "open_named_link" {
                    args = [["label":"Getting Started"]]
                } else if name == "switch_to_tab" {
                    precondition(props["title"]?["maxLength"] as? Int == 96)
                    args = [["title":"YouTube"]]
                } else if name == "open_domain" {
                    args = [["domain":"example.com"]]
                } else if let field = props.first {
                    args = (field.value["enum"] as! [String]).map { [field.key: $0] }
                } else { args = [[:]] }
                precondition(!DesktopTools.valid(name, ["key":"cmd+w"], in: profile))
                for a in args {
                    precondition(DesktopTools.valid(name, a, in: profile) == allowed.contains(name))
                    let action = NativeCommand.resolve(name, a, for: profile)
                    if !allowed.contains(name) { precondition(action == nil); continue }
                    exercised.insert(name)
                    if let action {
                        // No unverified Command-W, Quit, Return or arbitrary key path.
                        if let (key, _) = action.shortcut {
                            precondition(![kVK_ANSI_W, kVK_ANSI_Q, kVK_Return].contains(key))
                        } else {
                            precondition([.closeTab, .nextPage, .previousPage, .switchToTab("YouTube")].contains(action))
                        }
                    } else if !["close_window", "open_video", "open_link", "video_playback", "stop_action", "search_web",
                                "open_named_link", "open_domain", "open_folder"].contains(name) {
                        _ = try DesktopTools.parse(name: name, arguments: a, native: true)
                    }
                }
            }
        }
        precondition(exercised == Set(full))
        precondition(NativeCommand.resolve("switch_to_tab", ["title":"YouTube"], for: .chrome) == .switchToTab("YouTube"))
        precondition(NativeCommand.resolve("scroll", ["direction":"down"], for: .chrome)?.shortcut?.0 == kVK_PageDown)
        precondition(NativeCommand.resolve("scroll", ["direction":"up"], for: .chrome)?.shortcut?.0 == kVK_PageUp)
        precondition(NativeCommand.resolve("scroll", [:], for: .chrome) == nil)
        precondition(TabTitle.match("You Tube", in: ["Google", "How to bake – YouTube"]) == 1)
        precondition(TabTitle.match("YouTube", in: ["YouTube Music", "YouTube"]) == 1)
        precondition(TabTitle.match("the youtube tab", in: ["(5) YouTube", "Wikipedia"]) == 0)
        precondition(TabTitle.match("YouTube", in: ["A - YouTube", "B - YouTube"]) == 0)
        precondition(TabTitle.match("YouTube", in: ["GitHub", "YouTube", "YouTube"]) == 1)
        precondition(TabTitle.match("the YouTube tab", in: ["Docs", "A · YouTube", "B · YouTube"]) == 1)
        precondition(TabTitle.match("YouTube", in: ["NotYouTube", "YouTubers"]) == nil)
        precondition(TabTitle.match("维基百科", in: ["中国 - 维基百科", "百科 - 维基百科"]) == 0)
        for bad in ["", String(repeating:"z", count:97), "<script>", "abc\ndef"] {
            precondition(!DesktopTools.valid("switch_to_tab", ["title":bad], in: .chrome))
        }
        precondition(NativeCommand.resolve("close_tab", [:], for: .chrome) == .closeTab)
        precondition(NativeCommand.resolve("browser_navigation", ["direction":"back"], for: .finder) == .back)
        precondition(NativeCommand.resolve("browser_navigation", ["direction":"back"], for: .notes) == nil)
        precondition(NativeCommand.resolve("change_page", ["direction":"next"], for: .preview) == .nextPage)
        precondition(NativeCommand.resolve("zoom", ["scale":"reset"], for: .chrome) == .resetZoom)
        precondition(NativeCommand.resolve("finder_view", ["view":"anything"], for: .finder) == nil)

        func link(_ label: String, _ destination: String, heading: Bool = true,
                  main: Bool = true, aux: Bool = false) -> BrowserLinks.Link {
            BrowserLinks.Link(label: label, url: destination, rect: CGRect(x: 10, y: 40, width: 140, height: 20),
                              main: main, heading: heading, auxiliary: aux)
        }
        let youtube = "https://www.youtube.com"
        let firstVideo = link("First lecture", youtube + "/watch?v=abcdefghijk")
        let reflow = BrowserLinks.Link(label: "First lecture • 10:12", url: firstVideo.url,
                                       rect: CGRect(x: 350, y: 61, width: 135, height: 28),
                                       main: true, heading: true, auxiliary: false)
        precondition(firstVideo.sameDestination(as: reflow))
        precondition(!firstVideo.sameDestination(as: link("First lecture", youtube + "/watch?v=abcdefghij2")))
        precondition(!firstVideo.sameDestination(as: link("Delete", firstVideo.url)))
        precondition(BrowserLinks.visiblePoint(in: reflow.rect) { $0.x < reflow.rect.midX - 15 })
        precondition(!BrowserLinks.visiblePoint(in: reflow.rect) { _ in false })
        let viewport = CGRect(x: 0, y: 50, width: 1280, height: 750)
        let clipped = CGRect(x: 45, y: 48, width: 124, height: 24)
        let visible = BrowserLinks.visibleRect(clipped, in: viewport, screens: [viewport])
        precondition(visible == CGRect(x: 45, y: 50, width: 124, height: 22))
        precondition(BrowserLinks.visibleRect(clipped.offsetBy(dx: 0, dy: -20), in: viewport, screens: [viewport]) == nil)
        precondition(BrowserLinks.visibleRect(clipped, in: viewport, screens: []) == nil)
        let original = ChromeTabs([1, 2, 3], requireSibling: true, selection: { $0 == 2 })!
        func strip(_ remaining: [Int]) -> ChromeTabs<Int> {
            ChromeTabs(remaining, requireSibling: false, selection: { $0 == remaining.first })!
        }
        precondition(original.confirmsClose(strip([1, 3]), by: ==))
        precondition(!original.confirmsClose(strip([1, 2]), by: ==))
        precondition(!original.confirmsClose(strip([1, 2, 3]), by: ==))
        precondition(!original.confirmsClose(strip([1]), by: ==))
        precondition(!original.confirmsClose(strip([1, 4]), by: ==))
        precondition(!original.confirmsClose(strip([3, 1]), by: ==))
        let videos = [link("Header", youtube + "/watch?v=abcdefghij1", aux: true),
                      link("Unrelated", youtube + "/channel/123"),
                      link("Sponsored · Test", youtube + "/watch?v=abcdefghij2"),
                      link("Playlist", youtube + "/watch?v=abcdefghij3&list=PL"),
                      link("Impostor", "https://www.youtube.com.example.org/watch?v=abcdefghij4"),
                      firstVideo, link("Same title", firstVideo.url + "&pp=xyz"),
                      link("Second lecture", youtube + "/watch?v=abcdefghij5")]
        let video = try BrowserLinks.Request.video("first").select(from: videos)
        let secondVideo = try BrowserLinks.Request.video("second").select(from: videos)
        let absentVideo = try BrowserLinks.Request.video("third").select(from: videos)
        precondition(video == 5 && secondVideo == 7 && absentVideo == nil)
        precondition(HandsFree.link(firstVideo, on: URL(string: youtube)))
        precondition(!HandsFree.link(firstVideo, on: URL(string: "https://example.com")))
        precondition(!HandsFree.link(videos[6], on: URL(string: youtube)))
        precondition(link("Ambiguous", firstVideo.url + "&v=abcdefghij3").videoID == nil)
        do {
            _ = try BrowserLinks.Request.video("first").select(from: [link("Delete", firstVideo.url)] + videos)
            preconditionFailure("Wrong video fallback")
        } catch is Notice {}
        let examples = [link("Logo", "https://example.org/", main: false, aux: true),
                        link("Filters", "https://example.org/filter", heading: false),
                        link("First", "https://example.org/one"),
                        link("Another label", "https://example.org/one"),
                        link("Second", "https://example.org/two"),
                        link("Third", "https://example.org/three")]
        for (pos, idx) in zip(DesktopTools.linkPositions, [2, 4, 5]) {
            let result = try BrowserLinks.select(examples, position: pos)
            precondition(result == idx)
        }
        let absent = try BrowserLinks.select([examples[0]], position: "first")
        precondition(absent == nil)
        for first in [link("Delete", "https://example.org/one"), link("Go", "javascript:alert(1)"),
                      link("Open", "https://localhost/a"), link("Click", "https://example.org/%6cogout"),
                      link("Enter", "https://example.org/path?token=x"), link("Open", "file:///tmp/file"),
                      link("Open", "https://example.org/start.dmg"), link("Open", "https://example.org@evil.org/")] {
            do {
                _ = try BrowserLinks.select([first, examples[4]], position: "first")
                preconditionFailure("Unsafe link or fallback to the next item")
            } catch is Notice {}
        }
        let repo = link("Amphion", "https://github.com/open-mmlab/Amphion")
        let search = URL(string: "https://github.com/search?q=amphion")
        precondition(HandsFree.link(repo, on: search))
        precondition(!HandsFree.link(repo, on: nil))
        precondition(!HandsFree.link(repo, on: URL(string: "https://github.com.evil.org/path")))
        precondition(!HandsFree.link(repo, on: URL(string: "http://github.com/")))
        for path in ["settings/profile", "tools/demo/settings", "tools/demo/issues/new", "billing/details",
                     "tools/demo?enable=true", "tools/demo#checkout", "tools/demo/edit/x",
                     "auth/confirm", "tools/%64emo", "apps/install", "login/oauth"] {
            precondition(!HandsFree.link(link("Open", "https://github.com/" + path), on: search))
        }
        let gh = WebRequest("search_web", ["site":"GitHub", "query":"Amphion Live"])!
        precondition(gh.handsFree)
        precondition(WebRequest("open_domain", ["domain":"github.com"])!.handsFree)
        for host in ["example.com", "github.com.example.org", "private.github.com"] {
            precondition(!WebRequest("open_domain", ["domain":host])!.handsFree)
        }
        for q in ["paSSword for email", "token", "test@example.com", "123456789", "otp", "private key", "验证码"] {
            precondition(!HandsFree.search(q))
        }
        let roles = ["root":"AXGroup", "left":"AXScrollArea", "right":"AXScrollArea", "inner":"AXGroup",
                     "first":"AXTab", "second":"AXRadioButton", "page":"AXWebArea"]
        let subs = ["root":["left", "right", "page"], "left":[], "right":["inner"],
                    "inner":["first","second"], "page":["third"]]
        let vertical = try NativeCommand.tabStrip(["root"], deadline: .now + .seconds(1),
                                                  role: { roles[$0] }, children: { subs[$0] })
        precondition(vertical == ["first","second"])
        let grouped = try NativeCommand.tabStrip(["inner", "second"], deadline: .now + .seconds(1),
                                                 role: { roles[$0] }, children: { _ in ["first"] })
        precondition(grouped == ["first", "second"])
        let single = try NativeCommand.tabStrip(["first"], deadline: .now + .seconds(1),
                                                role: { roles[$0] }, children: { subs[$0] })
        precondition(single.count == 1)
        do {
            _ = try NativeCommand.tabStrip(["root"], deadline: .now + .seconds(1), role: { roles[$0] }, children: { _ in ["root"] })
            preconditionFailure("Unbounded tab group traversal")
        } catch is Notice {}
        print("PASS hands-free routing boundaries and nested Chrome tab strips")
        let examplesByName = [link("Getting Started", "https://github.com/example/example", main: false, aux: true),
                              link("Get the guide", "https://github.com/example/example/wiki")]
        let named = BrowserLinks.Request.named("getting started")
        let exact = try named.select(from: examplesByName)
        let duplicate = try named.select(from: examplesByName + examplesByName)
        let partial = try BrowserLinks.Request.named("Getting").select(from: examplesByName)
        let inside = try BrowserLinks.Request.named("the guide").select(from: examplesByName)
        precondition(exact == 0 && duplicate == 0 && partial == 0 && inside == 1)
        let issues = BrowserLinks.Request.named("Issues")
        for title in ["Issues", "Issues (2)", "ISSUES (160)", "Issues\u{00a0}(5k+)", "Issues (1,024)"] {
            let tab = link(title, "https://github.com/example/project/issues", main: false, aux: true)
            let result = try issues.select(from: [repo, tab])
            precondition(result == 1 && HandsFree.link(tab, on: search))
        }
        for title in ["Tissues", "MyIssues", "Issuess", "Tissues (2)"] {
            let result = try issues.select(from: [link(title, "https://github.com/example/project/issues")])
            precondition(result == nil)
        }
        let choices = try issues.select(from: [link("Issues", "https://github.com/issues"),
                                              link("Issues (2)", "https://github.com/example/project/issues")])
        precondition(choices == 0)
        do {
            _ = try issues.select(from: [link("Issues (6)", "https://github.com/one/project/issues"),
                                         link("Issues (2)", "https://github.com/example/project/issues")])
            preconditionFailure("A tied phrase must not silently open a different destination")
        } catch BrowserLinks.LookupFailure.ambiguous {}
        // A question feed has navigation, filters, tags, authors and a
        // separate sidebar. Ordinals refer to distinct question titles.
        for landmark in [true, false] {
            let base = "https://stackoverflow.com/"
            let questions = [
                link("Questions", base + "questions", main: false, aux: true),
                link("Ask Question", base + "questions/ask", heading: false, main: landmark),
                link("Newest", base + "questions?tab=newest", heading: false, main: landmark),
                link("First question", base + "questions/100/title", main: landmark),
                link("swift", base + "questions/tagged/swift", heading: false, main: landmark),
                link("A username", base + "users/1234", heading: false, main: landmark),
                link("Question card", base + "questions/100/title", main: landmark),
                link("Second question", base + "questions/200/title", main: landmark),
                link("Featured on Meta", "https://meta.stackoverflow.com/", main: false, aux: true),
            ]
            let first = try BrowserLinks.select(questions, position: "first")
            let second = try BrowserLinks.select(questions, position: "second")
            let third = try BrowserLinks.select(questions, position: "third")
            precondition(first == 3 && second == 7 && third == nil)
        }
        var feed = [link("Hacker News", "https://news.ycombinator.com/news", heading: false, main: false)]
        for i in 0..<4 {
            for (name, x, y, w, h) in [("Title", 20, 0, 300, 16), ("Source", 330, 2, 76, 13), ("Author", 40, 17, 55, 13)] {
                feed.append(BrowserLinks.Link(label: name, url: "https://example.org/\(name)/\(i)",
                                               rect: CGRect(x: x, y: 80 + i * 36 + y, width: w, height: h),
                                               main: false, heading: false, auxiliary: false))
            }
        }
        for (n, word) in ["first", "second", "third"].enumerated() {
            let selection = try BrowserLinks.select(feed, position: word)
            precondition(selection == n * 3 + 1)
        }
        feed[5] = BrowserLinks.Link(label: "Source wraps onto a second line", url: "https://example.org/source",
                                    rect: CGRect(x: 20, y: 119, width: 320, height: 30),
                                    main: false, heading: false, auxiliary: false)
        let thirdStory = try BrowserLinks.select(feed, position: "third")
        precondition(thirdStory == 7)
        do {
            _ = try issues.select(from: [link("Issues (2)", "https://github.com/example/project/delete")])
            preconditionFailure("A badge must never bypass the destination check")
        } catch is Notice {}
        for danger in ["javascript:void(0)", "https://github.com/logout", "https://example.org/?token=X"] {
            do {
                _ = try named.select(from: [link("Getting Started", danger)])
                preconditionFailure("Unsafe named link")
            } catch is Notice {}
        }
        for domain in ["127.0.0.1", "example.local", "localhost", "https://example.org", "localhost.com",
                       "0x7f000001", "apple.com:443", "me@example.com", "example.org/x", "example.org?",
                       "example.org#foo", "xn--abc.com", "a..b.com", ".org", "example.com.", "abc.invalid",
                       "example\u{202E}.com", "eхample.org", "example.org:9000", "foo.test", "example.org\n"] {
            precondition(!DesktopTools.valid("open_domain", ["domain": domain], in: .chrome))
        }
        precondition(WebRequest("open_domain", ["domain":"Docs.Python.org"])?.url.absoluteString == "https://docs.python.org/")
        for bad in ["", " ", " login", "search\nnow", "test\n", "<|endoftext|>", "abc\u{0000}",
                    "a\u{202E}c", "[paste #1]", "[image #1]", "a\u{200B}b", String(repeating:"x",count:129)] {
            precondition(!DesktopTools.valid("search_web", ["site":"Google", "query":bad], in: .chrome))
            precondition(!DesktopTools.valid("open_named_link", ["label":bad], in: .chrome))
        }
        precondition(!DesktopTools.valid("open_named_link", ["label":"Delete"], in: .chrome))
        precondition(!DesktopTools.valid("open_folder", ["folder":"/tmp"], in: .finder))
        precondition(!DesktopTools.valid("open_folder", ["folder":".."], in: .finder))
        precondition(!DesktopTools.valid("search_web", ["site":"https://bad.org", "query":"books"], in: .chrome))
        precondition(!DesktopTools.valid("search_web", ["site":"GitHub", "query":"music", "url":"https://bad.org"], in: .chrome))
        for site in SearchSite.allCases {
            let text = "C++ & query=evil#new? =50% / 你好"
            let args = ["site":site.rawValue, "query":text]
            let request = WebRequest("search_web", args)!
            let parts = URLComponents(url: request.url, resolvingAgainstBaseURL: false)!
            let items = parts.queryItems!
            precondition(parts.scheme == "https" && parts.host == URL(string: site.endpoint.0)?.host)
            precondition(parts.fragment == nil && parts.user == nil && parts.password == nil && parts.port == nil)
            precondition(!parts.percentEncodedQuery!.contains("+"))
            precondition(items.filter { $0.name == site.endpoint.1 }.map(\.value) == [text])
            precondition(!items.contains { $0.value == "evil" })
            precondition(request.preview.contains(text) && request.preview.contains(parts.host!))
        }
        print("PASS named links, 10 search destinations, query encoding, domain and folder boundaries")
        print("PASS 9 app profiles, 24 tools, safe local shortcuts, content-link ranking, blocked and ambiguous targets")
    }
}
