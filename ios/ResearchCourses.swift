import SwiftUI

private struct ResearchCourse: Decodable, Identifiable {
    struct Paper: Decodable, Identifiable {
        let id, title, journal, kind, finding, limitations, quote, format, design, population, doi: String
        let year, page: Int
    }
    struct Gap: Decodable { let title, reason: String }
    struct Brief: Decodable {
        let summary: String
        let papers: [Paper]
        let gaps: [Gap]
        let conflicts, searches: [String]
    }
    struct Topic: Decodable, Identifiable {
        let id, title, goal: String
        let paperIds: [String]
    }
    struct Edition: Decodable {
        let version: Int
        let brief: Brief
        let lessons: [Topic]
    }
    struct Progress: Decodable { let done: Bool; let note: String }
    struct Usage: Decodable { let tokens: Int; let cost: Double }
    let id, goal, status, activity: String
    let revision, limit: Int
    let usage: Usage
    let current: Edition?
    let draft: Brief?
    let changes, error, question: String?
    let proposed: [Topic]?
    let progress: [String: Progress]
    var working: Bool { status == "searching" || status == "planning" }
}

private struct CourseList: Decodable { let courses: [ResearchCourse] }
private struct CourseResult: Decodable { let course: ResearchCourse; let chatId: String? }

struct CourseLibrary: View {
    let client: Client
    let open: (String) -> Void
    @State private var courses: [ResearchCourse] = []
    @State private var goal = ""
    @State private var limit = 6
    @State private var saving = false
    @State private var issue: String?

    var body: some View {
        List {
            Section("New research course") {
                TextField("What do you want to understand?", text: $goal, axis: .vertical)
                    .lineLimit(2...8)
                Stepper("Check up to \(limit) papers", value: $limit, in: 1...20)
                Text("Your PC uses its configured research model and searches selected PLOS and Frontiers journals. Model charges may apply.")
                    .font(.footnote).foregroundStyle(.secondary)
                Button { Task { await create() } } label: {
                    Label("Start research", systemImage: "magnifyingglass")
                }.disabled(saving || goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || goal.utf16.count > 2000)
            }
            if let issue { Text(issue).foregroundStyle(.red) }
            Section("Your courses") {
                ForEach(courses) { course in
                    Button { open(course.id) } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(course.goal).font(.headline).foregroundStyle(.primary)
                            Text(course.activity.isEmpty ? "\(course.current?.lessons.count ?? 0) lessons" : course.activity)
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("Research courses")
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
            }
        }
    }

    private func load() async {
        do {
            let result = try await client.send(CourseList.self, query: ["view": "courses"])
            if !Task.isCancelled { courses = result.courses; issue = nil }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func create() async {
        saving = true
        defer { saving = false }
        do {
            let response = try await client.send(CourseResult.self, [
                "action": "research", "request": ["goal": goal, "limit": limit] as [String: Any]
            ])
            goal = ""
            issue = nil
            courses.removeAll { $0.id == response.course.id }
            courses.insert(response.course, at: 0)
            open(response.course.id)
        } catch { issue = error.localizedDescription }
    }
}

struct ResearchDetail: View {
    let client: Client
    let courseId: String
    var lessonId: String? = nil
    var initialQuestion: String = ""
    let open: (String) -> Void
    @State private var course: ResearchCourse?
    @State private var question = ""
    @State private var adjustment = ""
    @State private var excluded: Set<String> = []
    @State private var note = ""
    @State private var saving = false
    @State private var issue: String?
    @State private var initialized = false
    @State private var generation = 0

    var body: some View {
        List {
            if let issue { Text(issue).foregroundStyle(.red) }
            if let c = course {
                Section {
                    Text(c.goal).font(.headline)
                    if c.working { ProgressView(c.activity) }
                    else if !c.activity.isEmpty { Text(c.activity) }
                    if let error = c.error { Text(error).foregroundStyle(.red) }
                    Text("\(c.usage.tokens) tokens · \(c.usage.cost, format: .currency(code: "USD").precision(.fractionLength(4))) estimated · \(c.limit) candidate limit per search").font(.caption).foregroundStyle(.secondary)
                    if c.working { Button("Stop research", role: .destructive) { send("stop") } }
                    if c.status == "failed" || c.status == "stopped" {
                        Button("Retry") { send("retry") }
                        if c.current != nil { Button("Keep current course") { send("decline") } }
                    }
                }
                if let edition = c.current {
                    if c.status == "ready" {
                        Section("Research this question") {
                            TextField("What's missing from the papers?", text: $question, axis: .vertical).lineLimit(2...6)
                            Button("Find more papers") { send("expand", ["question": question]) }
                                .disabled(question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || question.utf16.count > 2000)
                            Text("Review the changes before adding any papers.").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    if let lessonId, let progress = c.progress[lessonId] {
                        Section("This lesson") {
                            TextField("What do you want to remember?", text: $note, axis: .vertical).lineLimit(1...5)
                            Button("Save note") { update(lessonId, progress.done) }.disabled(note.utf16.count > 2000)
                            Button(progress.done ? "Reopen lesson" : "Mark complete") { update(lessonId, !progress.done) }
                                .disabled(note.utf16.count > 2000)
                        }
                    }
                    if c.status == "review", let draft = c.draft { review(c, draft) }
                    roadmap(c, edition)
                    evidence(edition.brief, version: edition.version, draft: nil)
                } else if c.status == "review", let draft = c.draft {
                    review(c, draft)
                }
            } else if issue == nil { ProgressView("Opening course…") }
        }
        .disabled(saving)
        .navigationTitle("Research course")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                if !saving { await load() }
                do { try await Task.sleep(for: .seconds(course?.working == true ? 2 : 10)) } catch { return }
            }
        }
    }

    @ViewBuilder private func roadmap(_ c: ResearchCourse, _ edition: ResearchCourse.Edition) -> some View {
        Section("Roadmap · version \(edition.version)") {
            ForEach(edition.lessons) { lesson in
                Button { send("open", ["lessonId": lesson.id]) } label: {
                    let done = c.progress[lesson.id]?.done == true
                    VStack(alignment: .leading, spacing: 5) {
                        Label(lesson.title, systemImage: done ? "checkmark.circle.fill" : "book")
                        Text(lesson.goal).font(.subheadline).foregroundStyle(.secondary)
                        if let entry = c.progress[lesson.id], !entry.note.isEmpty {
                            Text(entry.note).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func review(_ c: ResearchCourse, _ draft: ResearchCourse.Brief) -> some View {
        if let changes = c.changes {
            Section("Proposed changes") {
                if let question = c.question { Text(question).font(.headline) }
                Text(changes)
                if c.proposed?.count == c.current?.lessons.count {
                    Text("The roadmap stays the same.").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach((c.proposed ?? []).filter { item in
                    !(c.current?.lessons.contains(where: { $0.id == item.id }) ?? false)
                }) { lesson in
                    Text(lesson.title).bold()
                    Text(lesson.goal)
                }
            }
        }
        evidence(draft, version: nil, draft: c.revision)
        Section("Your decision") {
            if c.current == nil {
                TextField("Adjust the research focus", text: $adjustment, axis: .vertical).lineLimit(1...6)
                Button("Update brief") { send("adjust", ["question": adjustment, "exclude": Array(excluded)]) }
                    .disabled((excluded.isEmpty && adjustment.isEmpty) || adjustment.utf16.count > 2000)
            }
            Button(c.current == nil ? "Approve and build roadmap" : "Approve changes") { send("approve") }
                .disabled(draft.papers.isEmpty || !excluded.isEmpty || !adjustment.isEmpty || (c.current != nil && c.proposed == nil))
            if c.current != nil { Button("Keep current course") { send("decline") } }
        }
    }

    @ViewBuilder private func evidence(_ brief: ResearchCourse.Brief, version: Int?, draft: Int?) -> some View {
        Section(version == nil ? "Research brief" : "Approved papers") {
            Text(brief.summary)
            ForEach(Array(brief.conflicts.enumerated()), id: \.offset) { _, value in
                Label(value, systemImage: "arrow.left.arrow.right").foregroundStyle(.orange)
            }
            ForEach(brief.papers) { paper in
                DisclosureGroup(paper.title) {
                    Text("\(paper.kind.capitalized) · \(paper.journal) · \(String(paper.year))").font(.caption)
                    Text(paper.finding).bold()
                    Text(paper.design + " · " + paper.population)
                    Text(paper.limitations).foregroundStyle(.secondary)
                    Text(paper.quote).italic().textSelection(.enabled)
                    Text(paper.doi).font(.caption).textSelection(.enabled)
                    NavigationLink("Read saved passage · \(paper.page)") {
                        ResearchPassage(client: client, courseId: courseId, paperId: paper.id, version: version, draft: draft, page: paper.page)
                    }
                    if draft != nil && course?.current == nil {
                        Button(excluded.contains(paper.id) ? "Keep paper" : "Exclude paper") {
                            if !excluded.insert(paper.id).inserted { excluded.remove(paper.id) }
                        }
                    }
                }
            }
            if !brief.gaps.isEmpty {
                DisclosureGroup("Gaps and exclusions (\(brief.gaps.count))") {
                    ForEach(Array(brief.gaps.enumerated()), id: \.offset) { _, gap in
                        VStack(alignment: .leading) { Text(gap.title).bold(); Text(gap.reason).foregroundStyle(.secondary) }
                    }
                }
            }
            DisclosureGroup("Search history") {
                ForEach(Array(brief.searches.enumerated()), id: \.offset) { _, value in Text(value).font(.footnote) }
            }
        }
    }

    private func update(_ id: String, _ done: Bool) {
        send("progress", ["lessonId": id, "done": done, "note": note])
    }

    private func load() async {
        generation += 1
        let ticket = generation
        do {
            let result = try await client.send(CourseResult.self, query: ["view": "courses", "courseId": courseId])
            guard !Task.isCancelled, generation == ticket else { return }
            if let previous = course, result.course.revision != previous.revision {
                if previous.status == "review" {
                    excluded.removeAll()
                    issue = "This review changed on another device. Check the latest papers before approving."
                }
                if let lessonId, previous.progress[lessonId]?.note != result.course.progress[lessonId]?.note {
                    if note == previous.progress[lessonId]?.note { note = result.course.progress[lessonId]?.note ?? "" }
                    else { issue = "Your note changed on another device. Check your draft before saving." }
                }
            }
            course = result.course
            if !initialized {
                question = initialQuestion
                if let lessonId { note = result.course.progress[lessonId]?.note ?? "" }
                initialized = true
            }
        } catch { if !Task.isCancelled && generation == ticket { issue = error.localizedDescription } }
    }

    private func send(_ action: String, _ fields: [String: Any] = [:]) {
        guard let course, !saving else { return }
        generation += 1
        saving = true
        var body = fields
        body["action"] = action
        body["revision"] = course.revision
        Task {
            defer { saving = false }
            do {
                let result = try await client.send(CourseResult.self, ["action": "research", "courseId": courseId, "request": body])
                self.course = result.course
                issue = nil
                if action == "adjust" { adjustment = ""; excluded.removeAll() }
                if action == "expand" { question = "" }
                if let chat = result.chatId { open(chat) }
            } catch {
                issue = error.localizedDescription
                await load()
            }
        }
    }
}

struct CourseReferences: View {
    let client: Client
    let courseId: String
    let entries: [Session.Entry]
    private var links: [String] {
        let prefix = "/api/research/" + courseId + "/papers/"
        let refs = entries.filter { $0.role != "user" }.flatMap { item in
            item.text.components(separatedBy: prefix).dropFirst().compactMap { tail -> String? in
                guard let end = tail.firstIndex(of: ")") else { return nil }
                return String(tail[..<end])
            }
        }
        return Array(Set(refs)).sorted()
    }
    var body: some View {
        if !links.isEmpty {
            DisclosureGroup("Cited passages") {
                ForEach(links, id: \.self) { link in
                    if let url = URLComponents(string: link), let args = url.queryItems,
                       let v = Int(args.first(where: { $0.name == "v" })?.value ?? ""),
                       let page = Int(args.first(where: { $0.name == "page" })?.value ?? "") {
                        NavigationLink("Paper \(url.path.prefix(6)) · page \(page) · version \(v)") {
                            ResearchPassage(client: client, courseId: courseId, paperId: url.path, version: v, draft: nil, page: page)
                        }.padding(.vertical, 6)
                    }
                }
            }
        }
    }
}

private struct ResearchPassage: View {
    struct Page: Decodable { let title, text: String; let page, pages: Int; let label: String? }
    let client: Client
    let courseId, paperId: String
    let version, draft: Int?
    let page: Int
    @State private var result: Page?
    @State private var issue: String?
    @State private var offset = 0
    var body: some View {
        ScrollView {
            if let issue { Text(issue).foregroundStyle(.red).padding() }
            else if let result {
                VStack(alignment: .leading, spacing: 16) {
                    Text(result.title).font(.headline)
                    Text(result.label ?? "Page \(result.page) of \(result.pages)").foregroundStyle(.secondary)
                    Text(result.text).textSelection(.enabled)
                }.frame(maxWidth: 700, alignment: .leading).padding()
            } else { ProgressView() }
        }
        .id(offset)
        .navigationTitle("Saved passage")
        .safeAreaInset(edge: .bottom) {
            HStack {
                Button("Previous") { offset -= 1 }.disabled(page + offset <= 1)
                Spacer()
                Button("Next") { offset += 1 }.disabled(result == nil || page + offset >= (result?.pages ?? 0))
            }.padding().background(.bar)
        }
        .task(id: offset) {
            var query = ["view": "passage", "courseId": courseId, "paperId": paperId, "page": String(page + offset)]
            if let version { query["v"] = String(version) }
            if let draft { query["draft"] = String(draft) }
            issue = nil
            result = nil
            do {
                let value = try await client.send(Page.self, query: query)
                if !Task.isCancelled { result = value }
            } catch { if !Task.isCancelled { issue = error.localizedDescription } }
        }
    }
}
