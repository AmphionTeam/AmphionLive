import Foundation

/// The same selector as the macOS application, on public link metadata supplied by a browser test.
/// Reads JSON lines, never performs an action or requests permission.
@main enum LinkProbe {
    struct Item: Decodable {
        let label: String
        let url: String
        let rect: [Double]
        let main: Bool
        let heading: Bool
        let aux: Bool
        let index: Int
    }
    struct Input: Decodable {
        let links: [Item]
        let position: String?
        let label: String?
        let video: String?
    }
    static func main() throws {
        while let line = readLine() {
            let input = try JSONDecoder().decode(Input.self, from: Data(line.utf8))
            let links = try input.links.map { item -> BrowserLinks.Link in
                let p = item.rect
                guard p.count == 4 else { throw Notice("Incomplete frame") }
                return BrowserLinks.Link(label: item.label, url: item.url,
                    rect: CGRect(x: p[0], y: p[1], width: p[2], height: p[3]),
                    main: item.main, heading: item.heading, auxiliary: item.aux)
            }
            let result: String
            do {
                let request: BrowserLinks.Request
                switch (input.position, input.label, input.video) {
                case (nil, nil, .some(let position)): request = .video(position)
                case (.some(let position), nil, nil): request = .ordinal(position)
                case (nil, .some(let label), nil): request = .named(label)
                default: throw Notice("Expected one link selector.")
                }
                if let i = try request.select(from: links) {
                    result = String(input.links[i].index)
                } else {
                    result = "unresolved"
                }
            } catch { result = "blocked" }
            FileHandle.standardOutput.write(Data((result + "\n").utf8))
        }
    }
}
