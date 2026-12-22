import SwiftUI

struct GoalLibrary: Decodable {
    let revision: String
    let selected, chatId: String?
    let goals: [Goal]
    struct Goal: Identifiable, Decodable {
        let id, task, conditions, criteria, next: String
        let days: Int
        let sources: [LessonSource]?
        let unavailable: [String]?
        let pending, dueDate: String?
        let attempts: [Attempt]
        let sessions: [SessionLink]
        let comparison: [Comparison]
    }
    struct Attempt: Identifiable, Decodable {
        let id, strategy, evidence, result: String
        let chatId: String?
        let at: Double
        let gapHours: Int?
    }
    struct SessionLink: Decodable {
        let chatId, kind, focus: String
        let at: Double
    }
    struct Comparison: Decodable {
        let source, strategy: String
        let count, independent, delayed, retained: Int
    }
}

struct PerformanceGoals: View {
    let client: Client
    let open: (String) -> Void
    @State private var library: GoalLibrary?
    @State private var selected = ""
    @State private var creating = false
    @State private var task = ""
    @State private var conditions = ""
    @State private var criteria = ""
    @State private var days = 7
    @State private var strategy = ""
    @State private var focus = ""
    @State private var evidence = ""
    @State private var result = ""
    @State private var busy = false
    @State private var issue: String?
    @State private var deleting = false
    @State private var skipping = false
    @State private var newSources: [LessonSource] = []
    @State private var draft = SourceDraft()
    @State private var editingSources = false
    @State private var sourceIssue: String?

    private var current: GoalLibrary.Goal? { library?.goals.first { $0.id == selected } }

    var body: some View {
        List {
            if let issue {
                Section {
                    Text(issue).foregroundStyle(.red)
                    Button("Refresh") { Task { await update() } }
                }
            }
            if let goal = current {
                details(goal)
            } else if creating {
                editor
            } else if let library {
                Button { creating = true } label: { Label("New goal", systemImage: "plus.circle") }
                if library.goals.isEmpty {
                    Text("Choose a task to try independently, practice a weak step, then return to a fresh task.")
                }
                ForEach(library.goals) { goal in
                    Button { choose(goal.id) } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(goal.task).foregroundStyle(.primary)
                            Text(goal.next).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if busy { ProgressView() }
        }
        .navigationTitle("Performance goals")
        .toolbar {
            if current != nil || creating {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("All goals") { creating = false; choose("") }.disabled(busy)
                }
            }
        }
        .disabled(busy)
        .task { await update() }
        .refreshable { await update() }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: $editingSources) { sourceEditor }
        .confirmationDialog("Unlink this task without credit? The chat stays in your library.", isPresented: $skipping, titleVisibility: .visible) {
            if let pending = current?.pending {
                Button("Skip task") { change(["op": "skip", "chatId": pending]) }
            }
        }
        .confirmationDialog("Delete this goal and its self-reports on all devices?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete goal", role: .destructive) { change(["op": "remove"]) }
        } message: { Text("Linked chats and their context stay in the library.") }
    }

    private func sourceButton(_ items: [LessonSource], unavailable: [String] = []) -> some View {
        Button {
            draft = SourceDraft(items: items, unavailable: unavailable)
            sourceIssue = nil
            editingSources = true
        } label: {
            Label("Default sources (\(items.count))", systemImage: "paperclip")
        }
    }

    private var sourceEditor: some View {
        NavigationStack {
            SourceForm(client: client, draft: $draft, folders: nil, submissionError: $sourceIssue) {
                Section {
                    Text("New attempts, coaching, and drills use these files and folders. Existing sessions keep their sources.")
                        .foregroundStyle(.secondary)
                }
            } actions: { EmptyView() }
            .disabled(busy)
            .navigationTitle("Default sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { editingSources = false }.disabled(busy || draft.uploading)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(creating ? "Done" : "Save") {
                        if creating {
                            newSources = draft.items
                            editingSources = false
                        } else {
                            change(["op": "sources", "sources": draft.items.map(\.payload)])
                        }
                    }.disabled(!draft.ready || busy)
                }
            }
        }.interactiveDismissDisabled(busy || draft.uploading)
    }

    private var editor: some View {
        Section {
            TextField("Whole task", text: $task, axis: .vertical)
            TextField("Conditions, e.g. paper available, no hints", text: $conditions, axis: .vertical)
            TextField("Success criteria", text: $criteria, axis: .vertical)
            Stepper("Retry after \(days) days", value: $days, in: 1...365)
            sourceButton(newSources)
            Button("Save goal") {
                change(["op": "create", "task": task, "conditions": conditions, "criteria": criteria, "days": days,
                        "sources": newSources.map(\.payload)])
            }.disabled(![task, conditions, criteria].allSatisfy { valid($0, limit: 500) })
        } header: { Text("What do you want to do on your own?") } footer: {
            Text("Up to 500 characters per field. For example, evaluate a paper’s causal claim and justify your verdict using the study design.")
        }
    }

    @ViewBuilder private func details(_ goal: GoalLibrary.Goal) -> some View {
        Section {
            Text(goal.task).font(.headline)
            Text("Conditions · \(goal.conditions)")
            Text("Success criteria · \(goal.criteria)")
            Text("Retry after \(goal.days) days" + (goal.dueDate.map { " · Due " + $0 } ?? "")).foregroundStyle(.secondary)
        }
        Section {
            sourceButton(goal.sources ?? [], unavailable: goal.unavailable ?? [])
            if let missing = goal.unavailable, !missing.isEmpty {
                Text("Skipping \(missing.count) unavailable sources until they reconnect.").font(.caption).foregroundStyle(.red)
            }
        } footer: {
            Text("Used for new attempts, coaching, and drills. Existing sessions keep their sources.")
        }
        Section {
            TextField("Strategy for a new attempt (optional)", text: $strategy, axis: .vertical)
            if let pending = goal.pending {
                Button("Resume whole task") { open(pending) }
                Button("Skip task") { skipping = true }
            } else {
                Button(goal.attempts.isEmpty ? "Try the whole task" : "Try a fresh task") { start("attempt") }
                    .disabled(strategy.utf16.count > 100)
            }
        } header: { Text(goal.next) } footer: {
            Text("Name a strategy in up to 100 characters to compare attempts. Send the prepared draft to begin. Try without hints first. Only the first problem counts. Asking a side question counts as help.")
        }
        Section {
            DisclosureGroup("Log real-world work") {
                TextField("Evidence, e.g. a test result or reviewer feedback", text: $evidence, axis: .vertical)
                    .lineLimit(3...10)
                Picker("Result", selection: $result) {
                    Text("Choose").tag("")
                    Text("Met criteria unaided").tag("independent")
                    Text("Needed help").tag("assisted")
                    Text("Missed criteria").tag("missed")
                }
                Button("Save self-report") {
                    change(["op": "log", "result": result, "strategy": strategy, "evidence": evidence])
                }.disabled(!valid(evidence, limit: 3000) || result.isEmpty || strategy.utf16.count > 100)
                Text("\(evidence.utf16.count)/3000").font(.caption)
            }
        }
        Section {
            TextField("Step to work on or use latest difficulty", text: $focus, axis: .vertical)
            Button("Get coaching") { start("coach") }.disabled(focus.utf16.count > 500)
            Button("Drill this step") { start("drill") }.disabled(focus.utf16.count > 500)
        } footer: {
            Text("Up to 500 characters. Coaching and drills share your latest relevant evidence with the tutor when you send the draft.")
        }
        history(goal)
        Button("Delete goal", role: .destructive) { deleting = true }
    }

    @ViewBuilder private func history(_ goal: GoalLibrary.Goal) -> some View {
        if !goal.comparison.isEmpty {
            Section {
                ForEach(goal.comparison.indices, id: \.self) { i in
                    let c = goal.comparison[i]
                    VStack(alignment: .leading) {
                        Text("\(c.strategy) · \(c.source)").font(.headline)
                        Text("\(c.independent)/\(c.count) independent")
                        if c.source == "Tutor" {
                            Text("\(c.retained)/\(c.delayed) independent after delay")
                        }
                    }
                }
            } header: { Text("Compare strategies") } footer: {
                Text("Compare similar tasks and delays. Only timed intervals between tutor assessments count toward delayed results.")
            }
        }
        if !goal.attempts.isEmpty {
            Section("Whole tasks") {
                ForEach(goal.attempts) { a in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(a.result.capitalized + (a.strategy.isEmpty ? "" : " · " + a.strategy)).font(.headline)
                        Text((a.chatId == nil ? "Self-report" : "Tutor") + " · " + Date(timeIntervalSince1970: a.at / 1000).formatted()).font(.caption)
                        if let hours = a.gapHours { Text("\(hours)h since previous attempt").font(.caption) }
                        Text(a.evidence)
                        if let id = a.chatId { Button("Open session") { open(id) } }
                    }
                }
            }
        }
        if !goal.sessions.isEmpty {
            Section("Linked sessions") {
                ForEach(goal.sessions, id: \.chatId) { s in
                    Button { open(s.chatId) } label: {
                        Text((s.kind == "coach" ? "Coaching" : "Drill") + " · " + (s.focus.isEmpty ? Date(timeIntervalSince1970: s.at / 1000).formatted() : s.focus))
                    }
                }
            }
        }
    }

    private func valid(_ value: String, limit: Int) -> Bool {
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && value.utf16.count <= limit
    }

    private func choose(_ id: String) {
        if selected != id { strategy = ""; focus = ""; evidence = ""; result = "" }
        selected = id
        issue = nil
    }

    private func start(_ kind: String) {
        change(["op": "start", "kind": kind, "strategy": kind == "attempt" ? strategy : "", "focus": kind == "attempt" ? "" : focus])
    }

    private func change(_ fields: [String: Any]) {
        guard let library else { return }
        var body = fields
        body["revision"] = library.revision
        body["id"] = selected
        Task { await update(body) }
    }

    @MainActor private func update(_ body: [String: Any]? = nil) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let next: GoalLibrary
            if let body {
                next = try await client.send(GoalLibrary.self, ["action": "goals", "request": body])
                if body["op"] as? String == "create" {
                    task = ""; conditions = ""; criteria = ""; days = 7; newSources = []; creating = false
                }
                if body["op"] as? String == "sources" { editingSources = false }
                if body["op"] as? String == "log" { evidence = ""; result = "" }
            } else {
                next = try await client.send(GoalLibrary.self, query: ["view": "goals"])
            }
            library = next
            let id = next.selected ?? selected
            choose(next.goals.contains { $0.id == id } ? id : "")
            if let chat = next.chatId { open(chat) }
        } catch {
            guard !Task.isCancelled else { return }
            if editingSources { sourceIssue = error.localizedDescription }
            else { issue = error.localizedDescription }
        }
    }
}
