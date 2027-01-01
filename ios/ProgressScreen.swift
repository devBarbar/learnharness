import SwiftUI

/// Pages behind Progress. Home keeps its navigation path as strings.
enum ProgressRoute {
    /// Ideas of one session or subject, or all of them.
    case ideas(of: String?), idea(String), answers(misses: Bool), memory

    init?(_ path: String) {
        let parts = path.split(separator: "/", maxSplits: 2).map(String.init), id = parts.count > 2 ? parts[2] : nil
        guard parts.count > 1, parts[0] == "progress" else { return nil }
        switch (parts[1], id) {
        case ("ideas", _): self = .ideas(of: id)
        case ("idea", let id?): self = .idea(id)
        case ("answers", _): self = .answers(misses: id == "misses")
        case ("memory", _): self = .memory
        default: return nil
        }
    }
    var path: String {
        switch self {
        case .ideas(let home): "progress/ideas" + (home.map { "/" + $0 } ?? "")
        case .idea(let id): "progress/idea/" + id
        case .answers(let misses): "progress/answers" + (misses ? "/misses" : "")
        case .memory: "progress/memory"
        }
    }
}

/// Where rows and buttons on a progress page lead.
struct ProgressLinks {
    /// A session id or a route.
    let open: (String) -> Void
    let show: (SkyPick) -> Void
    let practice: ([String]) -> Void
}

// MARK: The screen

struct ProgressScreen: View {
    let client: Client
    let report: StudyHistory?
    let issue: String?
    @Binding var path: [String]
    /// Home is showing a sheet of its own, which waits until ours is gone.
    let covered: Bool
    let practice: ([String]) -> Void
    let start: () -> Void
    let reload: () async -> Void
    /// The open subject and session, newest last.
    @State private var places: [SkyFocus] = []
    /// Open topics and ideas, newest last. The sky follows the last one.
    @State private var trail: [SkyPick] = []
    /// Keeps a page on its sheet while the sheet slides away.
    @State private var closing: SkyPick?
    /// Runs once the sheet is gone, because it may present the next one.
    @State private var after: (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var type
    @State private var held = false
    /// The page has moved up, so the whole disc shows above the sheet.
    @State private var raised = false
    private static let low = PresentationDetent.fraction(0.39)

    private var focus: SkyFocus? {
        switch trail.last {
        case .topic(let lesson, _)?: return .lesson(lesson)
        case .idea(let id)?:
            guard let sky = report?.sky, let idea = sky.ideas.first(where: { $0.id == id }) else { return places.last }
            return .lesson(sky.lessons[idea.lesson].id)
        case nil: return places.last
        }
    }
    /// The way back to where the sky showed more.
    private var out: (to: String, go: () -> Void) {
        let rest = focus == places.last ? Array(places.dropLast()) : places
        return (report?.sky?.name(rest.last) ?? "All sessions", { go(rest) })
    }
    /// The places on the way to a session. A subject with only one is skipped.
    private func way(_ session: String) -> [SkyFocus] {
        guard let report, let subject = report.folders?[session]?.subject, report.members(subject).count > 1 else { return [.lesson(session)] }
        return [.subject(subject), .lesson(session)]
    }

    var body: some View {
        GeometryReader { space in
            if let report {
                if !type.isAccessibilitySize && space.size.width >= 760 && space.size.width > space.size.height && space.size.height >= 560 { split(report, space.size.width) } else { stack(report, space.size) }
            } else if let issue {
                ContentUnavailableView {
                    Label("Progress unavailable", systemImage: "wifi.exclamationmark")
                } description: { Text(issue) } actions: {
                    Button("Try again") { Task { await reload() } }.buttonStyle(InkButton())
                }
            } else {
                ProgressView("Reading your saved work…").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        // The keyboard of a sheet must not turn the page into its wide layout. That would close the sheet.
        .ignoresSafeArea(.keyboard)
        .background(StudyStyle.paper)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func go(_ next: [SkyFocus]) {
        closing = trail.last
        places = next
        trail = []
        raised = false
    }
    private func close() {
        if case .lesson(let id)? = focus, focus != places.last { go(way(id)) } else { go(places) }
    }
    /// A session without a star yet opens itself.
    private func visit(_ session: String) {
        if report?.sky?.lesson(.lesson(session)) == nil { path.append(session) } else { places.append(.lesson(session)) }
    }
    private func leave(_ next: @escaping () -> Void) {
        if trail.isEmpty { next() } else { after = next; close() }
    }

    /// The sky, then its story. A star opens its page below the sky, on phones in a sheet.
    private func stack(_ report: StudyHistory, _ size: CGSize) -> some View {
        // Outside phones held upright, the disc leaves room for the page below it.
        let phone = size.width < 500, disc = phone ? min(size.width, max(300, size.height - 245)) : min(size.width, max(340, size.height * 0.65)), width = min(size.width, max(620, disc))
        func top(_ page: ScrollViewProxy) { withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.45)) { page.scrollTo(raised ? "disc" : "sky", anchor: .top) } }
        return ScrollViewReader { page in
            ScrollView {
                VStack(spacing: 16) {
                    VStack(spacing: 6) {
                        trouble
                        sky(report, disc) { raised = phone }
                    }.id("sky")
                    Group {
                        if !phone, let pick = trail.last { detail(report, pick) } else { story(report, width - 64) }
                    }.padding(.horizontal, 16)
                }.frame(width: width).frame(maxWidth: .infinity).padding(.bottom, 36)
            }
            .scrollDisabled(held).refreshable { await reload() }
            .onChange(of: focus) { top(page) }
            .onChange(of: raised) { top(page) }
            .onChange(of: trail) { if !phone { top(page) } }
        }
        .onChange(of: path) { if phone && !path.isEmpty { close() } }
        .onChange(of: covered) { if phone && covered { close() } }
        .sheet(isPresented: Binding(get: { phone && !trail.isEmpty && path.isEmpty }, set: { if !$0 { close() } }), onDismiss: { after?(); after = nil }) {
            if let pick = trail.last ?? closing {
                ScrollView {
                    ProgressDetail(report: report, pick: pick, links: links(leave), headed: false).padding(.horizontal, 16).padding(.bottom, 32)
                }
                .id(trail.count)
                .safeAreaInset(edge: .top, spacing: 0) {
                    DetailTitle(report: report, pick: pick, back: trail.count > 1 ? { trail.removeLast() } : nil, close: close)
                        .padding(.horizontal, 20).padding(.top, 22).padding(.bottom, 10).background(StudyStyle.paper)
                }
                .presentationDetents([Self.low, .large])
                .presentationBackgroundInteraction(.enabled(upThrough: Self.low))
                .presentationBackground(StudyStyle.paper)
            }
        }
    }

    private func detail(_ report: StudyHistory, _ pick: SkyPick) -> some View {
        ProgressDetail(report: report, pick: pick, links: links { $0() }, back: { trail.removeLast() })
    }

    /// Wide windows keep the sky in view and turn the pages beside it.
    private func split(_ report: StudyHistory, _ width: Double) -> some View {
        let rail = min(400, width * 0.44)
        return HStack(spacing: 0) {
            VStack(spacing: 14) {
                trouble
                sky(report)
            }.padding(.bottom, 16).frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            ScrollView {
                Group {
                    if let pick = trail.last { detail(report, pick) } else { story(report, rail - 64) }
                }.padding(.horizontal, 16).padding(.bottom, 24)
            }.frame(width: rail).refreshable { await reload() }.id([focus?.id ?? "", String(trail.count)])
        }
    }

    @ViewBuilder private var trouble: some View {
        if let issue {
            Panel {
                HStack { Text(issue).font(.subheadline); Spacer(); Button("Retry") { Task { await reload() } } }
            }.padding(.horizontal, 16)
        }
    }

    @ViewBuilder private func sky(_ report: StudyHistory, _ disc: Double = .infinity, picked: @escaping () -> Void = {}) -> some View {
        if let sky = report.sky {
            SkyView(sky: sky, disc: disc, focus: focus, folder: report.folder,
                    enter: { go(places.isEmpty ? Array(way($0).prefix(1)) : places + [.lesson($0)]) }, out: out,
                    pick: Binding(get: { trail.last }, set: { if let pick = $0 { trail = [pick]; picked() } else { close() } }), held: $held)
            SkyLegend(sky: sky, shown: sky.shown(focus)).padding(.horizontal, 20)
        } else {
            VStack(spacing: 10) {
                Text(report.concepts.isEmpty ? "Your sky is still empty" : "Your sky needs a newer desktop app").font(.system(.title2, design: .serif, weight: .semibold))
                Text(report.concepts.isEmpty ? "Start a session and agree on a plan. Its topics appear here as stars, and every idea you learn lights up around them." : "Update it on the computer that keeps your lessons.")
                    .foregroundStyle(.secondary)
                if report.concepts.isEmpty { Button("New session", action: start).buttonStyle(InkButton()).padding(.top, 8) }
            }.multilineTextAlignment(.center).padding(.horizontal, 36).padding(.vertical, 56)
        }
    }

    @ViewBuilder private func story(_ report: StudyHistory, _ width: Double) -> some View {
        if let sky = report.sky, let index = sky.lesson(focus) {
            LessonStory(report: report, lesson: sky.lessons[index], session: report.sessions?.first { $0.id == sky.lessons[index].id }, links: links { $0() })
        } else if let area = report.sky?.area(focus) {
            SubjectStory(report: report, id: area.id, links: links { $0() }, visit: visit)
        } else {
            Overview(report: report, width: width, client: client, reload: reload, links: links { $0() }, visit: visit) { places = [.subject($0)] }
        }
    }

    private func links(_ go: @escaping (@escaping () -> Void) -> Void) -> ProgressLinks {
        ProgressLinks(open: { id in go { path.append(id) } }, show: { trail.append($0) }, practice: { ids in go { practice(ids) } })
    }
}

/// A list or idea pushed from Progress.
struct ProgressPage: View {
    let route: ProgressRoute
    let report: StudyHistory?
    let open: (String) -> Void
    let practice: ([String]) -> Void
    let reload: () async -> Void

    var body: some View {
        Group {
            if let report {
                switch route {
                case .ideas(let home): IdeasList(report: report, home: home, open: open)
                case .answers(let misses): AnswersList(report: report, open: open, misses: misses)
                case .memory: MemoryPage(report: report, open: open)
                case .idea(let id):
                    ScrollView {
                        ProgressDetail(report: report, pick: .idea(id), links: ProgressLinks(open: open, show: { pick in
                            if case .idea(let id) = pick { open(ProgressRoute.idea(id).path) }
                        }, practice: practice)).padding(16).frame(maxWidth: 680).frame(maxWidth: .infinity)
                    }
                }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .background(StudyStyle.paper)
        .navigationBarTitleDisplayMode(.inline).refreshable { await reload() }
    }
}

// MARK: Parts

private func when(_ ms: Double) -> String { Date(timeIntervalSince1970: ms / 1000).formatted(date: .abbreviated, time: .shortened) }
private func joined(_ parts: [String?]) -> String { parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ") }
private func away(_ days: Int) -> String { days == 0 ? "today" : days == 1 ? "tomorrow" : days > 0 ? "\(days) days" : "" }
private func formula(_ source: String) -> Text { typeset(source).map { Text($0) } ?? Text(source) }

private extension Sky.Topic {
    var grade: String {
        let name = ["confirmed": "Confirmed", "recheck": "Recheck", "weak": "Needs work"][level] ?? "Unscored"
        return score.map { "\($0)% · " + name } ?? (practice > 0 ? "Practice only" : "Unscored")
    }
    /// What the mark rests on, in the words of the session plan.
    var basis: String {
        if struggling { return "Recent difficulty or help recorded. Any score shown is from your last independent check." }
        switch level {
        case "confirmed": return "You solved a fresh problem without help after at least a day."
        case "recheck": return "You solved it without help. Check again after a delay to confirm it."
        case "weak": return "Your last independent answer was incomplete or incorrect."
        default: return "No scored independent check yet. Practice does not count towards readiness."
        }
    }
}
private extension SessionProgress {
    var daysLeft: Int? { targetReached == true ? nil : targetDate.flatMap { Sky.days(until: $0) } }
}
private extension [SessionProgress] {
    /// Soonest target first, then the order the report gives.
    var soonest: Self {
        enumerated().sorted { a, b in
            let x = a.element.daysLeft ?? .max, y = b.element.daysLeft ?? .max
            return x == y ? a.offset < b.offset : x < y
        }.map(\.element)
    }
    /// A follow-up that is ready comes first. Paused sessions stay muted.
    var check: SessionProgress? {
        let active = filter { $0.paused != true }
        return active.first { $0.next?.ready == true && $0.next?.followUp == true } ?? active.soonest.first { $0.next != nil }
    }
}

/// The page's main button, in the ink of the stars.
struct InkButton: ButtonStyle {
    var filled = true
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.semibold)).multilineTextAlignment(.center).padding(.horizontal, 17).frame(minHeight: 44)
            .foregroundStyle(filled ? StudyStyle.onAccent : StudyStyle.accent)
            .background(filled ? StudyStyle.accent : StudyStyle.mint, in: Capsule())
            .opacity(configuration.isPressed ? 0.65 : 1)
    }
}

struct Panel<Content: View>: View {
    var inset = 16.0
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }.padding(.horizontal, 16).padding(.vertical, inset).frame(maxWidth: .infinity, alignment: .leading)
            .background(StudyStyle.surface, in: RoundedRectangle(cornerRadius: 20))
    }
}
struct Heading: View {
    let title: String
    var note: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.title3.bold()).foregroundStyle(StudyStyle.ink).accessibilityAddTraits(.isHeader)
            if let note { Text(note).font(.subheadline).foregroundStyle(StudyStyle.secondary) }
        }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
    }
}
private struct Block<Content: View>: View {
    let title: String
    var note: String?
    var inset = 16.0
    @ViewBuilder let content: Content
    var body: some View {
        VStack(spacing: 11) { Heading(title: title, note: note); Panel(inset: inset) { content } }
    }
}

private struct Row: View {
    let title: Text
    var note: String?
    var value: String?
    var mark: SkyMark?
    let run: () -> Void
    var body: some View {
        Button(action: run) {
            HStack(spacing: 12) {
                mark
                VStack(alignment: .leading, spacing: 2) {
                    title.multilineTextAlignment(.leading)
                    if let note { Text(note).font(.subheadline).foregroundStyle(.secondary) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if let value { Text(value).monospacedDigit().foregroundStyle(.secondary) }
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }.padding(.vertical, 10).frame(minHeight: 48).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
/// Rows of one panel, parted by hairlines.
private struct Rows<Item: Identifiable, Content: View>: View {
    let items: [Item]
    @ViewBuilder let row: (Item) -> Content
    var body: some View {
        ForEach(items) { item in
            if item.id != items.first?.id { Divider() }
            row(item)
        }
    }
}

struct SkyLegend: View {
    let sky: Sky
    /// The lessons in focus, none for the whole sky.
    let shown: [Int]
    private var lesson: Sky.Lesson? { shown.count == 1 ? sky.lessons[shown[0]] : nil }
    /// Notes and loose ideas have no topics to explain.
    private var planned: Bool { (shown.isEmpty ? sky.lessons : shown.map { sky.lessons[$0] }).contains { !$0.topics.isEmpty } }
    @ScaledMetric(relativeTo: .footnote) private var column = 98.0
    @State private var explaining = false

    private func entry(_ level: String?, _ name: String, next: Bool = false) -> some View {
        HStack(spacing: 6) {
            SkyMark(level: level, next: next, size: 17)
            Text(name).fixedSize(horizontal: false, vertical: true)
        }
    }

    var body: some View {
        if planned {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: column), spacing: 8, alignment: .leading)], spacing: 6) {
                entry(nil, "Not started")
                entry("unscored", "Started")
                entry("weak", "Needs work")
                entry("recheck", "Recheck")
                entry("confirmed", "Confirmed")
                if lesson?.next != nil { entry("unscored", "Next check", next: true) }
                if lesson == nil {
                    Button { explaining = true } label: {
                        Label("Ideas", systemImage: "info.circle").fontWeight(.medium)
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("How to read the small lights")
                    .popover(isPresented: $explaining) {
                        Text("Small lights are ideas, coloured by the day you learned them. Drag the white handle to see earlier dates.")
                            .font(.body).foregroundStyle(StudyStyle.ink)
                            .padding(20).frame(idealWidth: 280).presentationCompactAdaptation(.popover)
                    }
                }
            }.font(.footnote.weight(.medium)).foregroundStyle(StudyStyle.secondary)
                .frame(maxWidth: 640, alignment: .leading).frame(maxWidth: .infinity, alignment: .leading)
        }
        if lesson != nil || !planned {
            Text(planned ? "Tap a star or a light to open it." : "Tap a light to open it. Its colour shows when you learned the idea.")
                .font(.footnote).foregroundStyle(StudyStyle.secondary)
        }
    }
}

private struct NextCheck: View {
    let session: SessionProgress
    let next: SessionProgress.Next
    var title: String?
    let open: (String) -> Void
    @Environment(\.dynamicTypeSize) private var type

    private var timing: String {
        if session.paused == true { return "Paused" }
        if next.ready { return "Ready" }
        let date = Date(timeIntervalSince1970: next.due / 1000)
        if Calendar.current.isDateInToday(date) { return "Today, " + date.formatted(date: .omitted, time: .shortened) }
        if Calendar.current.isDateInTomorrow(date) { return "Tomorrow, " + date.formatted(date: .omitted, time: .shortened) }
        return when(next.due)
    }

    var body: some View {
        let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 14)) : AnyLayout(HStackLayout(spacing: 12))
        let paused = session.paused == true
        let ready = next.ready && !paused
        layout {
            VStack(alignment: .leading, spacing: 5) {
                Text("Next check · \(timing)").font(.footnote.bold()).foregroundStyle(StudyStyle.accent)
                    .accessibilityLabel(next.ready ? "\(next.label), \(timing)" : "\(next.label), opens \(when(next.due))")
                Text(next.title).font(.headline).foregroundStyle(StudyStyle.ink)
                if let title { Text(title).font(.subheadline).foregroundStyle(StudyStyle.secondary) }
                else { Text(next.label).font(.subheadline).foregroundStyle(StudyStyle.secondary) }
                if paused { Text("Paused in Continue learning. Open Session progress to resume.").font(.caption).foregroundStyle(StudyStyle.secondary) }
            }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            Button(ready ? "Continue" : "Open") { open(session.id) }.buttonStyle(InkButton()).fixedSize()
                .accessibilityHint("Opens \(session.title)")
        }.padding(16).background(StudyStyle.wash, in: RoundedRectangle(cornerRadius: 18))
    }
}

// MARK: Below the sky

/// A session within its subject, with one bead for each topic.
private struct SessionRow: View {
    let report: StudyHistory
    let id: String
    let run: () -> Void
    var body: some View {
        let session = report.sessions?.first { $0.id == id }, lesson = report.sky?.lessons.first { $0.id == id }, topics = lesson?.study ?? []
        let title = [session?.title ?? lesson?.title ?? "Session", report.folders?[id]?.path.dropFirst().joined(separator: " › ") ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        let note = !topics.isEmpty ? "\(topics.filter { !$0.steps.isEmpty }.count) of \(counted(topics.count, "topic")) started"
            : session.map { lesson == nil && !$0.topics.isEmpty ? counted($0.topics.count, "topic") + " with answers" : "No plan yet" }
            ?? ["practice": "Practice", "notes": "Notes"][lesson?.kind ?? ""]
        Button(action: run) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 10) {
                    Text(title).fontWeight(.semibold).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    if let days = session?.daysLeft { Text(away(days)).font(.subheadline).foregroundStyle(.secondary) }
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
                if let lesson, !topics.isEmpty { Beads(lesson: lesson) }
                if let note { Text(note).font(.subheadline).foregroundStyle(.secondary) }
            }.padding(.vertical, 11).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityElement(children: .combine)
    }
}

/// Sessions by subject. Neighbours outside the folders share a panel.
private struct SessionList: View {
    let report: StudyHistory
    let visit: (String) -> Void
    let enter: (String) -> Void
    @State private var all = false
    private struct Subject: Identifiable { let id: String; let folder: String?; var sessions: [String] }

    private var subjects: [Subject] {
        var subjects: [Subject] = []
        for session in (report.sessions ?? []).soonest {
            let filed = report.folders?[session.id]
            let home = filed.map { filed in subjects.firstIndex { $0.id == filed.subject } } ?? (subjects.last?.folder == nil ? subjects.indices.last : nil)
            if let home { subjects[home].sessions.append(session.id) }
            else { subjects.append(Subject(id: filed?.subject ?? session.id, folder: filed?.path.first, sessions: [session.id])) }
        }
        var left = all ? .max : 6
        for i in subjects.indices {
            subjects[i].sessions = Array(subjects[i].sessions.prefix(left))
            left -= subjects[i].sessions.count
        }
        return subjects.filter { !$0.sessions.isEmpty }
    }

    var body: some View {
        let subjects = subjects, count = report.sessions?.count ?? 0
        VStack(spacing: 0) {
            Heading(title: "Sessions").padding(.bottom, subjects.first?.folder == nil ? 11 : 0)
            if count == 0 { Panel { Text("Start a session with a goal to see your work here.").foregroundStyle(.secondary) } }
            ForEach(subjects) { subject in
                if let folder = subject.folder { heading(folder, subject.id) }
                else if subject.id != subjects.first?.id { Spacer().frame(height: 18) }
                Panel(inset: 6) {
                    ForEach(subject.sessions, id: \.self) { id in
                        if id != subject.sessions.first { Divider() }
                        SessionRow(report: report, id: id) { visit(id) }
                    }
                }
            }
            if !all && count > 6 { Button("Show all \(count)") { withAnimation { all = true } }.frame(maxWidth: .infinity, minHeight: 48) }
        }
    }
    @ViewBuilder private func heading(_ name: String, _ subject: String) -> some View {
        let label = Text(name).font(.subheadline.weight(.medium)).lineLimit(1)
        Group {
            if report.members(subject).count > 1, report.sky?.area(.subject(subject)) != nil {
                Button { enter(subject) } label: {
                    HStack(spacing: 5) { label; Image(systemName: "chevron.right").font(.caption.weight(.semibold)) }
                        .padding(.bottom, 8).frame(minHeight: 44, alignment: .bottom).contentShape(Rectangle())
                }.buttonStyle(.plain)
            } else { label.padding(.bottom, 8).frame(minHeight: 44, alignment: .bottom) }
        }.foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
    }
}

/// The sessions on one subject.
private struct SubjectStory: View {
    let report: StudyHistory
    let id: String
    let links: ProgressLinks
    let visit: (String) -> Void
    var body: some View {
        let members = report.members(id), sessions = (report.sessions ?? []).filter { members.contains($0.id) }.soonest, planned = sessions.map(\.id)
        let ideas = report.sky.map { sky in sky.ideas.filter { members.contains(sky.lessons[$0.lesson].id) }.count } ?? 0
        VStack(spacing: 32) {
            if let session = sessions.check, let next = session.next { NextCheck(session: session, next: next, title: session.title, open: links.open) }
            Block(title: "Sessions", inset: 6) {
                ForEach(planned + members.filter { !planned.contains($0) }, id: \.self) { member in
                    if member != planned.first ?? members.first { Divider() }
                    SessionRow(report: report, id: member) { visit(member) }
                }
            }
            if ideas > 0 { Block(title: "Saved here", inset: 4) { Row(title: Text("Ideas"), value: "\(ideas)") { links.open(ProgressRoute.ideas(of: id).path) } } }
        }
    }
}

private struct Overview: View {
    let report: StudyHistory
    let width: Double
    let client: Client
    let reload: () async -> Void
    let links: ProgressLinks
    let visit: (String) -> Void
    let enter: (String) -> Void
    private var featured: StudyHistory.Concept? { report.concepts.first { $0.priority > 1 } }

    var body: some View {
        VStack(spacing: 24) {
            if let session = report.sessions?.check, let next = session.next { NextCheck(session: session, next: next, title: report.label(session.id, session.title), open: links.open) }
            if let proof = report.proof { LearningProof(proof: proof, client: client, reload: reload) }
            SessionList(report: report, visit: visit, enter: enter)
            if let value = report.efficiency { LearningEfficiency(value: value) }
            certainty
            if let history = report.retention { memory(history) }
            cards
            if featured != nil || report.mix.count > 1 {
                VStack(alignment: .leading, spacing: 12) {
                    Heading(title: "Practice", note: featured.map { $0.name + ". " + $0.next } ?? "Mix material from your lessons.")
                    HStack {
                        if let featured { Button("Practice this idea") { links.practice([featured.id]) }.buttonStyle(InkButton()) }
                        if report.mix.count > 1 { Button("Mixed practice") { links.practice(report.mix) }.buttonStyle(InkButton(filled: featured == nil)) }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            Block(title: "Everything saved", inset: 4) {
                Row(title: Text("Ideas"), value: "\(report.concepts.count)") { links.open(ProgressRoute.ideas(of: nil).path) }
                Divider()
                Row(title: Text("Answers"), value: "\(report.timeline.count)") { links.open(ProgressRoute.answers(misses: false).path) }
            }
        }
    }

    private var certainty: some View {
        let answers = report.timeline.compactMap { a in a.confidence.flatMap { sure in a.correct.map { (confidence: sure, correct: $0) } } }
        return Block(title: report.confident > 0 ? "When you feel sure, you’re right \(report.confident - report.misses) of \(report.confident) times" : "How sure, how right",
                     note: answers.isEmpty ? "Your graded answers appear here with the confidence you gave them." : "Each dot is one graded answer, placed by how sure you were.") {
            Certainty(answers: answers, width: width)
            if report.misses > 0 {
                Divider().padding(.top, 14)
                Row(title: Text("See \(counted(report.misses, "confident miss", "confident misses"))")) { links.open(ProgressRoute.answers(misses: true).path) }.padding(.bottom, -10)
            }
        }
    }
    private func memory(_ history: RetentionHistory) -> some View {
        let count = history.stats.count
        return Block(title: count > 0 ? "New material holds about \(span(history.personal))" : "Your forgetting curve",
                     note: count > 0 ? "Estimated from \(counted(count, "scored review")). Dots on top were solved without help." : "Starts from a \(span(history.personal)) estimate. Reviews of earlier topics will shape it.") {
            MemoryCurve(history: history, width: width)
            if !history.topics.isEmpty {
                Divider().padding(.top, 14)
                Row(title: Text("Forecast \(counted(history.topics.count, "topic"))")) { links.open(ProgressRoute.memory.path) }.padding(.bottom, -10)
            }
        }
    }
    @ViewBuilder private var cards: some View {
        if let cards = report.cards, cards.active > 0 {
            let per = CardField.perDot(cards)
            Block(title: "\(cards.rated) of \(counted(cards.active, "flashcard")) rated",
                  note: "\(counted(cards.reviews, "review")) in 14 days. \(cards.again) last rated Again." + (per > 1 ? " Each dot is \(per) cards." : "")) { CardField(cards: cards, width: width) }
        } else { Heading(title: "Flashcards", note: report.cards == nil ? "Card results unavailable. Check the Flashcards plugin on desktop." : "No active cards yet.") }
    }
}

private struct LessonStory: View {
    let report: StudyHistory
    let lesson: Sky.Lesson
    let session: SessionProgress?
    let links: ProgressLinks

    private var title: String {
        let ahead = lesson.study.filter(\.steps.isEmpty).count
        if lesson.study.isEmpty { return ["practice": "Practice session", "notes": "Imported notes", "other": "From notes and sessions you no longer keep"][lesson.kind] ?? "No plan yet" }
        guard ahead > 0 else { return "Every topic started" }
        return counted(ahead, "topic") + " ahead" + (session?.daysLeft.map { $0 > 1 ? ", \($0) days left" : $0 < 0 ? "" : ", target " + away($0) } ?? "")
    }
    private var note: String? {
        guard let session, let target = session.targetDate, let date = SessionTargetPicker.formatter.date(from: target) else {
            return lesson.study.isEmpty ? nil : "No target date. Check timing follows your results."
        }
        return "Target \(date.formatted(date: .long, time: .omitted))." + (session.targetReached == true ? " It has passed, so no more checks are planned."
            : session.finalWindow.map { " Final checks open \(when($0))." } ?? "")
    }

    var body: some View {
        let ideas = report.sky?.ideas.filter { report.sky?.lessons[$0.lesson].id == lesson.id }.count ?? 0
        VStack(spacing: 32) {
            VStack(spacing: 11) {
                Heading(title: title, note: note)
                if let session, let next = session.next { NextCheck(session: session, next: next, open: links.open) }
            }
            if !lesson.topics.isEmpty {
                Block(title: "Plan", inset: 4) {
                    Rows(items: lesson.topics) { topic in
                        let number = (lesson.topics.firstIndex { $0.id == topic.id } ?? 0) + 1
                        Row(title: Text("\(number). \(topic.title)").foregroundStyle(topic.steps.isEmpty ? .secondary : .primary),
                            note: topic.mock ? "Mock exam" : topic.score == nil ? nil : topic.grade,
                            mark: SkyMark(level: topic.steps.last?.level, next: topic.id == lesson.next, size: 22)) { links.show(.topic(lesson: lesson.id, id: topic.id)) }
                            .accessibilityValue(topic.steps.isEmpty ? "Not started" : topic.score == nil ? "Started" : "")
                    }
                }
            }
            if let value = session?.efficiency { LearningEfficiency(value: value) }
            if let session, session.rated > 0, let score = session.score, let confidence = session.confidence {
                Heading(title: "Average credit \(score)%, confidence \(confidence)%", note: "From \(counted(session.rated, "rated check")). "
                    + (session.delayed > 0 ? "\(session.independent) of \(counted(session.delayed, "delayed check")) solved without help." : "No scored checks after a gap of 24 hours yet."))
            }
            Block(title: "Saved here", inset: 4) {
                if ideas > 0 { Row(title: Text("Ideas"), value: "\(ideas)") { links.open(ProgressRoute.ideas(of: lesson.id).path) } }
                if ["lesson", "practice"].contains(lesson.kind) {
                    if ideas > 0 { Divider() }
                    Row(title: Text("Open session")) { links.open(lesson.id) }
                }
                if session != nil {
                    Divider()
                    DisclosureGroup("How checks and scores work") { Text(progressGuide).font(.subheadline).foregroundStyle(.secondary).padding(.bottom, 8) }
                        .tint(.secondary).padding(.vertical, 12)
                }
            }
        }
    }
}

// MARK: One topic or idea

/// Heads a sheet or page. Long names wrap, buttons keep their corner.
private struct DetailTitle: View {
    let report: StudyHistory
    let pick: SkyPick
    var back: (() -> Void)?
    var close: (() -> Void)?
    private var name: Text {
        switch pick {
        case .idea(let id): return formula(report.concepts.first { $0.id == id }?.name ?? "Idea")
        case .topic(let lesson, let id):
            let topics = report.sky?.lessons.first { $0.id == lesson }?.topics ?? []
            return topics.firstIndex { $0.id == id }.map { Text("\($0 + 1). \(topics[$0].title)") } ?? Text("Topic")
        }
    }
    private func button(_ icon: String, _ label: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Image(systemName: icon).font(.footnote.weight(.bold)).foregroundStyle(.secondary).frame(width: 32, height: 32)
                .background(Color.primary.opacity(0.1), in: Circle()).frame(width: 44, height: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(label).padding(-6)
    }
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if let back { button("chevron.left", "Back", back) }
            name.font(.system(.title3, design: .serif, weight: .semibold)).lineLimit(4).fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
            if let close { button("xmark", "Close", close) }
        }
    }
}

struct ProgressDetail: View {
    let report: StudyHistory
    let pick: SkyPick
    let links: ProgressLinks
    var headed = true
    var back: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            if headed { DetailTitle(report: report, pick: pick, back: back) }
            switch pick {
            case .topic(let lesson, let id):
                if let sky = report.sky, let place = sky.lessons.firstIndex(where: { $0.id == lesson }), let index = sky.lessons[place].topics.firstIndex(where: { $0.id == id }) {
                    topic(sky.lessons[place].topics[index], sky.lessons[place], sky.ideas.filter { $0.lesson == place && $0.topic == index }.map(\.id))
                } else { gone }
            case .idea(let id):
                if let concept = report.concepts.first(where: { $0.id == id }) { idea(concept) } else { gone }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
    private var gone: some View { Text("This is no longer part of your saved work.").foregroundStyle(.secondary) }

    @ViewBuilder private func topic(_ topic: Sky.Topic, _ lesson: Sky.Lesson, _ ideas: [String]) -> some View {
        let attempts = report.sessions?.first { $0.id == lesson.id }?.topics.first { $0.id == topic.id }?.attempts ?? []
        Panel {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 9) {
                    SkyMark(level: topic.steps.last?.level, size: 20)
                    Text(topic.mock ? "Mock exam" : topic.steps.isEmpty ? "Not started" : topic.grade).font(.headline)
                }
                if let change = topic.change { Text("\(change > 0 ? "+" : "")\(change) percentage points from the starting check") }
                Text(topic.steps.isEmpty ? "Its star lights up with your first question or idea." : topic.basis).font(.subheadline).foregroundStyle(.secondary)
                Text("Next: " + topic.next + (topic.due.map { $0 <= Date.now.timeIntervalSince1970 * 1000 ? ", available now" : ", opens " + when($0) } ?? "")).padding(.top, 4)
                if let reason = topic.reason { Text(reason).font(.subheadline).foregroundStyle(.secondary) }
                Button("Open session") { links.open(lesson.id) }.buttonStyle(InkButton()).padding(.top, 6)
            }
        }
        if !ideas.isEmpty { Block(title: counted(ideas.count, "idea") + " from this topic", inset: 4) { list(report.concepts.filter { ideas.contains($0.id) }) } }
        if topic.practice > 0 || !attempts.isEmpty {
            let practice = topic.practice > 0 ? counted(topic.practice, "practice answer") + (topic.latest.map { ", latest " + $0 } ?? "") : nil
            if attempts.isEmpty { Heading(title: "Your answers", note: practice) }
            else { Block(title: "Your answers", note: practice, inset: 4) { Rows(items: attempts, row: attempt) } }
        }
    }

    private func attempt(_ a: SessionProgress.Attempt) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(joined([a.kind, a.result, a.score.map { "\($0)% credit" }])).fontWeight(.semibold)
            if let change = a.change { Text("\(change > 0 ? "+" : "")\(change) \(abs(change) == 1 ? "point" : "points") from the starting score") }
            Text(joined([when(a.at), a.gap.map { span(Double($0) * 60000) + " after the last check" }, a.elapsed.map { "day \($0) after application" }, a.confidence.map { "\($0)% sure" }]))
                .font(.subheadline).foregroundStyle(.secondary)
            if let question = a.question { formula(question).font(.callout).padding(.top, 2) }
        }.padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func idea(_ idea: StudyHistory.Concept) -> some View {
        let related = report.concepts.filter { idea.related.contains($0.id) }, answers = report.timeline.filter { $0.concepts.contains(idea.id) }
        Panel {
            VStack(alignment: .leading, spacing: 12) {
                if let text = typeset(idea.statement) { Text(text).lineSpacing(3).textSelection(.enabled) } else { Prose(idea.statement) }
                VStack(alignment: .leading, spacing: 3) { ForEach(idea.dimensions, id: \.self) { Text($0) } }.font(.subheadline).foregroundStyle(.secondary)
                Text(idea.next)
                Button("Practice this idea") { links.practice([idea.id]) }.buttonStyle(InkButton())
            }
        }
        if !related.isEmpty { Block(title: "Connected ideas", inset: 4) { list(related) } }
        if !idea.sources.isEmpty {
            Block(title: "Learned in", inset: 4) {
                ForEach(Array(idea.sources.enumerated()), id: \.element) { index, id in
                    if index > 0 { Divider() }
                    Row(title: Text(report.titles?[id] ?? "Lesson \(index + 1)"), note: report.folder(id)) { links.open(id) }
                }
            }
        }
        if !answers.isEmpty {
            Block(title: "Your answers", inset: 4) {
                ForEach(Array(answers.prefix(30).enumerated()), id: \.offset) { index, answer in
                    if index > 0 { Divider() }
                    Button { links.open(answer.chatId) } label: { AnswerRow(answer: answer) }.buttonStyle(.plain)
                }
            }
        }
    }
    private func list(_ ideas: [StudyHistory.Concept]) -> some View {
        Rows(items: ideas) { idea in Row(title: formula(idea.name)) { links.show(.idea(idea.id)) } }
    }
}

private struct AnswerRow: View {
    let answer: StudyHistory.Attempt
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(answer.label + (answer.confidence.map { ", \($0)% sure" } ?? "")).font(.subheadline.weight(.semibold))
            formula(answer.detail).font(.callout).lineLimit(8)
            Text(when(answer.at)).font(.caption).foregroundStyle(.secondary)
        }.multilineTextAlignment(.leading).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}

// MARK: Lists

private struct IdeasList: View {
    let report: StudyHistory
    /// A session or a subject. Nil lists everything.
    let home: String?
    let open: (String) -> Void
    @State private var search = ""

    var body: some View {
        let sky = report.sky, lessons = Dictionary(sky?.ideas.map { ($0.id, sky!.lessons[$0.lesson]) } ?? [], uniquingKeysWith: { a, _ in a })
        let session = home.flatMap { sky?.name(.lesson($0)) }, members = home.map { session == nil ? report.members($0) : [$0] }
        let found = report.concepts.filter { idea in
            (members == nil || lessons[idea.id].map { members!.contains($0.id) } == true) && (search.isEmpty || (idea.name + " " + idea.statement).localizedCaseInsensitiveContains(search))
        }
        List {
            Section {
                ForEach(found) { idea in
                    Button { open(ProgressRoute.idea(idea.id).path) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            formula(idea.name)
                            if session == nil, let lesson = lessons[idea.id] {
                                Text(home == nil ? report.label(lesson.id, lesson.title) : lesson.title).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            } header: {
                if !found.isEmpty { Text(search.isEmpty ? counted(found.count, "idea") : counted(found.count, "match", "matches")) }
            }
        }
        .overlay {
            if found.isEmpty {
                if search.isEmpty { ContentUnavailableView("No ideas yet", systemImage: "sparkle", description: Text("Your ideas appear here after the tutor saves them.")) }
                else { ContentUnavailableView.search(text: search) }
            }
        }
        .navigationTitle(session ?? home.flatMap { sky?.name(.subject($0)) } ?? "Ideas")
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find an idea")
    }
}

private struct AnswersList: View {
    let report: StudyHistory
    let open: (String) -> Void
    @State var misses: Bool
    @State private var search = ""

    var body: some View {
        let found = report.timeline.filter { answer in
            (!misses || ((answer.confidence ?? 0) >= 90 && answer.correct == false))
                && (search.isEmpty || (answer.label + " " + answer.detail).localizedCaseInsensitiveContains(search))
        }
        List {
            Section {
                Toggle("Confident misses only", isOn: $misses)
            } footer: { Text("\(report.misses) missed of \(counted(report.confident, "answer")) at 90–100% confidence.") }
            Section {
                if found.isEmpty { Text("No matching answers yet.").foregroundStyle(.secondary) }
                ForEach(Array(found.enumerated()), id: \.offset) { _, answer in
                    Button { open(answer.chatId) } label: { AnswerRow(answer: answer) }.buttonStyle(.plain)
                }
            }
        }
        .navigationTitle("Answers")
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search your answers")
    }
}

private struct MemoryPage: View {
    let report: StudyHistory
    let open: (String) -> Void
    @State private var date = Calendar.current.date(byAdding: .day, value: 7, to: .now) ?? .now

    var body: some View {
        GeometryReader { space in
            ScrollView {
                if let history = report.retention {
                    VStack(spacing: 32) {
                        Block(title: history.stats.count > 0 ? "New material holds about \(span(history.personal))" : "Your forgetting curve",
                              note: "Estimated first interval at \(Int(history.target * 100))% independent success. " + (history.stats.count > 0 ? "Small samples and outside study make it uncertain." : "Results appear as you revisit earlier topics in a lesson.")) {
                            MemoryCurve(history: history, width: min(space.size.width, 680) - 64)
                        }
                        if history.stats.count > 0 { results(history) }
                        if !history.topics.isEmpty { forecast(history) }
                    }.padding(16).frame(maxWidth: 680).frame(maxWidth: .infinity)
                }
            }
        }.navigationTitle("Forgetting curve")
    }

    private func results(_ history: RetentionHistory) -> some View {
        Block(title: "Solved without help", note: "Scored reviews, by time since the last check." + (history.stats.confidence.map { " Average confidence \($0)%." } ?? "")) {
            VStack(alignment: .leading, spacing: 18) {
                if history.first.count > 0 { bands("First review or after a setback", history.first) }
                if history.repeated.count > 0 { bands("After an independent success", history.repeated) }
            }
        }
    }
    private func bands(_ title: String, _ stats: RetentionHistory.Stats) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline.weight(.semibold))
            Grid(horizontalSpacing: 10, verticalSpacing: 8) {
                ForEach(stats.bands, id: \.label) { band in
                    GridRow {
                        Text(band.label).fixedSize().gridColumnAlignment(.leading)
                        Share(value: Double(band.held) / Double(max(1, band.total)))
                        Text("\(band.held) of \(band.total)").fixedSize().gridColumnAlignment(.trailing)
                    }.accessibilityElement(children: .combine)
                }
            }.font(.subheadline).monospacedDigit()
        }
    }

    private func forecast(_ history: RetentionHistory) -> some View {
        let noon = (Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: date) ?? date).timeIntervalSince1970 * 1000
        return Block(title: "Forecast", note: "Estimated recall at noon without more practice. Provisional until you have several reviews.", inset: 6) {
            DatePicker("On this date", selection: $date, in: Calendar.current.startOfDay(for: .now)..., displayedComponents: .date).padding(.vertical, 6)
            ForEach(history.topics) { topic in
                let recall = noon > topic.last ? pow(history.target, (noon - topic.last) / topic.interval) : 1
                Divider()
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Estimated interval ends \(when(topic.due)).")
                        ForEach(Array(topic.attempts.reversed().enumerated()), id: \.offset) { _, a in
                            Text(joined([when(a.at), "after " + span(a.gap), a.task == "why" ? "explanation" : "new problem", a.grade, a.confidence.map { "\($0)% sure" }]))
                        }
                        if let title = report.titles?[topic.chatId] { Text("From " + report.label(topic.chatId, title)) }
                        Button("Open session") { open(topic.chatId) }.buttonStyle(InkButton(filled: false)).padding(.top, 2)
                    }.font(.subheadline).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(topic.title).foregroundStyle(Color.primary).multilineTextAlignment(.leading)
                        HStack(spacing: 10) {
                            Share(value: recall)
                            Text("\(Int((recall * 100).rounded()))%").font(.subheadline).monospacedDigit().foregroundStyle(.secondary).fixedSize().frame(minWidth: 44, alignment: .trailing)
                        }
                    }
                }.tint(.secondary).padding(.vertical, 10)
            }
        }
    }
}

private struct Share: View {
    let value: Double
    var body: some View {
        GeometryReader { space in
            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: 2).fill(Color.skyQuiet)
                RoundedRectangle(cornerRadius: 2).fill(Color.skyInk).frame(width: space.size.width * min(1, max(0, value)))
            }
        }.frame(height: 6).accessibilityHidden(true)
    }
}
