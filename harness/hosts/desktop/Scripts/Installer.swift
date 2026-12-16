// Render a Finder background at both display scales. Finder supplies the actual draggable icons.
import AppKit

let width = 620
let height = 344
let base = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)

for scale in [1, 2] {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width * scale, pixelsHigh: height * scale,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    bitmap.size = NSSize(width: width, height: height)
    let ctx = NSGraphicsContext(bitmapImageRep: bitmap)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ctx
    let frame = NSRect(x: 0, y: 0, width: width, height: height)
    NSGradient(starting: NSColor(srgbRed: 0.985, green: 0.992, blue: 1, alpha: 1),
               ending: NSColor(srgbRed: 0.84, green: 0.92, blue: 1.0, alpha: 1))!.draw(in: frame, angle: -60)
    let navy = NSColor(srgbRed: 0.08, green: 0.13, blue: 0.19, alpha: 1)
    func centered(_ title: String, fromTop: CGFloat, font: NSFont, color: NSColor) {
        let line = NSAttributedString(string: title, attributes: [.font: font, .foregroundColor: color])
        let size = line.size()
        line.draw(at: NSPoint(x: (frame.width - size.width) / 2, y: frame.height - fromTop - size.height))
    }
    centered("AmphionLive", fromTop: 33, font: .systemFont(ofSize: 27, weight: .bold), color: navy)
    centered("Drag AmphionLive to Applications", fromTop: 75, font: .systemFont(ofSize: 15, weight: .medium),
             color: navy.withAlphaComponent(0.77))
    NSColor(srgbRed: 0.08, green: 0.38, blue: 0.82, alpha: 1).setStroke()
    let arrow = NSBezierPath()
    arrow.lineWidth = 4
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    arrow.move(to: NSPoint(x: 275, y: 152))
    arrow.line(to: NSPoint(x: 345, y: 152))
    arrow.move(to: NSPoint(x: 331, y: 166))
    arrow.line(to: NSPoint(x: 345, y: 152))
    arrow.line(to: NSPoint(x: 331, y: 138))
    arrow.stroke()
    NSGraphicsContext.restoreGraphicsState()
    let file = scale == 1 ? "install.png" : "install@2x.png"
    try bitmap.representation(using: .png, properties: [:])!.write(to: base.appendingPathComponent(file))
}
