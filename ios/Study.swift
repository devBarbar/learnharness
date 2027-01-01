import SwiftUI

enum StudyArea: String, CaseIterable, Identifiable {
    case today = "Today", library = "Library", progress = "Progress", cards = "Cards"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .today: "sun.max.fill"
        case .library: "books.vertical"
        case .progress: "point.3.connected.trianglepath.dotted"
        case .cards: "rectangle.on.rectangle"
        }
    }
}

struct LessonRow: View {
    let item: Lesson
    var folder: SessionFolder? = nil
    var compact = false
    @Environment(\.dynamicTypeSize) private var type

    private var detail: String {
        let kind = item.kind == "practice" ? "Practice" : "Lesson"
        let status = item.busy ? "Working…" : item.pending ? "Your turn" : kind
        return [folder?.path, status].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: compact ? 11 : 14) {
            if !type.isAccessibilitySize {
                StudyStamp(cover: .subject(item.title, id: item.id), size: compact ? 44 : 56)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(item.title).font(compact ? .subheadline.weight(.semibold) : .headline)
                    .foregroundStyle(StudyStyle.ink).lineLimit(type.isAccessibilitySize ? nil : 2)
                HStack(spacing: 5) {
                    if item.busy { ProgressView().controlSize(.small).accessibilityHidden(true) }
                    Text(detail).lineLimit(type.isAccessibilitySize ? nil : 2).truncationMode(.middle)
                    if folder == nil, !compact, !item.busy,
                       let date = try? Date(item.updatedAt, strategy: .iso8601.time(includingFractionalSeconds: true)) {
                        Text("· \(Text(date, style: .relative))")
                    }
                }.font(compact ? .caption : .subheadline).foregroundStyle(StudyStyle.secondary)
            }
            Spacer(minLength: 0)
        }
        .multilineTextAlignment(.leading).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// One thing to do now. The server decides it, so every device shows the same.
struct NextStep: Decodable, Equatable {
    let kind: String
    let id: String?
    let label, title: String
    let lesson: String?
    let reason: String
    /// What happens to a question that is still open, and which one it is.
    let note, question: String?
    let action: String
}

extension NextStep {
    var cover: StudyCover {
        switch kind {
        case "cards": .cards
        case "review": .stars
        case "practice": .mixed
        default: .subject(lesson ?? title, id: id ?? title)
        }
    }
}

/// Preserve the order, disclosures and actions from the server. On iPad the
/// alternatives are the first items in the practice list instead.
struct NextCard: View {
    let steps: [NextStep]
    let starting: NextStep?
    let run: (NextStep) -> Void
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.dynamicTypeSize) private var type
    @ScaledMetric(relativeTo: .title) private var titleSize = 26.0

    var body: some View {
        VStack(spacing: 0) {
            if let first = steps.first {
                card(first).padding(.bottom, 10)
            }
            ForEach(Array(steps.dropFirst().enumerated()), id: \.offset) { _, step in
                row(step).padding(.horizontal, 6)
                Divider().padding(.horizontal, 6)
            }
        }.disabled(starting != nil)
    }

    private func card(_ step: NextStep) -> some View {
        let long = step.title.count > 46 || step.reason.count + (step.note?.count ?? 0) > 105
        return StudyBanner(cards: step.kind == "cards", longCopy: long) {
            VStack(alignment: .leading, spacing: width == .regular ? 13 : 9) {
                HStack(spacing: 7) {
                    Image(systemName: "sparkle").foregroundStyle(Color(red: 1, green: 0.81, blue: 0.48)).accessibilityHidden(true)
                    Text(step.label).font(.system(.subheadline, design: .serif, weight: .semibold))
                        .foregroundStyle(Color(red: 0.78, green: 0.94, blue: 0.86))
                }
                Text(step.title).font(.system(size: titleSize * (width == .regular ? 1.32 : 1), weight: .bold, design: .serif))
                    .accessibilityAddTraits(.isHeader)
                if let lesson = step.lesson { Text(lesson).font(.subheadline.weight(.semibold)) }
                if !step.reason.isEmpty { Text(step.reason).font(width == .regular ? .body : .subheadline) }
                if let note = step.note { Text(note).font(.subheadline) }
                Button { run(step) } label: {
                    BannerAction(text: step.action, loading: starting == step)
                }.buttonStyle(.plain).padding(.top, 5)
            }
        }
    }

    private func row(_ step: NextStep) -> some View {
        Button { run(step) } label: {
            HStack(spacing: 12) {
                if step.kind == "cards" {
                    Image(systemName: "rectangle.on.rectangle").font(.title2).foregroundStyle(StudyStyle.accent)
                        .frame(width: 32).accessibilityHidden(true)
                    if type.isAccessibilitySize {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(step.label).font(.headline)
                            Text(step.title).font(.subheadline).foregroundStyle(StudyStyle.accent)
                        }
                        Spacer(minLength: 0)
                    } else {
                        Text(step.label).font(.headline)
                        Spacer(minLength: 4)
                        StudyBadge(text: step.title)
                    }
                } else {
                    StudyStamp(cover: step.cover, size: 42)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(step.label).font(.caption).foregroundStyle(StudyStyle.secondary)
                        Text(step.title).font(.headline).lineLimit(type.isAccessibilitySize ? nil : 2)
                        if let lesson = step.lesson { Text(lesson).font(.subheadline).foregroundStyle(StudyStyle.secondary) }
                        if let note = step.note { Text(note).font(.footnote).foregroundStyle(StudyStyle.secondary) }
                    }
                    Spacer(minLength: 0)
                }
                if starting == step { ProgressView() } else { StudyChevron() }
            }.foregroundStyle(StudyStyle.ink).multilineTextAlignment(.leading)
                .padding(.vertical, 8).frame(minHeight: 54).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityHint(step.reason)
    }
}

struct SessionProgress: Decodable, Identifiable {
    struct Efficiency: Decodable {
        let topics, answers, gain, timedAnswers, timedTopics: Int
        let timedMs: Double
        let perTen, perHour: Double?
    }
    let efficiency: Efficiency?
    struct Teaching: Decodable {
        struct Row: Decodable {
            let efficiency: Efficiency?
            let method: String
            let solved, scored, total: Int
        }
        struct Trial: Decodable, Identifiable {
            struct Result: Decodable {
                let independent: Bool
                let score, hours: Int
            }
            let id, title, method: String
            let baseline: Int
            let result: Result?
        }
        let mode: String
        let revision: Int
        let rows: [Row]
        let trials: [Trial]
    }
    let teaching: Teaching?
    let paused: Bool?
    let targetDate: String?
    let targetReached: Bool?
    let finalWindow: Double?
    struct Next: Decodable {
        let label, title: String
        let reason: String?
        let ready: Bool
        let followUp: Bool?
        let due: Double
    }
    struct Topic: Decodable, Identifiable {
        let id, title: String
        let checks: Int
        let latest: String?
        let attempts: [Attempt]
    }
    struct Attempt: Decodable, Identifiable {
        let id, kind, result: String
        let question: String?
        let at: Double
        let score, confidence, elapsed, gap, change: Int?
    }
    let id, title: String
    let topics: [Topic]
    let next: Next?
    /// What the lesson waits for: "check", "question", or "failed" for an answer without its feedback.
    let open: String?
    let delayed, independent, rated: Int
    let confidence, score: Int?
}

// The server owns the study calendar. Keep date-only values off UTC
// conversion paths so February 1 doesn't move across time zones.
struct SessionTargetPicker: View {
    @Binding var value: String?
    static var formatter: DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }
    private var tomorrow: Date {
        Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date()))!
    }
    var body: some View {
        Toggle("Set a target date", isOn: Binding(get: { value != nil }, set: {
            value = $0 ? Self.formatter.string(from: tomorrow) : nil
        }))
        if let value {
            DatePicker("Target date", selection: Binding(get: {
                Self.formatter.date(from: value) ?? tomorrow
            }, set: { self.value = Self.formatter.string(from: $0) }), in: min(Self.formatter.date(from: value) ?? tomorrow, tomorrow)..., displayedComponents: .date)
            Text("Leave the target day free. Take a final check the day before.").font(.caption).foregroundStyle(.secondary)
        } else {
            Text("No deadline. Check timing follows your results.").font(.caption).foregroundStyle(.secondary)
        }
    }
}

struct LearningEfficiency: View {
    let value: SessionProgress.Efficiency
    var compact = false

    private func points(_ n: Double) -> String {
        (n > 0 ? "+" : "") + n.formatted(.number.precision(.fractionLength(0...1))) + (abs(n) == 1 ? " point" : " points")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !compact { Text("Learning efficiency").font(.headline) }
            if let rate = value.perTen {
                Text("\(points(rate)) per 10 answered checks")
                if let hourly = value.perHour {
                    Text("\(points(hourly)) per estimated answering hour")
                } else {
                    Text("Hourly rate needs a fully timed topic and at least one minute.")
                }
                let minutes = value.timedMs < 60_000 ? "<1" : (value.timedMs / 60_000).formatted(.number.precision(.fractionLength(0...1)))
                let time = value.timedMs > 0 ? " (\(minutes) min)" : ""
                Text("\(points(Double(value.gain))) across \(value.topics) \(value.topics == 1 ? "topic" : "topics") · \(value.timedAnswers)/\(value.answers) answers timed · \(value.timedTopics)/\(value.topics) topics fully timed\(time)")
                    .foregroundStyle(.secondary)
                if !compact {
                    DisclosureGroup("How this is measured") {
                        Text("We add up score changes from before practice to the first unaided check after 24+ hours. We count every answered check on those topics up to that result. The hourly rate uses only topics where every answer took up to 10 minutes. Timing runs from question to answer and may include breaks. Rates from a few topics can vary widely.")
                            .foregroundStyle(.secondary)
                    }
                }
            } else {
                Text("Try a starting check before practice, then return for an unaided check after 24+ hours to measure your gain.")
                    .foregroundStyle(.secondary)
            }
        }.font(.footnote).monospacedDigit().frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct SessionSummary: View {
    let progress: SessionProgress
    let start: ((SessionProgress.Next) -> Void)?
    let undate: (() -> Void)?
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 12) {
                StudyStamp(cover: .subject(progress.title, id: progress.id), size: 48)
                Text(progress.title).font(.title3.bold())
            }
            nextCheck
            Text("Results").font(.title2.bold()).accessibilityAddTraits(.isHeader)
            if progress.delayed == 0 {
                Text("No scored checks after a gap of 24 hours yet.").foregroundStyle(StudyStyle.secondary)
            } else {
                let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading))
                    : AnyLayout(HStackLayout(spacing: 14))
                layout {
                    Text("\(progress.independent) of \(progress.delayed)")
                        .font(.system(.title, design: .serif, weight: .bold)).foregroundStyle(StudyStyle.accent)
                        .fixedSize(horizontal: !type.isAccessibilitySize, vertical: true)
                    Text(progress.delayed == 1 ? "delayed check solved independently" : "delayed checks solved independently")
                        .fixedSize(horizontal: false, vertical: true)
                }.accessibilityElement(children: .combine)
            }
            if let confidence = progress.confidence, let score = progress.score {
                VStack(spacing: 10) {
                    result("Mean confidence", "\(confidence)%")
                    Divider()
                    result("Mean credit", "\(score)%")
                    Divider()
                    result("Rated checks", String(progress.rated))
                }
            }
            DisclosureGroup {
                Text(progressGuide).font(.subheadline).foregroundStyle(StudyStyle.secondary).padding(.top, 6)
            } label: {
                Label("How scoring works", systemImage: "info.circle").foregroundStyle(StudyStyle.accent)
                    .frame(minHeight: 44)
            }
        }.foregroundStyle(StudyStyle.ink).padding(.vertical, 4)
    }

    private func result(_ label: String, _ value: String) -> some View {
        LabeledContent {
            Text(value).monospacedDigit().fontWeight(.semibold).foregroundStyle(StudyStyle.ink)
        } label: { Text(label) }
    }

    private var nextCheck: some View {
        VStack(alignment: .leading, spacing: 7) {
            Label("Next check", systemImage: "calendar").font(.subheadline.bold()).foregroundStyle(StudyStyle.accent)
            if progress.targetReached == true {
                Text("Your target date has passed.")
                if let undate { Button("Keep reviewing without a date", action: undate).buttonStyle(StudyButtonStyle()) }
            } else if let next = progress.next {
                Text(next.title).font(.headline)
                if next.ready {
                    Text(next.label).font(.subheadline)
                } else {
                    let date = Date(timeIntervalSince1970: next.due / 1000)
                    Text("\(next.label) · \(date.formatted(date: .abbreviated, time: .shortened))")
                        .font(.subheadline).monospacedDigit()
                }
                if let reason = next.reason, !reason.isEmpty { Text(reason).font(.subheadline).foregroundStyle(StudyStyle.secondary) }
                if next.ready {
                    if progress.paused == true {
                        Text("Paused in Continue learning. Resume in Schedule to take checks.").font(.subheadline)
                    } else if let start {
                        Button(progress.open == "check" ? "Answer the check" : "Take the check") { start(next) }
                            .buttonStyle(StudyButtonStyle()).padding(.top, 6)
                        if progress.open == "question" {
                            Text("Your tutor will return to the open question after this check.")
                                .font(.footnote).fixedSize(horizontal: false, vertical: true)
                        }
                    } else { Text("Ready in the session once your tutor is done.").font(.footnote) }
                }
            } else {
                Text(progress.topics.isEmpty ? "Share your goal and agree on a plan to begin." : "Keep practising in this session.")
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true).padding(16)
            .background(StudyStyle.wash, in: RoundedRectangle(cornerRadius: 18))
    }
}

private struct ProgressDetails: View {
    let progress: SessionProgress

    var body: some View {
        if let value = progress.efficiency { LearningEfficiency(value: value) }
        ForEach(progress.topics) { topic in
            DisclosureGroup {
                ForEach(topic.attempts) { a in
                    VStack(alignment: .leading, spacing: 5) {
                        Text("\(a.kind) · \(a.result)").font(.subheadline.bold())
                        if let score = a.score { Text("\(score)% credit") }
                        if let change = a.change { Text("\(change > 0 ? "+" : "")\(change) \(abs(change) == 1 ? "point" : "points") from starting score") }
                        if let confidence = a.confidence { Text("\(confidence)% confident") }
                        if let question = a.question { Text(question).font(.callout) }
                        Text(Date(timeIntervalSince1970: a.at / 1000), format: .dateTime.day().month().year().hour().minute())
                        if let gap = a.gap { Text(gap >= 1440 ? "\(gap / 1440) d since prior check" : gap >= 60 ? "\(gap / 60) h since prior check" : "\(gap) min since prior check") }
                        if let day = a.elapsed { Text("Day \(day) after application") }
                    }.font(.caption).padding(.vertical, 4)
                }
            } label: {
                VStack(alignment: .leading) {
                    Text(topic.title)
                    Text("\(topic.checks) lesson \(topic.checks == 1 ? "check" : "checks") · \(topic.attempts.count) additional \(topic.attempts.count == 1 ? "attempt" : "attempts")").font(.caption)
                    if let latest = topic.latest { Text("Latest lesson grade: \(latest)").font(.caption) }
                }
            }
        }
    }
}

let progressGuide = "After coaching, try a fresh problem. Your results set the next gap. With a target date, the final check falls on the day before. Scores are tutor estimates. Change requires a starting check before practice and fresh attempts without recorded help. Other study may affect results."

private enum TeachingMode: String, CaseIterable {
    case usual, compare, example, guided

    var title: String {
        switch self {
        case .usual: "Usual tutoring"
        case .compare: "Compare both"
        case .example: "Worked examples"
        case .guided: "Guided questions"
        }
    }

    static func title(for key: String) -> String { Self(rawValue: key)?.title ?? key }
}

private struct TeachingStyles: View {
    let mode: String
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(spacing: 12) {
                    Text("Current setting · \(TeachingMode.title(for: mode))").font(.subheadline).foregroundStyle(.secondary)
                    HStack(spacing: 16) {
                        pencils(3, "€6")
                        Image(systemName: "arrow.right").foregroundStyle(.secondary)
                        pencils(5, "?")
                    }.accessibilityHidden(true).dynamicTypeSize(...DynamicTypeSize.large)
                    Text("Three pencils cost €6. What do five cost?")
                        .font(.system(.title2, design: .serif, weight: .bold)).multilineTextAlignment(.center)
                }.frame(maxWidth: .infinity)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: textSize.isAccessibilitySize ? 600 : 300),
                                              spacing: 14, alignment: .top)], spacing: 14) {
                    style(.example, "book", .teal, "The tutor shows the steps.",
                          "“€6 ÷ 3 gives €2 per pencil. Five pencils cost 5 × €2 = €10.”",
                          "Choose this when you’re unsure how to start. You’ll try a different problem next.")
                    style(.guided, "bubble.left.and.bubble.right", .indigo, "You work out the key step.",
                          "“If three pencils cost €6, how could you find the price of just one?”",
                          "Choose this when you want a nudge. The tutor waits for your answer before explaining.")
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("When does the setting apply?").font(.headline).accessibilityAddTraits(.isHeader)
                    Text("It affects only the first coaching step after the tutor grades your first written answer on a new topic. Skipped or assisted attempts don’t qualify.")
                }
                Divider()
                note("sparkles", TeachingMode.usual.title, "Let the tutor decide how to begin each topic. This is the default.")
                note("shuffle", TeachingMode.compare.title, "The tutor alternates styles across eligible topics in this session. Only this setting adds topics to your comparison.")
                note("clock", "Reading your results", "Session progress counts the first eligible unaided check per topic after a gap of at least 24 hours. Untested topics stay out of the score. Different starting points and topic difficulty can affect the comparison.")
            }.frame(maxWidth: 760).padding(20).frame(maxWidth: .infinity)
        }
        .background(Color(.systemGroupedBackground))
        .navigationTitle("Teaching styles").navigationBarTitleDisplayMode(.inline)
    }

    private func pencils(_ count: Int, _ price: String) -> some View {
        HStack(spacing: 6) {
            HStack(spacing: -8) {
                ForEach(0..<count, id: \.self) { _ in
                    Image(systemName: "pencil").rotationEffect(.degrees(-45)).foregroundStyle(.orange)
                }
            }
            Text(price).bold()
        }.font(.title3)
    }

    private func style(_ key: TeachingMode, _ symbol: String, _ color: Color, _ lead: String, _ quote: String, _ use: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Label(key.title, systemImage: symbol).font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Text(lead).foregroundStyle(.secondary)
            }
            Text(quote).padding(.leading, 14)
                .overlay(alignment: .leading) { Capsule().fill(color).frame(width: 3) }
            Text(use).font(.subheadline)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(18)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
    }

    private func note(_ symbol: String, _ title: String, _ detail: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                Text(detail)
            }
        } icon: { Image(systemName: symbol).foregroundStyle(.secondary) }
    }
}

private struct TeachingExperiment: View {
    let report: SessionProgress.Teaching
    let disabled: Bool
    let choose: (String) -> Void

    var body: some View {
        Section("Teaching experiment") {
            Picker("Method", selection: Binding(get: { report.mode }, set: choose)) {
                ForEach(TeachingMode.allCases, id: \.rawValue) { mode in Text(mode.title).tag(mode.rawValue) }
            }.pickerStyle(.menu).disabled(disabled)
            NavigationLink {
                TeachingStyles(mode: report.mode)
            } label: {
                Label("Compare teaching styles", systemImage: "book")
            }
            if report.mode == "compare" || !report.trials.isEmpty {
                Text("Solved independently after 24+ hours").font(.subheadline.bold())
                ForEach(report.rows, id: \.method) { row in
                    let result = row.scored > 0 ? "\(row.solved) of \(row.scored)" : "No results yet"
                    VStack(alignment: .leading, spacing: 6) {
                        LabeledContent(TeachingMode.title(for: row.method), value: "\(result) · \(row.total - row.scored) untested")
                            .font(.subheadline)
                        if row.scored > 0, let value = row.efficiency { LearningEfficiency(value: value, compact: true) }
                    }
                }
                Text("Only the first eligible delayed check per topic counts. Assignments show what the tutor was asked to try. Topic difficulty, starting scores and delays may differ.")
                    .font(.footnote).foregroundStyle(.secondary)
                if !report.trials.isEmpty {
                    DisclosureGroup("Compare topics") {
                        ForEach(report.trials) { trial in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(trial.title).font(.subheadline.bold())
                                Text("\(TeachingMode.title(for: trial.method)) · Started at \(trial.baseline)%")
                                if let result = trial.result {
                                    Text("\(result.score)% after \(result.hours) h · \(result.independent ? "Solved" : "Needs work")")
                                } else { Text("No delayed result") }
                            }.font(.footnote)
                        }
                    }
                }
            }
        }
    }
}

struct LessonProgressSheet: View {
    let client: Client
    let id: String
    let start: ((SessionProgress.Next) -> Void)?
    @State private var progress: SessionProgress?
    @State private var target: String?
    @State private var saving = false
    @State private var saveError: String?
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                if let progress {
                    SessionSummary(progress: progress, start: target == progress.targetDate && !saving ? start : nil,
                                   undate: saving ? nil : { target = nil; Task { await save(progress) } })
                        .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                    Section {
                        SessionTargetPicker(value: $target)
                        if target != progress.targetDate {
                            Button(target == nil ? "Remove deadline" : "Update schedule") { Task { await save(progress) } }
                        } else if let final = progress.finalWindow {
                            Text("Final checks open \(Date(timeIntervalSince1970: final / 1000).formatted(date: .abbreviated, time: .shortened))")
                                .font(.footnote).foregroundStyle(StudyStyle.secondary)
                        }
                        Toggle("Include in Continue learning", isOn: Binding(
                            get: { !(progress.paused ?? false) },
                            set: { include in Task { await savePaused(!include) } }
                        ))
                    } header: {
                        Text("Schedule").font(.title2.bold()).foregroundStyle(StudyStyle.ink).textCase(nil)
                    }.disabled(saving).listRowBackground(StudyStyle.surface)
                    if let report = progress.teaching {
                        TeachingExperiment(report: report, disabled: saving || target != progress.targetDate) { mode in
                            Task { await save(progress, mode: mode) }
                        }
                    }
                    if saving { ProgressView("Saving…") }
                    if let saveError { Text(saveError).foregroundStyle(.red) }
                    ProgressDetails(progress: progress)
                }
                else if failed { Button("Couldn’t load progress. Retry") { Task { await load() } } }
                else { ProgressView() }
            }
            .listSectionSpacing(14).scrollContentBackground(.hidden).background(StudyStyle.paper)
            .contentMargins(.top, 12, for: .scrollContent)
            .navigationTitle("Session progress").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text("Session progress").font(.system(.title2, design: .serif, weight: .bold))
                        .foregroundStyle(StudyStyle.ink).accessibilityAddTraits(.isHeader)
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }.tint(StudyStyle.accent).task { await load() }.presentationDragIndicator(.visible)
    }
    private func save(_ current: SessionProgress, mode: String? = nil) async {
        guard !saving else { return }
        saving = true
        saveError = nil
        defer { saving = false }
        do {
            let body: [String: Any]
            if let mode, let report = current.teaching {
                body = ["action": "set-teaching", "id": id, "mode": mode, "revision": report.revision]
            } else {
                body = ["action": "set-target-date", "id": id, "targetDate": (target as Any?) ?? NSNull(),
                        "previous": (current.targetDate as Any?) ?? NSNull()]
            }
            let updated = try await client.send(SessionProgress.self, body)
            guard updated.id == id, mode == nil || updated.teaching?.mode == mode else {
                saveError = "Reopen Progress and try again."
                return
            }
            progress = updated
            target = updated.targetDate
        } catch { saveError = error.localizedDescription }
    }
    private func savePaused(_ paused: Bool) async {
        guard !saving else { return }
        saving = true
        saveError = nil
        defer { saving = false }
        do {
            let updated = try await client.send(SessionProgress.self, ["action": "set-paused", "id": id, "paused": paused])
            guard updated.id == id, (updated.paused ?? false) == paused else {
                saveError = "Reopen Progress and try again."
                return
            }
            progress = updated
        } catch { saveError = error.localizedDescription }
    }
    private func load() async {
        failed = false
        do {
            let report = try await client.send(SessionProgress.self, query: ["view": "session-progress", "id": id])
            progress = report
            target = report.targetDate
        } catch { failed = true }
    }
}

struct StudyHistory: Decodable {
    /// Missing on an older desktop.
    let next: [NextStep]?
    let efficiency: SessionProgress.Efficiency?
    struct Cards: Decodable { let active, rated, again, reviews: Int }
    let cards: Cards?
    let sessions: [SessionProgress]?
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
    /// Where a session is filed. The outermost folder is its subject.
    struct Filed: Decodable {
        let subject: String
        /// Folder names from the subject inwards.
        let path: [String]
    }
    let folders: [String: Filed]?
    // The Progress planisphere. src/core/sky.ts lays it out and explains
    // each field. Positions on the dial count slots from `start`.
    struct Sky: Decodable, Equatable {
        struct Topic: Decodable, Equatable, Identifiable {
            struct Step: Decodable, Equatable {
                let at: Double
                let level: String
            }
            let id, title, level, next: String
            let mock, struggling: Bool
            let practice: Int
            let score, change: Int?
            let latest, reason: String?
            let due: Double?
            let x, y: Double
            let steps: [Step]
        }
        struct Lesson: Decodable, Equatable, Identifiable {
            let id, kind, title: String
            let x, y, r, at: Double
            let target, next, weakest: String?
            let topics: [Topic]
            let edges, work: [[Int]]
        }
        struct Subject: Decodable, Equatable, Identifiable {
            let id, name: String
            let x, y, r: Double
            let lessons: [Int]
        }
        struct Idea: Decodable, Equatable, Identifiable {
            let id: String
            let lesson, size: Int
            let topic: Int?
            let x, y, at: Double
        }
        struct Mark: Decodable, Equatable {
            let slot: Int
            let date: String
            let lessons: [String]
        }
        let start: String
        let radius: Double
        let unit, today, size: Int
        let slots, links: [[Int]]
        let marks: [Mark]
        let lessons: [Lesson]
        // Older desktop apps send neither subjects nor their borders.
        let subjects: [Subject]?
        let borders: [[Double]]?
        let ideas: [Idea]
    }
    let sky: Sky?
    /// Whether the learner is learning. src/core/learning-proof.ts explains each field. Missing on an older server.
    struct Proof: Decodable {
        struct Fact: Decodable { let label, value: String; let note: String? }
        struct Topic: Decodable, Identifiable {
            struct First: Decodable { let at: Double; let score: Int }
            struct Later: Decodable { let at: Double; let score, days: Int; let alone: Bool }
            let id, title, session: String
            let first: First
            let later: Later?
        }
        struct Result: Decodable, Identifiable {
            let id, date, name: String
            let percent: Double?
            let passed: Bool?
            var outcome: String {
                [percent.map { $0.formatted(.number.precision(.fractionLength(0...1))) + "%" }, passed.map { $0 ? "Passed" : "Not passed" }].compactMap { $0 }.joined(separator: ", ")
            }
        }
        let title, note, method: String
        let facts: [Fact]
        let topics: [Topic]
        let results: [Result]
    }
    let proof: Proof?
}

extension StudyHistory {
    func folder(_ id: String) -> String? { folders?[id].map { $0.path.joined(separator: " › ") } }
    /// A session's name wherever it appears away from its folder.
    func label(_ id: String, _ title: String) -> String { title + (folder(id).map { " · " + $0 } ?? "") }
    /// What Progress shows of one subject, in the order the report gives.
    func members(_ subject: String) -> [String] {
        var seen: Set<String> = []
        return ((sessions ?? []).map(\.id) + (sky?.lessons ?? []).map(\.id)).filter { folders?[$0]?.subject == subject && seen.insert($0).inserted }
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
