import SwiftUI

private struct ResearchCourse: Decodable, Identifiable {
    struct Paper: Decodable, Identifiable {
        let id, title, journal, kind, finding, limitations, quote, format, design, population, doi: String
        let year, page: Int
        let reviewEvidence, accessed: String?
    }
    struct Gap: Decodable { let title, reason: String; let stage, url: String? }
    struct Lead: Decodable { let title, doi: String; let availability: String? }
    struct Brief: Decodable {
        let summary: String
        let papers: [Paper]
        let gaps: [Gap]
        let conflicts, searches: [String]
        let checked: Int?
        let checkWarning: String?
        let retryCount: Int?
        let leads: [Lead]?
        let unavailable: [String]?
    }
    struct Topic: Decodable, Identifiable, Equatable {
        let id, title, goal: String
        let paperIds, requires: [String]
    }
    struct Edition: Decodable {
        let version: Int
        let brief: Brief
        let lessons: [Topic]
    }
    struct Progress: Decodable { let chatId: String; let done: Bool; let note: String }
    struct Usage: Decodable { let tokens: Int; let cost: Double }
    let id, goal, status, activity: String
    let revision, limit: Int
    let usage: Usage
    let costPerCheck: Double?
    let current: Edition?
    let draft: Brief?
    let chatId, note: String?
    let changes, error, question, emptyReason, reviewNote: String?
    let proposed, planTopics: [Topic]?
    let progress: [String: Progress]
    var resultTitle: String {
        if status == "review", let draft {
            if activity == "All papers excluded" { return activity }
            if draft.papers.isEmpty { return current == nil ? "No verified papers yet" : "No new verified papers" }
            return draft.papers.count == 1 ? "1 verified paper" : "\(draft.papers.count) verified papers"
        }
        return activity.isEmpty ? "Continue course" : activity
    }
    var working: Bool { status == "searching" || status == "planning" }
}

private struct CourseList: Decodable { let courses: [ResearchCourse] }
private struct CourseResult: Decodable { let course: ResearchCourse; let chatId: String? }

struct CourseLibrary: View {
    let client: Client
    let didDelete: (String) async -> Void
    let open: (String) -> Void
    @State private var courses: [ResearchCourse] = []
    @State private var pendingDeletion: ResearchCourse?
    @State private var deletionError: String?
    @State private var listRequest = 0
    @State private var goal = ""
    @State private var limit = 20
    @State private var confirmStart = false
    @State private var saving = false
    @State private var issue: String?

    var body: some View {
        List {
            Section("New research course") {
                TextField("What do you want to understand?", text: $goal, axis: .vertical)
                    .lineLimit(2...8)
                Stepper("Check up to \(limit) papers", value: $limit, in: 1...40)
                Text("Your PC sends search terms to Europe PMC (including PubMed), OpenAlex, PLOS and Crossref. The plan uses only verified papers. More checks can increase model charges.")
                    .font(.footnote).foregroundStyle(.secondary)
                Button { confirmStart = true } label: {
                    Label("Start research", systemImage: "magnifyingglass")
                }.disabled(saving || goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || goal.utf16.count > 2000)
                .confirmationDialog("Check up to \(limit) papers? Model charges may apply.", isPresented: $confirmStart, titleVisibility: .visible) {
                    Button("Confirm search") { Task { await create() } }
                }
            }
            if let issue { Text(issue).foregroundStyle(.red) }
            Section("Your courses") {
                ForEach(courses) { course in
                    Button { open(course.id) } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(course.goal).font(.headline).foregroundStyle(.primary).lineLimit(2)
                            Text(course.resultTitle)
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .contextMenu { deleteButton(course) }
                    .swipeActions(allowsFullSwipe: false) { deleteButton(course) }
                }
            }
        }
        .navigationTitle("Research courses")
        .alert("Delete research course?", isPresented: Binding(
            get: { pendingDeletion != nil }, set: { if !$0 { pendingDeletion = nil } }
        ), presenting: pendingDeletion) { course in
            Button("Delete course, keep graph", role: .destructive) {
                Task { await deleteCourse(course, removeTraces: false) }
            }
            Button("Delete course and graph traces", role: .destructive) {
                Task { await deleteCourse(course, removeTraces: true) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { course in
            Text("“\(course.goal)” and its linked chats, saved papers, history and notes will be permanently deleted on all devices. The graph stays intact unless you also delete the course’s graph traces. Topics shared with other sessions or imported notes stay.")
        }
        .alert("Couldn’t delete course", isPresented: Binding(
            get: { deletionError != nil }, set: { if !$0 { deletionError = nil } }
        )) { Button("OK") {} } message: { Text(deletionError ?? "") }
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
            }
        }
    }

    private func deleteButton(_ course: ResearchCourse) -> some View {
        Button(role: .destructive) { pendingDeletion = course } label: {
            Label("Delete", systemImage: "trash")
        }.disabled(saving)
    }

    private func deleteCourse(_ course: ResearchCourse, removeTraces: Bool) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let result = try await client.send(Receipt.self, [
                "action": "delete-course", "courseId": course.id, "revision": course.revision,
                "mode": removeTraces ? "delete-nodes" : "preserve-graph"
            ])
            guard result.ok else { throw Failure(error: "Refresh the course list and try again.") }
            listRequest += 1
            courses.removeAll { $0.id == course.id }
            await didDelete(course.id)
        } catch { deletionError = error.localizedDescription }
        await load()
    }

    private func load() async {
        listRequest += 1
        let sequence = listRequest
        do {
            let result = try await client.send(CourseList.self, query: ["view": "courses"])
            if !Task.isCancelled && sequence == listRequest { courses = result.courses; issue = nil }
        } catch { if !Task.isCancelled && sequence == listRequest { issue = error.localizedDescription } }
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
            listRequest += 1
            courses.removeAll { $0.id == response.course.id }
            courses.insert(response.course, at: 0)
            open(response.course.id)
        } catch { issue = error.localizedDescription }
    }
}

struct ResearchDetail: View {
    let client: Client
    let courseId: String
    var inChat = false
    @State private var openingRequested = false
    var initialQuestion: String = ""
    let open: (String) -> Void
    @State private var course: ResearchCourse?
    @State private var question = ""
    @State private var adjustment = ""
    @State private var retryLimit: Int?
    @State private var confirmSearch = false
    @State private var confirmChecks = false
    @State private var expandedLeads: Set<String> = []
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
                    if c.working {
                        ProgressView(c.activity)
                        Text("You can leave this screen while your PC works.").font(.footnote).foregroundStyle(.secondary)
                    } else if c.status != "ready" {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(c.resultTitle).font(.title3.bold())
                            if c.status == "review", let draft = c.draft {
                                if draft.papers.isEmpty {
                                    Text(c.emptyReason ?? "No eligible full texts yet. Try a broader question or search again.")
                                    if c.current != nil { Text("Your plan and progress are unchanged.").foregroundStyle(.secondary) }
                                } else {
                                    if let note = c.reviewNote { Text(note) }
                                    else { Text("Review the findings before approving.").foregroundStyle(.secondary) }
                                }
                            }
                        }
                    }
                    if let error = c.error { Text(error).foregroundStyle(.red) }
                    DisclosureGroup {
                        Text(c.goal)
                        if let focus = c.question { Text(focus) }
                        Text("\(c.usage.tokens) tokens · \(c.usage.cost, format: .currency(code: "USD").precision(.fractionLength(c.usage.cost == 0 ? 2 : 4))) estimated · Up to \(c.limit) checks per research run")
                            .font(.footnote).foregroundStyle(.secondary)
                    } label: {
                        Text(c.question ?? c.goal).lineLimit(2).foregroundStyle(.primary)
                    }
                    if c.working { Button("Stop research", role: .destructive) { send("stop") } }
                    if c.status == "failed" || c.status == "stopped" {
                        Button("Retry") { confirmSearch = true }
                            .confirmationDialog("Resume work? Model charges may apply.", isPresented: $confirmSearch, titleVisibility: .visible) {
                                Button("Confirm retry") { send("retry") }
                            }
                        if c.current != nil { Button("Keep current course") { send("decline") } }
                        if let draft = c.draft, !draft.papers.isEmpty || !draft.gaps.isEmpty || !(draft.leads?.isEmpty ?? true) || !draft.searches.isEmpty {
                            DisclosureGroup("Saved research so far") {
                                evidenceRows(draft, version: nil, draft: c.revision)
                            }
                        }
                    }
                }
                if let edition = c.current {
                    if c.status == "ready" {
                        Section("Research this question") {
                            TextField("What's missing from the papers?", text: $question, axis: .vertical).lineLimit(2...6)
                            searchLimit(c)
                            Button("Find more papers") { confirmSearch = true }
                                .disabled(question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || question.utf16.count > 2000)
                                .confirmationDialog("Check up to \(retryLimit ?? c.limit) papers? Model charges may apply.", isPresented: $confirmSearch, titleVisibility: .visible) {
                                    Button("Confirm search") { send("expand", ["question": question, "limit": retryLimit ?? c.limit]) }
                                }
                            Text("Check up to \(retryLimit ?? c.limit) papers. Review changes before adding papers. Model charges may apply.").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    if !inChat {
                        Button("Continue course") { send("open") }
                    }
                    Section("Course note") {
                        TextField("What do you want to remember?", text: $note, axis: .vertical).lineLimit(1...5)
                        Button("Save note") { send("note", ["note": note]) }
                            .disabled(note.utf16.count > 2000 || note == (c.note ?? ""))
                    }
                    if c.status == "review", let draft = c.draft { review(c, draft) }
                    history(c, edition)
                    evidence(edition.brief, version: edition.version, draft: nil)
                } else if c.status == "review", let draft = c.draft {
                    review(c, draft)
                }
            } else if issue == nil { ProgressView("Opening course…") }
        }
        .safeAreaInset(edge: .bottom) {
            if let c = course, c.status == "review", let draft = c.draft, !draft.papers.isEmpty {
                VStack(spacing: 6) {
                    if !excluded.isEmpty || !adjustment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text("Apply or undo your edits before approving.").font(.footnote).foregroundStyle(.secondary)
                        let action = adjustment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Apply exclusions" : "Update and search"
                        Button(excluded.isEmpty ? action : "\(action) (\(excluded.count))") {
                            if adjustment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                send("adjust", ["question": "", "exclude": Array(excluded)])
                            } else { confirmSearch = true }
                        }
                        .disabled(adjustment.utf16.count > 2000)
                        .confirmationDialog("Check up to \(retryLimit ?? c.limit) papers? Model charges may apply.", isPresented: $confirmSearch, titleVisibility: .visible) {
                            Button("Confirm search") { send("adjust", ["limit": retryLimit ?? c.limit, "question": adjustment, "exclude": Array(excluded)]) }
                        }
                    } else {
                        if (draft.retryCount ?? 0) > 0 {
                            Text("Approving now ends the remaining checks. Only verified papers will be used.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        Button(c.current == nil ? "Approve and start course" : "Approve changes") { send("approve") }
                            .disabled(c.current != nil && (c.proposed?.isEmpty ?? true))
                    }
                    if c.current != nil { Button("Keep current course") { send("decline") }.buttonStyle(.borderless) }
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                .frame(maxWidth: .infinity).padding(.horizontal).padding(.vertical, 8).background(.bar)
            }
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

    @ViewBuilder private func history(_ c: ResearchCourse, _ edition: ResearchCourse.Edition) -> some View {
        if !c.progress.isEmpty {
            Section("Course history · Read only") {
                ForEach(edition.lessons) { topic in
                    if let entry = c.progress[topic.id] {
                        Button { open(entry.chatId) } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Label(topic.title, systemImage: entry.done ? "checkmark.circle.fill" : "book.closed")
                                if !entry.note.isEmpty { Text(entry.note).font(.footnote).foregroundStyle(.secondary) }
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func review(_ c: ResearchCourse, _ draft: ResearchCourse.Brief) -> some View {
        if draft.papers.isEmpty {
            Section {
                Stepper("Check up to \(retryLimit ?? c.limit) papers",
                        value: Binding(get: { retryLimit ?? c.limit }, set: { retryLimit = $0 }), in: 1...40)
                VStack(alignment: .leading) {
                    Text("Change the focus (optional)").font(.subheadline)
                    TextField("Enter a new question", text: $adjustment, axis: .vertical).lineLimit(1...5)
                }
                Button { confirmSearch = true } label: {
                    Text("Search again").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent).disabled(adjustment.utf16.count > 2000)
                .confirmationDialog("Check up to \(retryLimit ?? c.limit) papers? Model charges may apply.", isPresented: $confirmSearch, titleVisibility: .visible) {
                    Button("Confirm search") { send("retry", ["limit": retryLimit ?? c.limit, "question": adjustment]) }
                }
                if c.current != nil { Button("Keep current course") { send("decline") } }
            } footer: {
                Text("More checks can increase model charges. Estimated cost so far · \(c.usage.cost, format: .currency(code: "USD").precision(.fractionLength(c.usage.cost == 0 ? 2 : 4)))")
            }
        }
        if let warning = draft.checkWarning {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(warning).font(.subheadline)
                    if let count = draft.retryCount, count > 0 {
                        if !excluded.isEmpty || !adjustment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Text("Apply or undo your edits before retrying.").font(.footnote)
                        }
                        Button("Retry incomplete checks (\(count))") { confirmChecks = true }
                            .frame(minHeight: 44).buttonStyle(.bordered)
                            .disabled(!excluded.isEmpty || !adjustment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .confirmationDialog("Retry up to \(count) \(count == 1 ? "paper" : "papers")? Model charges may apply.", isPresented: $confirmChecks, titleVisibility: .visible) {
                                Button("Confirm retry") { send("retryChecks") }
                            }
                    }
                }
            }
        }
        if let changes = c.changes {
            Section("Proposed changes") {
                if let question = c.question { Text(question).font(.headline) }
                Text(changes)
                let previous = c.planTopics ?? c.current?.lessons ?? []
                let changed = (c.proposed ?? []).filter { !previous.contains($0) }
                if changed.isEmpty && c.proposed?.count == previous.count {
                    Text("The plan stays the same.").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(changed) { lesson in
                    Text(lesson.title).bold()
                    Text(lesson.goal)
                }
            }
        }
        evidence(draft, version: nil, draft: c.revision)
        if !draft.papers.isEmpty && c.current == nil {
            Section {
                TextField("Adjust the research focus", text: $adjustment, axis: .vertical).lineLimit(1...6)
                if !adjustment.isEmpty { searchLimit(c) }
                Text("A new search keeps selected papers, checks up to \(retryLimit ?? c.limit) more and may incur model charges.").font(.footnote).foregroundStyle(.secondary)
            } header: {
                Text("Ask for another search")
            } footer: {
                if !draft.gaps.isEmpty { Text("The plan covers topics supported by these papers.") }
            }
        }
    }

    private func searchLimit(_ c: ResearchCourse) -> some View {
        Stepper("Check up to \(retryLimit ?? c.limit) papers",
                value: Binding(get: { retryLimit ?? c.limit }, set: { retryLimit = $0 }), in: 1...40)
    }

    @ViewBuilder private func evidence(_ brief: ResearchCourse.Brief, version: Int?, draft: Int?) -> some View {
        Section(version == nil ? (brief.papers.isEmpty ? "Search details" : "Research brief") : "Approved papers") {
            evidenceRows(brief, version: version, draft: draft)
        }
    }

    @ViewBuilder private func evidenceRows(_ brief: ResearchCourse.Brief, version: Int?, draft: Int?) -> some View {
        if let checked = brief.checked {
            let outcome = draft != nil && course?.activity == "All papers excluded" ? "0 included" : "\(brief.papers.count) verified"
            Text("\(checked) checked · \(outcome)").font(.subheadline).foregroundStyle(.secondary)
        }
        if !brief.summary.isEmpty && !brief.papers.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Summary").font(.headline)
                Text(brief.summary)
            }
        }
        if !brief.papers.isEmpty {
            let gaps = brief.gaps.filter { $0.stage == "coverage" && !$0.reason.hasPrefix("No new verified") }
            if !gaps.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(brief.gaps.contains(where: { $0.stage == "comparison" }) ? "Earlier gaps to recheck" : draft != nil && course?.reviewNote != nil ? "Earlier unanswered questions" : "Still unanswered").font(.headline)
                    ForEach(Array(gaps.enumerated()), id: \.offset) { _, gap in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text("•").accessibilityHidden(true)
                            Text(gap.reason)
                        }
                    }
                }
            }
        }
        if let comparison = brief.gaps.first(where: { $0.stage == "comparison" }) {
            Text(comparison.reason).foregroundStyle(.secondary)
        }
        if draft != nil && course?.status != "review", let warning = brief.checkWarning {
            Text(warning).foregroundStyle(.secondary)
        }
        if draft != nil, let missing = brief.unavailable, !missing.isEmpty {
            Text("Some searches couldn’t reach " + missing.joined(separator: ", ") + ".").foregroundStyle(.secondary)
        }
        ForEach(Array(brief.conflicts.enumerated()), id: \.offset) { _, value in
            Label(value, systemImage: "arrow.left.arrow.right").foregroundStyle(.orange)
        }
        ForEach(brief.papers) { paper in
            DisclosureGroup {
                Text("\(paper.kind.capitalized) · \(paper.journal) · \(String(paper.year))").font(.caption)
                Text(paper.design + " · " + paper.population)
                Text(paper.quote).italic().textSelection(.enabled)
                if let evidence = paper.reviewEvidence { Text(evidence).font(.footnote) }
                if let date = paper.accessed { Text("Accessed " + String(date.prefix(10))).font(.footnote).foregroundStyle(.secondary) }
                if let url = URL(string: "https://doi.org/" + paper.doi) {
                    Link(paper.doi, destination: url)
                }
                NavigationLink("Read \(paper.format == "pdf" ? "page" : "section") \(paper.page)") {
                    ResearchPassage(client: client, courseId: courseId, paperId: paper.id, version: version, draft: draft, page: paper.page)
                }
                if draft != nil && course?.status == "review" && course?.current == nil {
                    Button(excluded.contains(paper.id) ? "Keep paper" : "Exclude paper") {
                        if !excluded.insert(paper.id).inserted { excluded.remove(paper.id) }
                    }
                }
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    if draft != nil && excluded.contains(paper.id) {
                        Label("Excluded", systemImage: "minus.circle").font(.subheadline)
                    }
                    Text(paper.finding).font(.body)
                    Text("Limitations · \(paper.limitations)").font(.subheadline).foregroundStyle(.secondary)
                    Text(paper.title).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        if let leads = brief.leads, !leads.isEmpty {
            DisclosureGroup("Other possible sources (\(leads.count))") {
                Text("Search found these titles, but they haven’t passed full-text and evidence checks. Lessons won’t use them. Checked papers that didn’t qualify appear under Gaps and exclusions.").font(.subheadline).foregroundStyle(.secondary)
                if let c = course, (draft != nil && c.status == "review") || (version != nil && c.status == "ready") {
                    SavedTitleChecks(available: leads.filter { $0.availability != "unavailable" }.count,
                                     price: c.costPerCheck, edited: !excluded.isEmpty || !adjustment.isEmpty) { count in
                        send("checkLeads", ["limit": count])
                    }.id(c.revision)
                }
                let key = version.map { "v\($0)" } ?? "draft"
                let expanded = expandedLeads.contains(key)
                ForEach(leads.prefix(expanded ? leads.count : 10), id: \.doi) { lead in
                    if let url = URL(string: "https://doi.org/" + lead.doi) {
                        VStack(alignment: .leading, spacing: 2) {
                            Link(lead.title, destination: url).frame(minHeight: 44)
                            Text(lead.availability == "ready" ? "Open copy likely · evidence unchecked" : lead.availability == "unavailable" ? "No supported open copy found" : "Full-text access unchecked")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                if leads.count > 10 {
                    Button(expanded ? "Show fewer" : "Show all \(leads.count)") {
                        if expanded { expandedLeads.remove(key) } else { expandedLeads.insert(key) }
                    }
                }
            }
        }
        let details = brief.papers.isEmpty ? brief.gaps : brief.gaps.filter { $0.stage != "comparison" && ($0.stage != "coverage" || $0.reason.hasPrefix("No new verified")) }
        if !details.isEmpty {
            DisclosureGroup("Gaps and exclusions (\(details.count))") {
                ForEach(Array(details.enumerated()), id: \.offset) { _, gap in
                    VStack(alignment: .leading) {
                        if let raw = gap.url, let url = URL(string: raw), url.scheme == "https", url.host == "doi.org" {
                            Link(gap.title, destination: url)
                        } else { Text(gap.title).bold() }
                        Text(gap.reason).foregroundStyle(.secondary)
                    }
                }
            }
        }
        if !brief.searches.isEmpty {
            DisclosureGroup("Search history (\(brief.searches.count))") {
                ForEach(Array(brief.searches.enumerated()), id: \.offset) { _, value in Text(value).font(.footnote) }
            }
        }
    }

    private func load() async {
        generation += 1
        let ticket = generation
        do {
            let result = try await client.send(CourseResult.self, query: ["view": "courses", "courseId": courseId])
            guard !Task.isCancelled, generation == ticket else { return }
            if let previous = course, result.course.revision != previous.revision {
                confirmSearch = false
                confirmChecks = false
                if previous.status == "review" && result.course.status == "review" {
                    excluded.removeAll()
                    retryLimit = nil
                    adjustment = ""
                    issue = "This review changed on another device. Check the latest papers before approving."
                }
                if previous.note != result.course.note {
                    if note == (previous.note ?? "") { note = result.course.note ?? "" }
                    else { issue = "Your note changed on another device. Check your draft before saving." }
                }
            }
            course = result.course
            if !initialized {
                question = initialQuestion
                note = result.course.note ?? ""
                initialized = true
            }
            if !inChat, !openingRequested, result.course.current != nil, !saving {
                openingRequested = true
                send("open")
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
                if action == "adjust" || action == "retryChecks" || action == "retry" || action == "decline" || action == "approve" { adjustment = ""; excluded.removeAll(); retryLimit = nil }
                if action == "expand" { question = ""; retryLimit = nil }
                if action == "open" {
                    if let chat = result.chatId { open(chat) }
                    else { issue = "Couldn’t open the course. Update the desktop app and try again." }
                } else if action == "approve", result.course.status == "ready", let chat = result.course.chatId {
                    open(chat)
                }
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
                        let title = entries.lazy.filter { $0.role == "assistant" }.compactMap { item in
                            item.text.components(separatedBy: "](/api/research/" + courseId + "/papers/" + link + ")").dropLast().first?.components(separatedBy: "[").last
                        }.first
                        NavigationLink((title ?? "Passage \(page)") + " · v\(v)") {
                            ResearchPassage(client: client, courseId: courseId, paperId: url.path, version: v, draft: nil, page: page)
                        }.padding(.vertical, 6)
                    }
                }
            }
        }
    }
}

struct ResearchPassage: View {
    struct Page: Decodable { let title, text: String; let page, pages: Int; let label, format: String? }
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
                    Text("\(result.format == "pdf" ? "Page" : "Section") \(result.page) of \(result.pages)").foregroundStyle(.secondary)
                    if let label = result.label, !label.isEmpty { Text(label).font(.headline) }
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

private struct SavedTitleChecks: View {
    let available: Int
    let price: Double?
    let edited: Bool
    let check: (Int) -> Void
    @State private var count = 20
    @State private var confirming = false
    private var selected: Int { min(count, available) }

    var body: some View {
        if available > 0 {
            VStack(alignment: .leading, spacing: 12) {
                Text("Check saved titles without another search. We try likely open copies first. You review any additions.")
                    .font(.subheadline)
                Stepper("Check \(selected) of \(available)", value: Binding(get: { selected }, set: { count = $0 }), in: 1...available)
                if available > 1 {
                    Button("Select all (\(available))") { count = available }.buttonStyle(.borderless)
                }
                if let price {
                    Text("Rough estimate from past course costs · \(price * Double(selected), format: .currency(code: "USD")). Actual charges vary.").font(.footnote)
                } else {
                    Text("Model use can cost money or use your plan quota. Larger batches can cost more.").font(.footnote)
                }
                if edited { Text("Apply or undo edits before checking titles.").font(.footnote) }
                Button("Check saved titles") { confirming = true }
                    .buttonStyle(.bordered).disabled(edited)
                    .confirmationDialog("Check up to \(selected) saved titles? Model charges may apply.", isPresented: $confirming, titleVisibility: .visible) {
                        Button("Confirm checks") { check(selected) }
                    }
            }.padding(.vertical, 8)
        } else {
            Text("No more titles have a supported open copy. Try a new search.")
        }
    }
}
