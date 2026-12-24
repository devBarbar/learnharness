import SwiftUI

// Every dot in these charts is one saved answer, review or card. The desktop
// draws the same ones in components/progress/progress-charts.tsx.

private func dot(_ x: Double, _ y: Double, _ r: Double) -> Path { Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)) }
private func rule(_ from: CGPoint, _ to: CGPoint) -> Path { Path { $0.move(to: from); $0.addLine(to: to) } }

func span(_ ms: Double) -> String {
    let minutes = (ms / 60000).rounded()
    func short(_ n: Double) -> String { n.formatted(.number.precision(.fractionLength(0...1)).grouping(.never)) }
    if minutes < 60 { return "\(Int(minutes)) min" }
    return minutes < 1440 ? short(minutes / 60) + " h" : short(minutes / 1440) + " d"
}

/// The plan in one line, in teaching order.
struct Beads: View {
    let lesson: Sky.Lesson
    var body: some View {
        Canvas { context, size in
            let step = min(14, (size.width - 14) / Double(max(1, lesson.topics.count - 1))), r = min(3.7, step * 0.3)
            for (i, topic) in lesson.topics.enumerated() {
                let level = topic.steps.last?.level
                SkyMark.draw(context, CGPoint(x: 7 + Double(i) * step, y: size.height / 2), level == nil ? r * 0.86 : r, level)
            }
        }.frame(height: 16).accessibilityHidden(true)
    }
}

/// Graded answers, placed by the confidence given with them.
struct Certainty: View {
    private struct Column { let stop, right, wrong: Int }
    private static let stops = [0, 30, 50, 70, 90, 100]
    let width: Double
    private let columns: [Column]
    private let across: Int
    private let pitch, above, below: Double

    init(answers: [(confidence: Int, correct: Bool)], width: Double) {
        self.width = width
        let near = Dictionary(grouping: answers) { answer in Self.stops.min { abs($0 - answer.confidence) < abs($1 - answer.confidence) }! }
        columns = Self.stops.filter { $0 >= 50 || near[$0] != nil }.map { stop in
            let all = near[stop] ?? [], right = all.filter(\.correct).count
            return Column(stop: stop, right: right, wrong: all.count - right)
        }
        // Shrink the dots, never their number, until the fullest column fits.
        let most = Double(columns.flatMap { [$0.right, $0.wrong] }.max() ?? 1), room = (width - Self.gutter) / Double(columns.count) * 0.74
        var pitch = 11.0
        while pitch > 2 && (most / (room / pitch).rounded(.down)).rounded(.up) * pitch > 66 { pitch -= 0.5 }
        let across = max(1, Int(room / pitch))
        func tall(_ n: Int) -> Double { (Double(n) / Double(across)).rounded(.up) * pitch }
        above = max(24, columns.map { tall($0.right) }.max()!)
        below = max(24, columns.map { tall($0.wrong) }.max()!)
        self.pitch = pitch
        self.across = across
    }
    private static let gutter = 46.0
    private func name(_ stop: Int) -> String { stop == 50 ? "Coin flip" : stop == 100 ? "Certain" : "\(stop)%" }

    var body: some View {
        Canvas { context, size in
            let base = above + 8, column = (width - Self.gutter) / Double(columns.count)
            func note(_ text: String, _ at: CGPoint, _ anchor: UnitPoint) { context.draw(Text(text).font(.caption).foregroundStyle(.secondary), at: at, anchor: anchor) }
            context.stroke(rule(CGPoint(x: Self.gutter, y: base), CGPoint(x: width, y: base)), with: .color(.skyHair))
            note("Right", CGPoint(x: 0, y: base - 14), .leading)
            note("Wrong", CGPoint(x: 0, y: base + 15), .leading)
            for (i, group) in columns.enumerated() {
                let x = Self.gutter + column * (Double(i) + 0.5)
                func dots(_ n: Int, _ side: Double, _ paint: (Path) -> Void) {
                    for k in 0..<n {
                        let row = k / across, inRow = min(across, n - row * across)
                        paint(dot(x + (Double(k % across) - Double(inRow - 1) / 2) * pitch, base + side * ((Double(row) + 0.5) * pitch + 4), pitch * 0.37))
                    }
                }
                dots(group.right, -1) { context.fill($0, with: .color(.skyInk)) }
                dots(group.wrong, 1) { group.stop >= 90 ? context.fill($0, with: .color(.skyWeak)) : context.stroke($0, with: .color(.skyHollow), lineWidth: pitch * 0.11) }
                note(name(group.stop), CGPoint(x: x, y: size.height), .bottom)
            }
        }.frame(width: width, height: above + below + 34).dynamicTypeSize(...DynamicTypeSize.xLarge)
            .accessibilityElement().accessibilityLabel(columns.map { "\($0.stop)% sure: \($0.right) right, \($0.wrong) wrong" }.joined(separator: ". "))
    }
}

/// The estimated curve for new material, with every scored review on it.
struct MemoryCurve: View {
    let history: RetentionHistory
    let width: Double
    private let height = 164.0, left = 42.0, top = 12.0, bottom = 26.0
    private static let ticks = [(259200.0, "6 months"), (43200, "1 month"), (10080, "1 week"), (1440, "1 day"), (60, "1 h"), (15, "15 min"), (1, "1 min")]
    private var reviews: [RetentionHistory.Attempt] { history.topics.flatMap(\.attempts) }
    /// Minutes at the right edge.
    private var longest: Double { max(14112, (reviews.map(\.gap).max() ?? 0) / 60000 * 1.2) }
    private func x(_ minutes: Double) -> Double { left + log(max(1, minutes)) / log(longest) * (width - left - 6) }
    private func y(_ recall: Double) -> Double { top + (1 - recall) * (height - top - bottom) }

    var body: some View {
        Canvas { context, _ in
            func note(_ text: String, _ at: CGPoint, _ anchor: UnitPoint) { context.draw(Text(text).font(.caption).foregroundStyle(.secondary), at: at, anchor: anchor) }
            for share in [0, 0.5, 1] {
                context.stroke(rule(CGPoint(x: left, y: y(share)), CGPoint(x: width, y: y(share))), with: .color(.skyHair))
                note("\(Int(share * 100))%", CGPoint(x: left - 8, y: y(share)), .trailing)
            }
            // From the right. A label without room beside its neighbour is left out.
            var edge = width + 8
            for (minutes, name) in Self.ticks where minutes <= longest {
                let half = context.resolve(Text(name).font(.caption)).measure(in: CGSize(width: width, height: height)).width / 2, middle = max(left + half, min(width - half, x(minutes)))
                guard middle + half + 8 <= edge else { continue }
                note(name, CGPoint(x: middle, y: height), .bottom)
                edge = middle - half
            }
            let own = history.personal / 60000
            context.stroke(Path { path in
                path.addLines((0...120).map { i in
                    let minutes = exp(log(longest) * Double(i) / 120)
                    return CGPoint(x: x(minutes), y: y(pow(history.target, minutes / own)))
                })
            }, with: .color(.skyInk), style: StrokeStyle(lineWidth: 2, lineJoin: .round))
            context.fill(dot(x(own), y(history.target), 4.5), with: .color(.skyInk))
            context.draw(Text("\(Int(history.target * 100))% at \(span(history.personal))").font(.footnote.weight(.semibold)), at: CGPoint(x: x(own) + 10, y: y(history.target) - 7), anchor: .leading)
            // Stack reviews that would cover each other.
            var placed: [CGPoint] = []
            for review in reviews.sorted(by: { $0.gap < $1.gap }) {
                let held = review.grade == "independent"
                var p = CGPoint(x: x(review.gap / 60000), y: y(held ? 1 : 0))
                while placed.contains(where: { hypot($0.x - p.x, $0.y - p.y) < 9 }) { p.y += held ? 9.5 : -9.5 }
                placed.append(p)
                if held { context.fill(dot(p.x, p.y, 4.6), with: .color(.skyConfirmed)) }
                else {
                    context.fill(dot(p.x, p.y, 3.9), with: .color(Color(uiColor: .secondarySystemGroupedBackground)))
                    context.stroke(dot(p.x, p.y, 3.9), with: .color(.skyWeak), lineWidth: 1.5)
                }
            }
        }.frame(width: width, height: height).dynamicTypeSize(...DynamicTypeSize.xLarge)
            .accessibilityElement().accessibilityLabel("Estimated recall falls to \(Int(history.target * 100))% after \(span(history.personal)). \(reviews.filter { $0.grade == "independent" }.count) of \(reviews.count) reviews solved without help.")
    }
}

/// One dot per card. Very large decks share a dot, and the note says so.
struct CardField: View {
    let cards: StudyHistory.Cards
    let width: Double
    static func perDot(_ cards: StudyHistory.Cards) -> Int { max(1, (cards.active + 899) / 900) }

    var body: some View {
        let per = Self.perDot(cards), count = (cards.active + per - 1) / per, pitch = 6.6, across = max(1, Int(width / pitch))
        Canvas { context, _ in
            for i in 0..<count {
                let rated = i * per < cards.rated
                context.fill(dot((Double(i % across) + 0.5) * pitch, (Double(i / across) + 0.5) * pitch, rated ? 2.5 : 1.5),
                             with: .color(i * per < cards.again ? .skyWeak : rated ? .skyInk : .skyQuiet))
            }
        }.frame(width: width, height: Double((count + across - 1) / across) * pitch)
            .accessibilityElement().accessibilityLabel("\(cards.rated) of \(cards.active) cards rated, \(cards.again) last rated Again")
    }
}

// MARK: Formulas in running text

private let relations = ["times": "×", "pm": "±", "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠", "neq": "≠", "approx": "≈", "equiv": "≡", "in": "∈", "notin": "∉",
    "subset": "⊂", "subseteq": "⊆", "cup": "∪", "cap": "∩", "to": "→", "rightarrow": "→", "Rightarrow": "⇒", "Leftrightarrow": "⇔", "land": "∧", "lor": "∨", "mid": "|"]
private let symbols = ["cdot": "·", "infty": "∞", "emptyset": "∅", "sum": "∑", "prod": "∏", "forall": "∀", "exists": "∃", "neg": "¬", "dots": "…", "ldots": "…", "cdots": "…",
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "varepsilon": "ε", "lambda": "λ", "mu": "μ", "pi": "π", "sigma": "σ", "varphi": "φ", "omega": "ω", "Delta": "Δ", "Sigma": "Σ", "Omega": "Ω",
    ",": " ", ";": " ", ":": " ", " ": " ", "quad": " ", "!": "", "%": "%",
    // The argument reads well without these.
    "left": "", "right": "", "text": "", "mathrm": "", "boxed": ""]
private let command = try! NSRegularExpression(pattern: #"\\([A-Za-z]+|.)"#)
private let script = try! NSRegularExpression(pattern: #"[_^](\{[^{}]*\}|[^{}\s])"#)
/// Outside formulas a_n, d_ij, a_{n+1}, 2^n and D^(0) count. File_names don't.
private let plainScript = try! NSRegularExpression(pattern: #"(?<=[\p{L}\p{N})\]])([_^]\{[^{}]*\}|\^(\([^()]*\)|[\p{L}\p{N}](?![\p{L}\p{N}_])))|(?<=(?<![\p{L}_])\p{L})_[\p{L}\p{N}]{1,2}(?![\p{L}\p{N}_])"#)

/// Splits a text into matches and what lies between them.
private func pieces(_ text: String, _ pattern: NSRegularExpression) -> [(text: String, match: Bool)] {
    let whole = text as NSString
    var end = 0, parts: [(text: String, match: Bool)] = []
    for found in pattern.matches(in: text, range: NSRange(location: 0, length: whole.length)) {
        parts.append((whole.substring(with: NSRange(location: end, length: found.range.location - end)), false))
        parts.append((whole.substring(with: found.range), true))
        end = found.range.upperBound
    }
    return parts + [(whole.substring(from: end), false)]
}

/// Ideas and answers carry small formulas. This sets the common ones as text,
/// so a list needs no web view. Nil means the source needs KaTeX.
func typeset(_ source: String) -> AttributedString? {
    let parts = source.replacingOccurrences(of: "$$", with: "$").replacingOccurrences(of: "**", with: "").components(separatedBy: "$")
    guard parts.count % 2 == 1 else { return nil }
    var result = AttributedString()
    for (index, part) in parts.enumerated() {
        let math = index % 2 == 1
        var text = part
        if math {
            text = ""
            for piece in pieces(part.replacingOccurrences(of: "-", with: "−"), command) {
                guard piece.match else { text += piece.text; continue }
                let name = String(piece.text.dropFirst())
                if let relation = relations[name] { text += " " + relation + " " } else if let symbol = symbols[name] { text += symbol } else { return nil }
            }
            for (loose, tight) in [("  ", " "), (" ·", "·"), ("· ", "·")] { text = text.replacingOccurrences(of: loose, with: tight) }
        }
        for piece in pieces(text, math ? script : plainScript) {
            var run = AttributedString(piece.match ? piece.text.dropFirst().filter { !"{}".contains($0) } : math ? piece.text.filter { !"{}".contains($0) } : piece.text)
            if piece.match {
                run.font = .caption
                run.baselineOffset = piece.text.hasPrefix("^") ? 5 : -3
            }
            result += run
        }
    }
    return result
}
