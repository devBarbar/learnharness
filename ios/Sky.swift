import SwiftUI

// The Progress planisphere. components/progress/sky-paint.ts draws the same
// picture on the desktop, so keep sizes, colours and order in step with it.
typealias Sky = StudyHistory.Sky

private let turn = 2 * Double.pi
private typealias RGB = SIMD3<Double>

private func rgb(_ hex: Int) -> RGB { RGB(Double(hex >> 16 & 255), Double(hex >> 8 & 255), Double(hex & 255)) / 255 }
private func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
private func blend(_ stops: [RGB], _ t: Double) -> RGB {
    let s = min(1, max(0, t)) * Double(stops.count - 1), i = min(stops.count - 2, Int(s))
    return stops[i] + (stops[i + 1] - stops[i]) * (s - Double(i))
}
private extension Color {
    init(_ c: RGB, _ alpha: Double = 1) { self.init(red: c.x, green: c.y, blue: c.z, opacity: alpha) }
    static func tone(_ dark: Int, _ light: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let c = rgb(traits.userInterfaceStyle == .dark ? dark : light)
            return UIColor(red: c.x, green: c.y, blue: c.z, alpha: 1)
        })
    }
}
/// Tones shared by the sky and the charts below it.
extension Color {
    static let skyInk = tone(0xffffff, 0x15171c)
    static let skyConfirmed = tone(0x51f2b0, 0x007e63)
    static let skyRecheck = tone(0xffcd59, 0xa26700)
    static let skyWeak = tone(0xfe776c, 0xa81c2f)
    static let skyNext = tone(0x77c4ff, 0x0964b0)
    static let skyHollow = Color.primary.opacity(0.46)
    static let skyHair = Color.primary.opacity(0.13)
    static let skyQuiet = Color.primary.opacity(0.2)
    static func sky(_ level: String) -> Color {
        switch level {
        case "confirmed": skyConfirmed
        case "recheck": skyRecheck
        case "weak": skyWeak
        default: skyInk
        }
    }
}

// MARK: Reading a sky at one date

extension Sky {
    /// The dial leaves a gap at twelve, where the first and last day would touch.
    private static let gap = 0.03
    /// The dial position after everything saved so far.
    var end: Double { Double(today + 1) }

    func angle(_ at: Double) -> Double { (Self.gap / 2 + at / Double(size) * (1 - Self.gap)) * turn - turn / 4 }
    /// The saved moment under a finger. The days ahead rest on today.
    func position(_ dx: Double, _ dy: Double) -> Double {
        let share = (atan2(dy, dx) + turn / 4 + turn).truncatingRemainder(dividingBy: turn) / turn
        return share < Self.gap / 2 ? 0 : min(end, (share - Self.gap / 2) / (1 - Self.gap) * Double(size))
    }
    /// Noon on the slot's first day, so the calendar date survives any offset.
    func date(_ slot: Int) -> Date {
        let first = start.split(separator: "-").compactMap { Int($0) }
        guard first.count == 3 else { return .now }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: first[0], month: first[1], day: first[2] + slot * unit, hour: 12)) ?? .now
    }
    /// Where the dial stands after a share of the replay. Days with saved
    /// work take longer than empty ones.
    func replay(_ share: Double) -> Double {
        let weights = (0...today).map { slot in
            let work = slot < slots.count ? slots[slot].reduce(0, +) : 0
            return work > 0 ? 1 + Double(work).squareRoot() / 2 : 0.7
        }
        var left = max(0, share) * weights.reduce(0, +)
        for (slot, weight) in weights.enumerated() {
            if left < weight { return Double(slot) + left / weight }
            left -= weight
        }
        return end
    }
    /// Mock exams are not study topics, as in the session plan.
    func counts(_ at: Double, lesson: Int? = nil) -> (ideas: Int, started: Int, topics: Int) {
        let topics = (lesson.map { [lessons[$0]] } ?? lessons).flatMap(\.study)
        return (ideas.lazy.filter { $0.at <= at && (lesson == nil || $0.lesson == lesson) }.count,
                topics.lazy.filter { $0.level(at) != nil }.count, topics.count)
    }
    /// Calendar days from today to a target date.
    static func days(until target: String) -> Int? {
        guard let date = SessionTargetPicker.formatter.date(from: target) else { return nil }
        return Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: .now), to: Calendar.current.startOfDay(for: date)).day
    }
}
extension Sky.Lesson { var study: [Sky.Topic] { topics.filter { !$0.mock } } }
extension Sky.Topic {
    /// Nil until the topic starts.
    func level(_ at: Double) -> String? { steps.last { $0.at <= at }?.level }
}

struct SkyCamera: Equatable {
    var x = 0.0, y = 0.0, zoom = 1.0
    /// The constellation in focus, or -1 for the whole sky.
    var lesson = -1
}
struct SkyFrame {
    var at: Double
    var from = SkyCamera(), to = SkyCamera()
    /// Progress of the flight between both cameras.
    var flight = 1.0
    /// New ideas flare while time moves.
    var flare = false, held = false
    var topic: Int?, idea: Int?
}
enum SkyHit: Equatable { case dial(Double), lesson(Int), topic(Int, Int), idea(Int), empty }

// MARK: Painting

/// One sky at one size. Holds what stays the same between frames.
final class SkyScene {
    let sky: Sky
    let side: Double, dark: Bool
    let r, band, tall: Double
    private var c: Double { side / 2 }
    private struct Label { let lesson: Int; let lines: [String]; let x, y: Double }
    private typealias Box = (left: Double, top: Double, right: Double, bottom: Double)
    private let ages, glows, disc: [RGB]
    private let bulk, age: [Double]
    private let links: [(a: Int, b: Int, at: Double, across: Bool)]
    private let work: [[Int: Int]]
    private let tallest: Double
    /// Month names, or years once a slot covers four weeks, with their slots
    private let parts: [(name: String, begin: Int, end: Int)]
    /// Target dates as the rim writes them
    private let targets: [String]
    private var labels: [Label] = []
    private let text, sub: Color

    init(sky: Sky, side: Double, dark: Bool) {
        self.sky = sky; self.side = side; self.dark = dark
        let half = side / 2 - 6
        band = min(17, max(12.5, half * 0.046)); tall = min(44, max(22, half * 0.115))
        r = half - band - tall - 3
        ages = (dark ? [0xad6338, 0xd08a4e, 0xeab983, 0xf8e4c6, 0xeaf2ff] : [0xbb8a58, 0x9a6b48, 0x6b5a5c, 0x34466a, 0x0f2a55]).map(rgb)
        glows = (dark ? [0x93481d, 0xb8713a, 0xcd9a62, 0xb9ab98, 0x7fb0f2] : [0xd8aa74, 0xc99d78, 0xab9fa6, 0x8398bd, 0x6288c4]).map(rgb)
        disc = (dark ? [0x0f1115, 0x07080b] : [0xffffff, 0xf9f8f4]).map(rgb)
        text = dark ? Color(rgb(0xf5f3ee)) : Color(rgb(0x1a1a1c))
        sub = dark ? Color(rgb(0x9b9892)) : Color(rgb(0x77736c))
        let last = Double(max(1, sky.today))
        age = sky.ideas.map { $0.at.rounded(.down) / last }
        bulk = sky.ideas.map { 0.58 + 0.25 * Double($0.size).squareRoot() }
        links = sky.links.map { pair in
            let a = sky.ideas[pair[0]], b = sky.ideas[pair[1]]
            return (pair[0], pair[1], max(a.at, b.at), a.lesson != b.lesson)
        }
        work = sky.lessons.map { Dictionary($0.work.map { ($0[0], $0[1]) }, uniquingKeysWith: +) }
        tallest = Double(max(1, sky.slots.map { $0.reduce(0, +) }.max() ?? 1))
        let years = sky.unit > 7, dates = (0..<sky.size).map(sky.date), names = dates.map { Calendar.current.component(years ? .year : .month, from: $0) }
        let turns = [0] + dates.indices.dropFirst().filter { names[$0] != names[$0 - 1] } + [sky.size]
        parts = zip(turns, turns.dropFirst()).map { (dates[$0].formatted(years ? .dateTime.year() : .dateTime.month(.abbreviated)).uppercased(), $0, $1) }
        targets = sky.marks.map { SessionTargetPicker.formatter.date(from: $0.date)?.formatted(.dateTime.day().month(.abbreviated)) ?? $0.date }
        labels = placeLabels()
    }

    func closeUp(_ index: Int) -> SkyCamera {
        guard sky.lessons.indices.contains(index) else { return SkyCamera() }
        let l = sky.lessons[index]
        let reach = (l.topics.map { hypot($0.x - l.x, $0.y - l.y) } + sky.ideas.filter { $0.lesson == index }.map { hypot($0.x - l.x, $0.y - l.y) }).max() ?? 0
        return SkyCamera(x: l.x, y: l.y, zoom: max(1, sky.radius / (max(30, reach) + 11)), lesson: index)
    }

    /// Lens for a frame. Star sizes grow slower than the distances between them.
    private struct Lens {
        let t, x, y, zoom, k, size, line, near, c: Double
        let from, to: Int
        func point(_ px: Double, _ py: Double) -> CGPoint { CGPoint(x: c + (px - x) * k, y: c + (py - y) * k) }
        func clear(_ lesson: Int) -> Double { mix(from < 0 || from == lesson ? 1 : 0.14, to < 0 || to == lesson ? 1 : 0.14, t) }
    }
    private func lens(_ f: SkyFrame) -> Lens {
        let t = f.flight < 0.5 ? 4 * pow(f.flight, 3) : 1 - pow(-2 * f.flight + 2, 3) / 2
        let zoom = exp(mix(log(f.from.zoom), log(f.to.zoom), t))
        // The close-up moves across the screen at an even pace, in and out.
        let s = f.to.zoom >= f.from.zoom ? 1 - (1 - t) * f.from.zoom / zoom : t * f.to.zoom / zoom
        let unit = pow(r / 160, 0.85) * min(1.6, max(0.45, pow(260 / sky.radius, 0.6)))
        return Lens(t: t, x: mix(f.from.x, f.to.x, s), y: mix(f.from.y, f.to.y, s), zoom: zoom, k: r / sky.radius * 0.97 * zoom,
                    size: unit * pow(zoom, 0.52), line: unit * pow(zoom, 0.4),
                    near: mix(f.from.lesson < 0 ? 0 : 1, f.to.lesson < 0 ? 0 : 1, t), c: c, from: f.from.lesson, to: f.to.lesson)
    }
    /// Where an interrupted flight has got to.
    func camera(_ f: SkyFrame) -> SkyCamera {
        let l = lens(f)
        return SkyCamera(x: l.x, y: l.y, zoom: l.zoom, lesson: f.to.lesson)
    }

    func draw(_ context: inout GraphicsContext, _ frame: SkyFrame) {
        let lens = lens(frame), at = frame.at, centre = CGPoint(x: c, y: c)
        let round = Path(ellipseIn: CGRect(x: c - r, y: c - r, width: 2 * r, height: 2 * r))
        context.fill(round, with: .radialGradient(Gradient(colors: disc.map { Color($0) }), center: centre, startRadius: 0, endRadius: r))
        var inner = context
        inner.clip(to: round)
        if let glow = glow(at) {
            var light = inner
            light.blendMode = dark ? .plusLighter : .multiply
            light.opacity = mix(1, 0.8, lens.near)
            let half = sky.radius * 1.12, corner = lens.point(-half, -half)
            light.draw(Image(decorative: glow, scale: 1).interpolation(.high), in: CGRect(x: corner.x, y: corner.y, width: 2 * half * lens.k, height: 2 * half * lens.k))
        }
        // The rim lights the edge of the disc, like glass.
        let air = dark ? RGB(146, 178, 226) / 255 : RGB(70, 74, 92) / 255, strength = dark ? 0.16 : 0.1
        inner.fill(round, with: .radialGradient(Gradient(stops: [.init(color: Color(air, 0), location: 0), .init(color: Color(air, 0.22 * strength), location: 0.55),
            .init(color: Color(air, strength), location: 1)]), center: centre, startRadius: r * 0.8, endRadius: r))

        // Reasoning chains
        for across in [false, true] {
            for link in links where link.across == across && link.at <= at {
                inner.opacity = min(lens.clear(sky.ideas[link.a].lesson), lens.clear(sky.ideas[link.b].lesson)) * (dark ? 0.15 : 0.18)
                inner.stroke(chain(link.a, link.b, across, lens), with: .color(text), lineWidth: 0.42 * lens.line)
            }
        }
        // The plan. Solid once both ends have started.
        let star = 2.25 * lens.size, ring = star * mix(0.66, 0.98, lens.near)
        for (index, lesson) in sky.lessons.enumerated() where lesson.at <= at {
            for edge in lesson.edges {
                let a = lesson.topics[edge[0]], b = lesson.topics[edge[1]], lit = a.level(at) != nil && b.level(at) != nil
                let p = lens.point(a.x, a.y), q = lens.point(b.x, b.y), d = max(1, hypot(q.x - p.x, q.y - p.y)), cut = min(star * 2, d / 3)
                let dx = (q.x - p.x) / d * cut, dy = (q.y - p.y) / d * cut
                inner.opacity = lens.clear(index) * (lit ? 0.62 : 0.6)
                inner.stroke(Path { $0.move(to: CGPoint(x: p.x + dx, y: p.y + dy)); $0.addLine(to: CGPoint(x: q.x - dx, y: q.y - dy)) },
                             with: .color(lit ? text : sub),
                             style: StrokeStyle(lineWidth: (lit ? 0.62 : 0.72) * lens.line, lineCap: .round, dash: lit ? [] : [0.1, 2.7 * lens.line]))
            }
        }
        for (i, idea) in sky.ideas.enumerated() {
            if idea.at > at { break }
            let flare = frame.flare ? max(0, 1 - (at - idea.at) / max(2, Double(sky.today) * 0.06)) : 0
            let size = bulk[i] * lens.size * (1 + flare * 1.6), p = lens.point(idea.x, idea.y)
            inner.opacity = lens.clear(idea.lesson)
            inner.fill(circle(p, size), with: .color(Color(blend(ages, age[i]))))
            if flare > 0.03 && dark { halo(inner, p, size * 6, .white, flare * 0.5) }
        }
        for (index, lesson) in sky.lessons.enumerated() where lesson.at <= at {
            inner.opacity = lens.clear(index)
            for topic in lesson.topics { mark(inner, lens.point(topic.x, topic.y), star, ring, topic.level(at), lens.line) }
        }
        if lens.near < 1 { paintLabels(inner, lens, at) }
        if frame.to.lesson >= 0 && lens.near > 0.6 { nameTopics(inner, lens, frame, (lens.near - 0.6) / 0.4, star, ring) }
        point(inner, frame, lens, star)
        dial(context, frame, lens.t)
    }

    private func circle(_ p: CGPoint, _ r: Double) -> Path { Path(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r)) }
    private func chain(_ a: Int, _ b: Int, _ across: Bool, _ lens: Lens) -> Path {
        let from = sky.ideas[a], to = sky.ideas[b]
        return Path { path in
            path.move(to: lens.point(from.x, from.y))
            if across { path.addQuadCurve(to: lens.point(to.x, to.y), control: lens.point((from.x + to.x) * 0.38, (from.y + to.y) * 0.38)) }
            else { path.addLine(to: lens.point(to.x, to.y)) }
        }
    }
    private func halo(_ context: GraphicsContext, _ p: CGPoint, _ r: Double, _ colour: Color, _ alpha: Double) {
        var light = context
        light.blendMode = .plusLighter
        light.opacity *= alpha
        light.fill(circle(p, r), with: .radialGradient(Gradient(stops: [.init(color: colour, location: 0), .init(color: colour.opacity(0.32), location: 0.3),
            .init(color: colour.opacity(0), location: 1)]), center: p, startRadius: 0, endRadius: r))
    }
    private func mark(_ context: GraphicsContext, _ p: CGPoint, _ r: Double, _ ring: Double, _ level: String?, _ line: Double) {
        guard let level else {
            context.fill(circle(p, ring), with: .color(Color(disc[1])))
            context.stroke(circle(p, ring), with: .color(sub.opacity(0.66)), lineWidth: 0.6 * line)
            return
        }
        let colour = Color.sky(level)
        if dark { halo(context, p, r * 5, colour, 0.5) }
        if level == "confirmed" { context.fill(SkyMark.star(p, r * 2.9, r * 0.8), with: .color(colour)) }
        context.fill(circle(p, r), with: .color(colour))
        if level == "weak" { context.stroke(circle(p, r * 1.85), with: .color(colour), lineWidth: 0.7 * line) }
        // An open ring asks for another look, also without colour.
        if level == "recheck" { context.stroke(SkyMark.open(p, r * 1.85), with: .color(colour), lineWidth: 0.7 * line) }
    }
    /// What the open page is about, drawn above the names.
    private func point(_ context: GraphicsContext, _ frame: SkyFrame, _ lens: Lens, _ star: Double) {
        var top = context
        top.opacity = lens.near
        if let i = frame.idea, sky.ideas[i].at <= frame.at {
            let own = links.filter { ($0.a == i || $0.b == i) && $0.at <= frame.at }
            for link in own { top.stroke(chain(link.a, link.b, link.across, lens), with: .color(text), lineWidth: 0.6 * lens.line) }
            for j in Set([i] + own.flatMap { [$0.a, $0.b] }) {
                top.fill(circle(lens.point(sky.ideas[j].x, sky.ideas[j].y), bulk[j] * lens.size * (i == j ? 1.3 : 1.1)), with: .color(Color(blend(ages, age[j]))))
            }
            top.stroke(circle(lens.point(sky.ideas[i].x, sky.ideas[i].y), bulk[i] * lens.size * 1.3 + 4), with: .color(text), lineWidth: 1.4)
        }
        if let i = frame.topic, frame.to.lesson >= 0 {
            let topic = sky.lessons[frame.to.lesson].topics[i]
            top.stroke(circle(lens.point(topic.x, topic.y), star * 2.5), with: .color(text), lineWidth: 1.4)
        }
    }

    // MARK: Glow

    private static let cells = 180
    private var sum = [Float](repeating: 0, count: cells * cells), warmth = [Float](repeating: 0, count: cells * cells)
    private var shown = 0
    private var image: CGImage?
    /// Tone-mapped density of recorded ideas, tinted by their mean age.
    private func glow(_ at: Double) -> CGImage? {
        let n = Self.cells, count = sky.ideas.firstIndex { $0.at > at } ?? sky.ideas.count
        if count == shown { return image }
        let scale = Double(n) / (2 * sky.radius * 1.12), sigma = 8.6 * scale, span = (sigma * 3.2).rounded(.up)
        func add(_ index: Int, _ sign: Double) {
            let px = Double(n) / 2 + sky.ideas[index].x * scale, py = Double(n) / 2 + sky.ideas[index].y * scale
            guard px + span > 0, py + span > 0, px - span < Double(n), py - span < Double(n) else { return }
            for y in max(0, Int(py - span))...min(n - 1, Int(py + span)) {
                for x in max(0, Int(px - span))...min(n - 1, Int(px + span)) {
                    let v = sign * exp(-(pow(Double(x) + 0.5 - px, 2) + pow(Double(y) + 0.5 - py, 2)) / (2 * sigma * sigma))
                    sum[y * n + x] += Float(v)
                    warmth[y * n + x] += Float(v * age[index])
                }
            }
        }
        if count == 0 {
            for i in sum.indices { sum[i] = 0; warmth[i] = 0 }
        } else if count > shown { for i in shown..<count { add(i, 1) } } else { for i in count..<shown { add(i, -1) } }
        shown = count
        let ramp = (0...64).map { blend(glows, Double($0) / 64) }, strength = dark ? 0.62 : 0.4
        var bytes = [UInt8](repeating: 0, count: n * n * 4)
        for i in 0..<n * n where sum[i] >= 0.004 {
            let v = Double(sum[i]), colour = ramp[min(64, max(0, Int((Double(warmth[i]) / v * 64).rounded())))]
            let alpha = strength * pow(min(1, log1p(v * 1.5) / 3.434), 1.25) * 255
            bytes[i * 4] = UInt8(colour.x * alpha); bytes[i * 4 + 1] = UInt8(colour.y * alpha); bytes[i * 4 + 2] = UInt8(colour.z * alpha)
            bytes[i * 4 + 3] = UInt8(alpha)
        }
        image = CGDataProvider(data: Data(bytes) as CFData).flatMap {
            CGImage(width: n, height: n, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: n * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: $0, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        }
        return image
    }

    // MARK: Names

    /// Star atlases set constellation names in italics.
    private var labelFont: UIFont {
        let size = min(14.5, max(11.5, r * 0.041)), base = UIFont.systemFont(ofSize: size, weight: .medium)
        return base.fontDescriptor.withDesign(.serif)?.withSymbolicTraits(.traitItalic).map { UIFont(descriptor: $0, size: size) } ?? base
    }
    private var topicFont: UIFont { .systemFont(ofSize: min(12.5, max(11, r * 0.036)), weight: .medium) }
    private func width(_ text: String, _ font: UIFont) -> Double { (text as NSString).size(withAttributes: [.font: font]).width }
    private func wrap(_ text: String, _ most: Double, _ rows: Int, _ font: UIFont) -> [String] {
        var lines = [""]
        for word in text.split(whereSeparator: \.isWhitespace) {
            let longer = lines.last!.isEmpty ? String(word) : lines.last! + " " + word
            if !lines.last!.isEmpty && lines.count < rows && width(longer, font) > most { lines.append(String(word)) }
            else { lines[lines.count - 1] = longer }
        }
        var last = lines.last!
        if width(last, font) > most {
            while last.count > 1 && width(last + "…", font) > most {
                last.removeLast()
                while let end = last.last, " ,.;:–-".contains(end) { last.removeLast() }
            }
            lines[lines.count - 1] = last + "…"
        }
        return lines
    }

    /// Titles sit just above their constellation, clear of stars and of each
    /// other. Crowded skies drop the titles that find no room.
    private func placeLabels() -> [Label] {
        let lens = lens(SkyFrame(at: 0)), font = labelFont, size = font.pointSize
        let stars = sky.ideas.map { (lens.point($0.x, $0.y), 0.6) } + sky.lessons.flatMap { $0.topics.map { (lens.point($0.x, $0.y), $0.steps.isEmpty ? 0.6 : 12) } }
        let homes = sky.lessons.map { lens.point($0.x, $0.y) }
        func weight(_ l: Sky.Lesson) -> Int { l.topics.isEmpty ? -1 : l.topics.filter { !$0.steps.isEmpty }.count }
        var taken: [Box] = [], placed: [Label] = []
        for (index, lesson) in sky.lessons.enumerated().sorted(by: { (weight($1.element), $0.offset) < (weight($0.element), $1.offset) }) {
            let own = lesson.topics.isEmpty ? sky.ideas.filter { $0.lesson == index }.map { lens.point($0.x, $0.y) } : lesson.topics.map { lens.point($0.x, $0.y) }
            guard let left = own.map(\.x).min(), let right = own.map(\.x).max(), let top = own.map(\.y).min(), let bottom = own.map(\.y).max() else { continue }
            var best: (cost: Double, label: Label, box: Box)?
            for (most, rows, extra) in [(size * 11, 2, 0.0), (size * 8, 2, 1.5), (size * 6.5, 1, 4)] {
                let lines = wrap(lesson.title, most, rows, font), w = lines.map { width($0, font) }.max()!, h = Double(lines.count) * size * 1.14
                // A cut title says less, so it has to save more stars.
                let cut = lines.last!.hasSuffix("…") ? 24 * (1 - Double(lines.joined(separator: " ").count) / Double(lesson.title.count)) : 0
                var spots: [(Double, Double, Double)] = []
                for lift in [size * 0.6, size * 1.1] {
                    for shift in [0, -0.22, 0.22, -0.45, 0.45] {
                        spots.append(((left + right) / 2 + shift * (right - left), top - lift - h / 2, abs(shift) * 2))
                        spots.append(((left + right) / 2 + shift * (right - left), bottom + lift + h / 2, 2.5 + abs(shift) * 2))
                    }
                }
                for p in own { spots += [(p.x, p.y - h / 2 - size * 0.75, 3.5), (p.x, p.y + h / 2 + size * 0.75, 4.5)] }
                for (cx, cy, cost) in spots {
                    let reach = max(abs(cy - h / 2 - c), abs(cy + h / 2 - c)), room = max(0, pow(r * 0.965, 2) - reach * reach).squareRoot() - w / 2
                    if room < 0 { continue }
                    let x = min(c + room, max(c - room, cx)), box: Box = (x - w / 2 - 3, cy - h / 2 - 1, x + w / 2 + 3, cy + h / 2 + 1)
                    var total = cost + extra + cut + abs(x - cx) / 10
                    for (p, load) in stars where p.x > box.left - 2 && p.x < box.right + 2 && p.y > box.top - 2 && p.y < box.bottom + 2 { total += load }
                    // Two titles on top of each other would read as one.
                    for other in taken where box.left < other.right && box.right > other.left && box.top - size < other.bottom && box.bottom + size > other.top {
                        total += box.top < other.bottom && box.bottom > other.top ? 80 : 12
                    }
                    // A title beside a neighbour would name the wrong lesson.
                    let near = hypot(homes[index].x - x, homes[index].y - cy) * 0.9
                    for (i, home) in homes.enumerated() where i != index && hypot(home.x - x, home.y - cy) < near { total += 9 }
                    if total < best?.cost ?? .infinity { best = (total, Label(lesson: index, lines: lines, x: x, y: cy), box) }
                }
            }
            guard let best, best.cost <= 60 else { continue }
            taken.append(best.box)
            placed.append(best.label)
        }
        return placed
    }

    /// Writes with a soft edge, so words stay legible above the glow.
    private func write(_ context: GraphicsContext, _ paint: (inout GraphicsContext) -> Void) {
        var soft = context
        soft.addFilter(.shadow(color: Color(disc[1], 0.9), radius: 1.2))
        soft.addFilter(.shadow(color: Color(disc[1], 0.9), radius: 3))
        soft.drawLayer(content: paint)
    }
    private func paintLabels(_ context: GraphicsContext, _ lens: Lens, _ at: Double) {
        let font = labelFont, base = r / sky.radius * 0.97
        write(context) { layer in
            for label in self.labels {
                let shown = min(1, max(0, (at - self.sky.lessons[label.lesson].at) / max(0.5, Double(self.sky.today) * 0.02)))
                layer.opacity = pow(1 - lens.near, 2) * shown * 0.9
                if layer.opacity < 0.01 { continue }
                let p = lens.point((label.x - self.c) / base, (label.y - self.c) / base)
                for (i, line) in label.lines.enumerated() {
                    layer.draw(Text(line).font(Font(font as CTFont)).foregroundColor(self.text),
                               at: CGPoint(x: p.x, y: p.y + (Double(i) - Double(label.lines.count - 1) / 2) * font.pointSize * 1.14))
                }
            }
        }
    }

    /// Offsets from the star.
    private struct Name { let topic: Int; let lines: [String]; let dx, dy: Double; let anchor: UnitPoint }
    private var named: (key: [Int], names: [Name]) = ([], [])
    /// Finds room beside the started topics of one lesson, once per close-up.
    private func placeNames(_ index: Int, _ at: Double) -> [Name] {
        let lesson = sky.lessons[index], started = lesson.topics.map { $0.level(at) != nil }, key = [index, started.filter { $0 }.count]
        if named.key == key { return named.names }
        let view = closeUp(index), lens = lens(SkyFrame(at: at, from: view, to: view)), stars = lesson.topics.map { lens.point($0.x, $0.y) }
        let font = topicFont, size = font.pointSize, star = 2.25 * lens.size
        func rank(_ i: Int) -> Int { lesson.topics[i].id == lesson.next ? 0 : lesson.topics[i].level != "unscored" ? 1 : 2 }
        func place(_ i: Int, _ taken: [Box]) -> (name: Name, box: Box)? {
            let topic = lesson.topics[i], gap = star * (topic.id == lesson.next ? 2.6 : topic.level == "confirmed" ? 2.8 : 1.9) + 6
            var best: (cost: Double, name: Name, box: Box)?
            for (most, rows, extra) in [(11.0, 2, 0.0), (8, 3, 1)] {
                let lines = wrap(topic.title, size * most, rows, font), w = lines.map { width($0, font) }.max()!, h = Double(lines.count) * size * 1.16
                // Beside the star, above, below, then its corners
                for (turn, side) in [(1.0, 0.0), (-1, 0), (0, -1), (0, 1), (1, -1), (1, 1), (-1, -1), (-1, 1)].enumerated() {
                    let (h2, v2) = side, dx = h2 * gap * (v2 == 0 ? 1 : 0.55), dy = v2 * (h / 2 + (h2 == 0 ? gap - 3 : gap * 0.4))
                    let left = stars[i].x + dx - w * (1 - h2) / 2, y = stars[i].y + dy, box: Box = (left - 2, y - h / 2 - 1, left + w + 2, y + h / 2 + 1)
                    guard hypot(max(c - box.left, box.right - c), max(c - box.top, box.bottom - c)) < r * 0.975,
                          !taken.contains(where: { box.left < $0.right && box.right > $0.left && box.top < $0.bottom && box.bottom > $0.top }) else { continue }
                    var cost = extra + Double(turn) / 4 + (lines.last!.hasSuffix("…") ? 2 : 0)
                    for (k, p) in stars.enumerated() where k != i && p.x + star * 1.5 > box.left && p.x - star * 1.5 < box.right && p.y + star * 1.5 > box.top && p.y - star * 1.5 < box.bottom {
                        cost += started[k] ? 10 : 1.5
                    }
                    if cost < best?.cost ?? 8 { best = (cost, Name(topic: i, lines: lines, dx: dx, dy: dy, anchor: h2 == 0 ? .center : h2 > 0 ? .leading : .trailing), box) }
                }
            }
            return best.map { ($0.name, $0.box) }
        }
        // A name without room goes first in the next try.
        var order = stars.indices.filter { started[$0] }.sorted { (rank($0), $0) < (rank($1), $1) }
        named = (key, [])
        for _ in 0..<5 {
            var taken: [Box] = [], names: [Name] = [], missed: [Int] = []
            for i in order {
                if let (name, box) = place(i, taken) { names.append(name); taken.append(box) } else { missed.append(i) }
            }
            if names.count > named.names.count { named.names = names }
            if missed.isEmpty { break }
            order = missed + order.filter { !missed.contains($0) }
        }
        return named.names
    }
    /// Started topics carry their name. The rest carry their plan number,
    /// where the ring has room for it.
    private func nameTopics(_ context: GraphicsContext, _ lens: Lens, _ frame: SkyFrame, _ alpha: Double, _ star: Double, _ ring: Double) {
        let lesson = sky.lessons[frame.to.lesson], font = topicFont, size = font.pointSize
        var plain = context
        plain.opacity = alpha
        if let next = lesson.topics.first(where: { $0.id == lesson.next }) {
            plain.stroke(circle(lens.point(next.x, next.y), star * 2.6), with: .color(.skyNext), lineWidth: 1.1 * lens.line)
        }
        if ring > 6 {
            for (i, topic) in lesson.topics.enumerated() where topic.level(frame.at) == nil {
                plain.draw(Text("\(i + 1)").font(.system(size: min(size * 0.86, ring * 1.12), weight: .semibold)).foregroundColor(sub), at: lens.point(topic.x, topic.y))
            }
        }
        let names = placeNames(frame.to.lesson, frame.at)
        write(plain) { layer in
            for name in names {
                let topic = lesson.topics[name.topic], p = lens.point(topic.x, topic.y)
                for (i, line) in name.lines.enumerated() {
                    layer.draw(Text(line).font(Font(font as CTFont)).foregroundColor(frame.idea == nil ? self.text : self.sub),
                               at: CGPoint(x: p.x + name.dx, y: p.y + name.dy + (Double(i) - Double(name.lines.count - 1) / 2) * size * 1.16), anchor: name.anchor)
                }
            }
        }
    }

    // MARK: Dial

    private func on(_ a: Double, _ radius: Double) -> CGPoint { CGPoint(x: c + cos(a) * radius, y: c + sin(a) * radius) }
    func knob(_ at: Double) -> CGPoint { on(sky.angle(min(Double(sky.size), at)), r + band / 2) }

    /// The rim is the calendar: one mark per slot, as long as the work saved
    /// in it. In a close-up only that lesson's share stays lit.
    private func dial(_ context: GraphicsContext, _ frame: SkyFrame, _ t: Double) {
        let outer = r + band, foot = outer + 3, centre = CGPoint(x: c, y: c)
        var top = context
        func spoke(_ a: Double, _ from: Double, _ to: Double) -> Path { Path { $0.move(to: self.on(a, from)); $0.addLine(to: self.on(a, to)) } }
        func strip(_ from: Double, _ to: Double) -> Path {
            Path {
                $0.addArc(center: centre, radius: outer, startAngle: .radians(self.sky.angle(from)), endAngle: .radians(self.sky.angle(to)), clockwise: false)
                $0.addArc(center: centre, radius: self.r, startAngle: .radians(self.sky.angle(to)), endAngle: .radians(self.sky.angle(from)), clockwise: true)
                $0.closeSubpath()
            }
        }
        top.fill(strip(0, Double(sky.size)), with: .color(text.opacity(dark ? 0.075 : 0.05)))
        // The days so far carry the colour scale of the ideas learned in them.
        let share = (sky.angle(sky.end) - sky.angle(0)) / turn
        top.opacity = dark ? 0.26 : 0.2
        top.fill(strip(0, max(0.01, frame.at)), with: .conicGradient(Gradient(stops: ages.enumerated().map {
            .init(color: Color($0.element), location: share * Double($0.offset) / Double(ages.count - 1))
        }), center: centre, angle: .radians(sky.angle(0))))
        top.opacity = 0.24
        top.stroke(circle(centre, r), with: .color(text), lineWidth: 0.9)

        let font = UIFont.systemFont(ofSize: band * 0.6, weight: .semibold)
        for part in parts {
            let from = sky.angle(Double(part.begin)), to = sky.angle(Double(part.end)), middle = (from + to) / 2, room = (width(part.name, font) * 1.25 + 6) / r
            // The date on a pin stands in for the name it would cross.
            if to - from > room && !sky.marks.contains(where: { abs(sky.angle(Double($0.slot) + 0.5) - middle) < room / 2 }) { arc(context, part.name, middle, r + band / 2, font) }
            if part.end < sky.size { top.stroke(spoke(to, r, outer), with: .color(text), lineWidth: 0.7) }
        }

        let line = min(3.6, max(1, turn / Double(sky.size) * foot * 0.42))
        func own(_ lesson: Int, _ slot: Int, _ all: Int) -> Double { length(lesson < 0 ? all : work[lesson][slot] ?? 0) }
        for slot in 0..<sky.size {
            let a = sky.angle(Double(slot) + 0.5), all = slot < sky.slots.count ? sky.slots[slot].reduce(0, +) : 0
            if all == 0 {
                top.opacity = slot <= sky.today ? 0.6 : 0.34
                top.stroke(spoke(a, foot, foot + 2.4), with: .color(sub), lineWidth: 0.8)
                continue
            }
            let colour = Color(blend(ages, Double(slot) / Double(max(1, sky.today)))), mine = mix(own(frame.from.lesson, slot, all), own(frame.to.lesson, slot, all), t)
            top.opacity = 0.2
            top.stroke(spoke(a, foot, foot + length(all)), with: .color(colour), lineWidth: line)
            top.opacity = 1
            if Double(slot) < frame.at && mine > 0.5 { top.stroke(spoke(a, foot, foot + mine), with: .color(colour), lineWidth: line) }
        }

        // Target dates
        let small = UIFont.systemFont(ofSize: min(12, max(11, band * 0.72)), weight: .semibold), focus = frame.to.lesson < 0 ? nil : sky.lessons[frame.to.lesson].id
        var last = -Double.infinity
        for (mark, name) in zip(sky.marks, targets) {
            let a = sky.angle(Double(mark.slot) + 0.5), tip = on(a, foot + 9)
            top.opacity = focus == nil || mark.lessons.contains(focus!) ? 1 : mix(1, 0.25, t)
            top.stroke(spoke(a, r, foot + 8), with: .color(text), lineWidth: 1.1)
            top.fill(circle(tip, 2.4), with: .color(text))
            if (a - last) * foot < 38 { continue }
            last = a
            let w = width(name, small), p = on(a, foot + 16)
            top.draw(Text(name).font(Font(small as CTFont)).foregroundColor(text),
                     at: CGPoint(x: min(side - w - 2, max(2, cos(a) < 0 ? p.x - w : p.x)), y: min(side - 8, max(8, p.y))), anchor: .leading)
        }

        let size = min(13, band * 0.86) * (frame.held ? 1.25 : 1), p = knob(frame.at)
        var raised = context
        raised.addFilter(.shadow(color: .black.opacity(dark ? 0.7 : 0.3), radius: 3, y: 1))
        raised.fill(circle(p, size), with: .color(.white))
        context.fill(circle(p, size * 0.3), with: .color(Color(rgb(0x15171c))))
    }
    private func length(_ n: Int) -> Double { n == 0 ? 0 : max(3, Double(n) / tallest * tall) }
    private func arc(_ context: GraphicsContext, _ text: String, _ angle: Double, _ radius: Double, _ font: UIFont) {
        let space = band * 0.14, steps = text.map { width(String($0), font) + space }, way = sin(angle) > 0.02 ? -1.0 : 1
        var a = angle - way * (steps.reduce(0, +) - space) / 2 / radius
        for (letter, step) in zip(text, steps) {
            a += way * step / 2 / radius
            var place = context
            place.translateBy(x: c + cos(a) * radius, y: c + sin(a) * radius)
            place.rotate(by: .radians(a + way * turn / 4))
            place.draw(Text(String(letter)).font(Font(font as CTFont)).foregroundColor(sub), at: .zero)
            a += way * step / 2 / radius
        }
    }

    // MARK: Touch

    /// What a finger touches. From afar that is a lesson, up close a star.
    func hit(_ p: CGPoint, _ frame: SkyFrame) -> SkyHit {
        let away = hypot(p.x - c, p.y - c)
        if away > r - 4 { return away < r + band + tall + 6 ? .dial(sky.position(p.x - c, p.y - c)) : .empty }
        let lens = lens(frame), at = frame.at
        if frame.to.lesson < 0 {
            let reach = r / sky.radius
            return sky.lessons.indices.filter { sky.lessons[$0].at <= at }.map { ($0, hypot(lens.point(sky.lessons[$0].x, sky.lessons[$0].y).x - p.x, lens.point(sky.lessons[$0].x, sky.lessons[$0].y).y - p.y) / (sky.lessons[$0].r * reach)) }
                .min { $0.1 < $1.1 }.flatMap { $0.1 < 1.25 ? .lesson($0.0) : nil } ?? .empty
        }
        var found = SkyHit.empty, nearest = Double.infinity
        func offer(_ hit: SkyHit, _ x: Double, _ y: Double, _ reach: Double) {
            let q = lens.point(x, y), d = hypot(q.x - p.x, q.y - p.y)
            if d < reach && d - reach * 0.3 < nearest { nearest = d - reach * 0.3; found = hit }
        }
        for (i, idea) in sky.ideas.enumerated() where idea.at <= at && idea.lesson == frame.to.lesson { offer(.idea(i), idea.x, idea.y, 16) }
        for (i, topic) in sky.lessons[frame.to.lesson].topics.enumerated() { offer(.topic(frame.to.lesson, i), topic.x, topic.y, max(24, 4 * lens.size)) }
        return found
    }
}

/// The sky's marks, for lists and the legend.
struct SkyMark: View {
    var level: String?
    var next = false
    var size = 15.0
    var body: some View {
        Canvas { context, box in Self.draw(context, CGPoint(x: box.width / 2, y: box.height / 2), size * 0.247, level, next) }
            .frame(width: size, height: size).accessibilityHidden(true)
    }
    static func draw(_ context: GraphicsContext, _ p: CGPoint, _ r: Double, _ level: String?, _ next: Bool = false) {
        func ring(_ radius: Double) -> Path { Path(ellipseIn: CGRect(x: p.x - radius, y: p.y - radius, width: 2 * radius, height: 2 * radius)) }
        let edge = r * 0.29
        if next { context.stroke(ring(r * 1.85), with: .color(.skyNext), lineWidth: edge) }
        guard let level else { return context.stroke(ring(r * 0.8), with: .color(.skyHollow), lineWidth: edge) }
        let colour = GraphicsContext.Shading.color(.sky(level))
        if level == "confirmed" { return context.fill(star(p, r * 1.75, r * 0.72), with: colour) }
        context.fill(ring(r * (level == "unscored" ? 0.95 : 0.72)), with: colour)
        if level == "weak" { context.stroke(ring(r * 1.35), with: colour, lineWidth: edge) }
        if level == "recheck" { context.stroke(open(p, r * 1.35), with: colour, lineWidth: edge) }
    }
    static func star(_ p: CGPoint, _ reach: Double, _ waist: Double) -> Path {
        Path { path in
            path.addLines((0..<8).map { i in
                let a = Double(i) * .pi / 4 - .pi / 2, d = i % 2 == 0 ? reach : waist
                return CGPoint(x: p.x + cos(a) * d, y: p.y + sin(a) * d)
            })
            path.closeSubpath()
        }
    }
    static func open(_ p: CGPoint, _ r: Double) -> Path {
        Path { $0.addArc(center: p, radius: r, startAngle: .zero, endAngle: .degrees(270), clockwise: false) }
    }
}

// MARK: The living chart

private struct SkyMotion {
    struct Tween {
        let start = Date.now
        let length: TimeInterval
        func share(_ now: Date) -> Double { min(1, max(0, now.timeIntervalSince(start) / length)) }
    }
    /// Resting place of the dial. Nil follows today.
    var at: Double?
    var lapse, flight: Tween?
    var from = SkyCamera(), to = SkyCamera()
    var held = false
    var idle: Bool { lapse == nil && flight == nil }

    func frame(_ sky: Sky, _ now: Date) -> SkyFrame {
        SkyFrame(at: lapse.map { sky.replay($0.share(now)) } ?? min(at ?? sky.end, sky.end), from: from, to: to, flight: flight?.share(now) ?? 1,
                 flare: lapse != nil || held, held: held)
    }
    mutating func settle(_ now: Date) {
        if lapse?.share(now) == 1 { lapse = nil }
        if flight?.share(now) == 1 { flight = nil }
    }
}

enum SkyPick: Equatable { case topic(lesson: String, id: String), idea(String) }

struct SkyView: View {
    let sky: Sky
    /// The widest the chart may get.
    let disc: Double
    @Binding var lesson: String?
    @Binding var pick: SkyPick?
    /// The page must not scroll while the dial is held.
    @Binding var held: Bool
    @State private var motion = SkyMotion()
    @State private var cache = Cache()
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.colorScheme) private var scheme
    private final class Cache { var scene: SkyScene? }
    /// The time-lapse opens the view once per launch.
    @MainActor private static var played = false

    private var index: Int? { sky.lessons.firstIndex { $0.id == lesson } }
    private func scene(_ side: Double) -> SkyScene {
        if let scene = cache.scene, scene.side == side, scene.dark == (scheme == .dark), scene.sky == sky { return scene }
        let scene = SkyScene(sky: sky, side: side, dark: scheme == .dark)
        cache.scene = scene
        return scene
    }

    var body: some View {
        TimelineView(.animation(paused: motion.idle)) { clock in
            let frame = frame(clock.date)
            VStack(spacing: 0) {
                heading(frame.at)
                GeometryReader { space in chart(frame, max(120, min(space.size.width, space.size.height))) }
                    .aspectRatio(1, contentMode: .fit).frame(maxWidth: disc).id("disc").frame(maxWidth: .infinity)
                    .overlay(alignment: .topLeading) { if index != nil { back } }
                    .overlay(alignment: .bottomTrailing) { play(frame.at) }
            }.onChange(of: clock.date) { _, now in motion.settle(now) }
        }
        .onAppear {
            motion.to = camera()
            guard !Self.played else { return }
            Self.played = true
            if !still { replay(2.6) }
        }
        .onChange(of: lesson) { fly() }
        .onChange(of: sky) { if motion.flight == nil { motion.to = camera() } }
        .onDisappear { motion.lapse = nil; motion.flight = nil }
    }

    private func frame(_ now: Date) -> SkyFrame {
        var frame = motion.frame(sky, now)
        // A refreshed report can drop the lesson a flight was heading for.
        if frame.from.lesson >= sky.lessons.count { frame.from = SkyCamera() }
        if frame.to.lesson >= sky.lessons.count { frame.to = SkyCamera() }
        guard frame.to.lesson >= 0 else { return frame }
        switch pick {
        case .topic(_, let id)?: frame.topic = sky.lessons[frame.to.lesson].topics.firstIndex { $0.id == id }
        case .idea(let id)?: frame.idea = sky.ideas.firstIndex { $0.id == id }
        case nil: break
        }
        return frame
    }
    private func camera() -> SkyCamera {
        guard let index else { return SkyCamera() }
        return (cache.scene ?? SkyScene(sky: sky, side: 320, dark: true)).closeUp(index)
    }
    private func fly() {
        let now = Date.now, frame = frame(now)
        motion.from = cache.scene?.camera(frame) ?? motion.to
        motion.to = camera()
        motion.flight = still ? nil : .init(length: index == nil ? 0.62 : 0.78)
    }
    private func replay(_ length: TimeInterval = 3.4) {
        motion.at = nil
        motion.lapse = .init(length: length)
    }
    private func seek(_ at: Double) {
        motion.lapse = nil
        motion.at = at >= sky.end - 0.4 && !motion.held ? nil : at
    }

    private func date(_ at: Double) -> String? {
        guard motion.lapse != nil || at < sky.end - 0.001 else { return nil }
        let slot = max(0, Int((at - 0.001).rounded(.up)) - 1)
        let day = slot >= sky.today ? Date.now : Calendar.current.date(byAdding: .day, value: -1, to: sky.date(slot + 1))!
        return "by " + day.formatted(.dateTime.day().month(.wide))
    }

    private func heading(_ at: Double) -> some View {
        let counts = sky.counts(at, lesson: index), focus = index.map { sky.lessons[$0] }, date = date(at)
        let topics = counts.topics == 0 ? nil : "\(counts.started) of \(counts.topics) \(focus == nil ? "planned topics" : counts.topics == 1 ? "topic" : "topics") started"
        let line = [topics, focus == nil || (counts.ideas == 0 && topics != nil) ? nil : counted(counts.ideas, "idea")].compactMap { $0 }.joined(separator: ", ") + (date.map { " " + $0 } ?? "")
        return VStack(alignment: .leading, spacing: 2) {
            Text(focus?.title ?? counted(counts.ideas, "idea"))
                .font(.system(focus == nil ? .largeTitle : .title2, design: .serif, weight: .semibold)).monospacedDigit()
                .lineLimit(1).minimumScaleFactor(focus == nil ? 1 : 0.82).frame(minHeight: 42, alignment: .bottomLeading)
                .accessibilityAddTraits(.isHeader)
            Text(line.isEmpty ? " " : line).font(.subheadline).monospacedDigit().foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20)
    }

    private func chart(_ frame: SkyFrame, _ side: Double) -> some View {
        let scene = scene(side)
        let counts = sky.counts(frame.at, lesson: index)
        return Canvas { context, _ in scene.draw(&context, frame) }
            .contentShape(Rectangle())
            .gesture(SpatialTapGesture(coordinateSpace: .named("sky")).onEnded { tap($0.location, scene) })
            .simultaneousGesture(MagnifyGesture().onEnded { value in
                if value.magnification < 0.9 { pick = nil; lesson = nil }
                else if value.magnification > 1.1, lesson == nil, case .lesson(let i) = scene.hit(value.startLocation, frame) { lesson = sky.lessons[i].id }
            })
            .accessibilityElement()
            .accessibilityLabel(index.map { "Sky of " + sky.lessons[$0].title } ?? "Sky of everything you have learned")
            .accessibilityValue(counted(counts.ideas, "idea") + (counts.topics == 0 ? "" : ", \(counts.started) of \(counted(counts.topics, "topic")) started") + " " + (date(frame.at) ?? "so far"))
            .accessibilityHint("Adjust to see an earlier date")
            .accessibilityAdjustableAction { seek(min(sky.end, max(0, frame.at.rounded(.down) + ($0 == .increment ? 1 : -1)))) }
            .overlay {
                Circle().fill(.clear).contentShape(Circle()).frame(width: 54, height: 54).position(scene.knob(frame.at))
                    .highPriorityGesture(DragGesture(minimumDistance: 0, coordinateSpace: .named("sky")).onChanged { turnDial($0.location, side) }.onEnded { _ in release() })
                    .accessibilityHidden(true)
            }
            .coordinateSpace(name: "sky")
            .frame(width: side, height: side).frame(maxWidth: .infinity, maxHeight: .infinity)
            .sensoryFeedback(trigger: Int(frame.at)) { _, _ in motion.held ? .selection : nil }
    }

    private var back: some View {
        Button { pick = nil; lesson = nil } label: {
            Label("All sessions", systemImage: "chevron.left").font(.subheadline.weight(.medium)).padding(.horizontal, 13).frame(height: 38)
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: Capsule())
        }.buttonStyle(.plain).dynamicTypeSize(...DynamicTypeSize.xxLarge).padding(.leading, 16).padding(.top, 2)
    }
    private func play(_ at: Double) -> some View {
        let moving = motion.lapse != nil, past = !moving && at < sky.end - 0.001
        return Button { if past || moving { motion.lapse = nil; motion.at = nil } else { replay() } } label: {
            Group {
                if past { Text("Today").padding(.horizontal, 14) } else { Image(systemName: moving ? "forward.end.fill" : "play.fill").frame(width: 44) }
            }.font(.subheadline.weight(.medium)).frame(height: 44).background(Color(uiColor: .secondarySystemGroupedBackground), in: Capsule())
        }.buttonStyle(.plain).padding(.trailing, 16).accessibilityLabel(past ? "Back to today" : moving ? "Skip" : "Replay")
    }

    private func tap(_ point: CGPoint, _ scene: SkyScene) {
        guard motion.flight == nil else { return }
        switch scene.hit(point, frame(.now)) {
        case .dial(let at): seek(at)
        case .lesson(let i): lesson = sky.lessons[i].id
        case .topic(let l, let i): pick = .topic(lesson: sky.lessons[l].id, id: sky.lessons[l].topics[i].id)
        case .idea(let i): pick = .idea(sky.ideas[i].id)
        case .empty: if pick != nil { pick = nil } else { lesson = nil }
        }
    }
    private func turnDial(_ point: CGPoint, _ side: Double) {
        let now = motion.frame(sky, .now).at
        if !motion.held { motion.held = true; held = true; motion.lapse = nil }
        var at = sky.position(point.x - side / 2, point.y - side / 2)
        // Crossing the gap at twelve must not jump from today to the first day.
        if abs(at - now) > Double(sky.size) / 2 { at = now > Double(sky.size) / 2 ? sky.end : 0 }
        motion.at = at
    }
    private func release() {
        motion.held = false
        held = false
        if let at = motion.at { seek(at) }
    }
}

func counted(_ n: Int, _ one: String, _ many: String? = nil) -> String { "\(n) \(n == 1 ? one : many ?? one + "s")" }
