import SwiftUI

enum StudyArea: String, CaseIterable, Identifiable {
    case today = "Today", library = "Library", progress = "Progress", cards = "Cards"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .today: "sun.max.fill"
        case .library: "books.vertical.fill"
        case .progress: "point.3.connected.trianglepath.dotted"
        case .cards: "rectangle.stack.fill"
        }
    }
}

struct LessonRow: View {
    let item: Lesson
    var folder: SessionFolder? = nil
    var body: some View {
        let practice = item.kind == "practice"
        HStack(spacing: 12) {
            Image(systemName: practice ? "pencil" : "book.closed.fill")
                .foregroundStyle(practice ? Color.indigo : Color.teal)
                .frame(width: 38, height: 38).background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 5) {
                Text(item.title).font(.body.weight(.medium)).lineLimit(2)
                if let folder { FolderLabel(folder: folder) }
                HStack {
                    if item.busy { ProgressView().controlSize(.small) }
                    else if item.pending { Text("Your turn").foregroundStyle(.teal).bold() }
                    else { Text(practice ? "Practice" : "Lesson") }
                    if let date = try? Date(item.updatedAt, strategy: .iso8601.time(includingFractionalSeconds: true)) {
                        Text(date, style: .relative)
                    }
                }.font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }.padding(.vertical, 5).contentShape(Rectangle())
    }
}

struct ReviewBanner: View {
    let queue: ReasoningQueue
    let loading: Bool
    let open: () -> Void
    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 14) {
                Label("Spaced reasoning", systemImage: "point.3.connected.trianglepath.dotted")
                    .font(.subheadline.bold()).foregroundStyle(Color(red: 0.6, green: 0.95, blue: 0.86))
                if queue.token != nil {
                    Text(queue.resume ? "Continue your review" : "\(queue.due) due · \(queue.fresh) new")
                        .font(.title.bold())
                    if loading { ProgressView().tint(.white) }
                    else {
                        Label(queue.resume ? "Resume" : "Start review", systemImage: "arrow.right")
                            .font(.headline).padding(.horizontal, 16).padding(.vertical, 11)
                            .foregroundStyle(Color(red: 0.02, green: 0.22, blue: 0.22)).background(.white, in: Capsule())
                    }
                } else {
                    Text(queue.nextDate.map { "Next review \($0)" } ?? "Learn a reasoning chain to start reviewing.")
                        .font(.title3.bold())
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(24)
                .foregroundStyle(.white)
                .background(alignment: .trailing) {
                    Image(systemName: "circle.hexagongrid").font(.system(size: 144)).foregroundStyle(.white.opacity(0.09))
                        .rotationEffect(.degrees(-18)).offset(x: 22).accessibilityHidden(true)
                }
                .background(LinearGradient(colors: [Color(red: 0.04, green: 0.18, blue: 0.23),
                                                   Color(red: 0.04, green: 0.38, blue: 0.37)],
                                           startPoint: .topLeading, endPoint: .bottomTrailing))
                .clipShape(RoundedRectangle(cornerRadius: 24))
        }.buttonStyle(.plain)
    }
}

struct StudyTile: View {
    let name, icon: String
    let color: Color
    let run: () -> Void
    var body: some View {
        Button(action: run) {
            VStack(alignment: .leading, spacing: 14) {
                Image(systemName: icon).foregroundStyle(color).font(.title2)
                Text(name).font(.subheadline.bold())
            }.padding(16).frame(maxWidth: .infinity, minHeight: 100, alignment: .leading)
                .background(.background, in: RoundedRectangle(cornerRadius: 18))
        }.buttonStyle(.plain)
    }
}

struct StudyHistory: Decodable {
    let retention: RetentionHistory?
    struct Concept: Decodable, Identifiable {
        let id, name, statement, next: String
        let dimensions, related, sources: [String]
        let priority: Int
    }
    struct Attempt: Decodable {
        let chatId, label, detail: String
        let at: Double
        let concepts: [String]
        let confidence: Int?
        let correct: Bool?
    }
    let concepts: [Concept]
    let timeline: [Attempt]
    let mix: [String]
    let confident, misses: Int
    let titles: [String: String]?
}

struct StudyBrowser: View {
    let report: StudyHistory?
    let issue: String?
    @Binding var tab: Int
    let open: (String) -> Void
    let practice: ([String]) -> Void
    let reload: () async -> Void
    @State private var search = ""
    @State private var selected: String?
    @State private var misses = false

    var body: some View {
        List {
            if let issue {
                Text(issue).foregroundStyle(.red)
                Button("Retry") { Task { await reload() } }
            }
            if let report {
                if let concept = report.concepts.first(where: { $0.id == selected }) {
                    Button { selected = nil } label: { Label("All concepts", systemImage: "chevron.left") }
                    Section(concept.name) {
                        Prose(concept.statement)
                        ForEach(concept.dimensions, id: \.self) { Text($0).font(.subheadline) }
                        Text(concept.next).foregroundStyle(.secondary)
                        Button("Practice this concept") { practice([concept.id]) }
                    }
                    if !concept.related.isEmpty { Section("Connected ideas") {
                        ForEach(report.concepts.filter { concept.related.contains($0.id) }) { neighbor in
                            Button { selected = neighbor.id } label: { Label(neighbor.name, systemImage: "link") }
                        }
                    }
                    }
                    if !concept.sources.isEmpty { Section("Source lessons") {
                        ForEach(Array(concept.sources.enumerated()), id: \.element) { index, id in
                            Button(report.titles?[id] ?? "Open lesson \(index + 1)") { open(id) }
                        }
                    }
                    }
                    attempts(report.timeline.filter { $0.concepts.contains(concept.id) && matches($0) })
                } else {
                    Picker("Progress", selection: $tab) {
                        Text("Knowledge graph").tag(0)
                        Text("Attempts").tag(1)
                    }.pickerStyle(.segmented)
                    if let history = report.retention { RetentionView(history: history, titles: report.titles ?? [:], open: open) }
                    if tab == 0 {
                        if report.mix.count > 1 { Button("Practice across lessons") { practice(report.mix) } }
                        if report.concepts.isEmpty { Text("Your concepts appear here after the tutor extracts them.") }
                        let filtered = report.concepts.filter { search.isEmpty || ($0.name + " " + $0.statement).localizedCaseInsensitiveContains(search) }
                        if !search.isEmpty && filtered.isEmpty { ContentUnavailableView.search(text: search) }
                        ForEach(filtered) { item in
                            Button { selected = item.id; search = ""; misses = false } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(item.name).font(.headline).foregroundStyle(.primary)
                                    Text("\(item.related.count) connections · \(item.next)").font(.caption).foregroundStyle(.secondary)
                                }.padding(.vertical, 5)
                            }.buttonStyle(.plain)
                        }
                    } else {
                        Text("\(report.misses) missed out of \(report.confident) checks at 90–100% confidence.")
                        attempts(report.timeline.filter { matches($0) })
                    }
                }
            } else if issue == nil { ProgressView("Reading saved attempts…") }
        }.refreshable { await reload() }.searchable(text: $search, prompt: "Search concepts or attempts")
    }

    private func matches(_ item: StudyHistory.Attempt) -> Bool {
        search.isEmpty || (item.label + " " + item.detail).localizedCaseInsensitiveContains(search)
    }

    private func attempts(_ rows: [StudyHistory.Attempt]) -> some View {
        let visible = rows.filter { !misses || (($0.confidence ?? 0) >= 90 && $0.correct == false) }
        return Section("Evidence") {
            Toggle("Confident misses only", isOn: $misses)
            if visible.isEmpty { Text("No matching attempts yet.").foregroundStyle(.secondary) }
            ForEach(Array(visible.enumerated()), id: \.offset) { _, item in
                Button { open(item.chatId) } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.label + (item.confidence.map { " · \($0)%" } ?? "")).font(.subheadline.bold())
                        Text(item.detail).font(.callout).lineLimit(4)
                        Text(Date(timeIntervalSince1970: item.at / 1000), style: .date).font(.caption).foregroundStyle(.secondary)
                    }.padding(.vertical, 5)
                }.buttonStyle(.plain)
            }
        }
    }
}

struct RetentionHistory: Decodable {
    struct Band: Decodable {
        let label: String
        let held, total: Int
    }
    struct Stats: Decodable {
        let count, rated, held: Int
        let confidence: Int?
        let bands: [Band]
    }
    struct Attempt: Decodable {
        let at, gap: Double
        let task, grade: String
        let confidence: Int?
    }
    struct Topic: Decodable, Identifiable {
        let chatId, nodeId, title: String
        let last, due, interval: Double
        let attempts: [Attempt]
        var id: [String] { [chatId, nodeId] }
    }
    let personal, target: Double
    let stats, first, repeated: Stats
    let topics: [Topic]
}

private struct RetentionView: View {
    let history: RetentionHistory
    let titles: [String: String]
    let open: (String) -> Void
    @State private var showExam = false
    @State private var exam = Date()

    private func duration(_ ms: Double) -> String {
        let minutes = ms / 60000
        if minutes < 60 { return "\(Int(minutes.rounded())) min" }
        return minutes < 1440 ? String(format: "%.1f h", minutes / 60) : String(format: "%.1f d", minutes / 1440)
    }

    private func bands(_ title: String, _ stats: RetentionHistory.Stats) -> some View {
        VStack(alignment: .leading) {
            Text(title).font(.subheadline.bold())
            ForEach(stats.bands, id: \.label) { band in
                HStack {
                    Text(band.label).frame(width: 80, alignment: .leading)
                    ProgressView(value: Double(band.held), total: Double(band.total))
                    Text("\(band.held) / \(band.total)")
                }.font(.caption).monospacedDigit()
            }
        }
    }

    private func topicRow(_ topic: RetentionHistory.Topic) -> some View {
        DisclosureGroup {
            Button(titles[topic.chatId] ?? "Resume lesson") { open(topic.chatId) }
            ForEach(Array(topic.attempts.reversed().enumerated()), id: \.offset) { _, a in
                VStack(alignment: .leading) {
                    Text(Date(timeIntervalSince1970: a.at / 1000).formatted() + " · after " + duration(a.gap))
                    Text((a.task == "why" ? "Explanation" : "New problem") + " · " + a.grade)
                    if let confidence = a.confidence { Text("\(confidence)% confident") }
                }.font(.caption)
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(topic.title + " · " + duration(topic.interval))
                Text("Next check \(Date(timeIntervalSince1970: topic.due / 1000).formatted()) · \(topic.attempts.count) scored")
                    .font(.caption).foregroundStyle(.secondary)
                if showExam, let noon = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: exam),
                   noon.timeIntervalSince1970 * 1000 > topic.last {
                    let gap = noon.timeIntervalSince1970 * 1000 - topic.last
                    Text("\(Int((100 * pow(history.target, gap / topic.interval)).rounded()))% estimated on exam day").font(.caption)
                }
            }
        }
    }

    var body: some View {
        DisclosureGroup("Your forgetting curve") {
            Text("Estimated first interval · \(duration(history.personal)) at \(Int(history.target * 100))% independent success")
            Text(history.stats.count == 0 ? "Starting estimate. Results appear as you revisit earlier topics in a lesson." :
                    "Unaided successes out of scored reviews by time since the last check. Small samples and outside study make estimates uncertain.")
                .font(.caption).foregroundStyle(.secondary)
            if history.first.count > 0 { bands("First review or after a setback", history.first) }
            if history.repeated.count > 0 { bands("After an independent success", history.repeated) }
            if let confidence = history.stats.confidence {
                Text("Average confidence \(confidence)% · \(history.stats.held) of \(history.stats.rated) rated reviews solved independently").font(.subheadline)
            }
            if !history.topics.isEmpty {
                Toggle("Estimate recall on exam day", isOn: $showExam)
                if showExam {
                    DatePicker("Exam date", selection: $exam, in: Calendar.current.startOfDay(for: Date())..., displayedComponents: .date)
                    Text("Estimate at noon without more practice. Provisional until several reviews.").font(.caption)
                }
                ForEach(history.topics) { topicRow($0) }
            }
        }
    }
}
