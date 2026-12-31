import SwiftUI
import UniformTypeIdentifiers

private struct CardGrade: Decodable {
    let verdict, feedback: String

    var summary: String {
        switch verdict {
        case "excellent": "Excellent · Easy"
        case "correct": "Correct · Good"
        case "partial": "Partly correct · Retry this session"
        default: "Incorrect · Retry this session"
        }
    }
}

struct Flashcards: View {
    let client: Client
    var deckId: String? = nil
    @State private var review: Review?
    @State private var reveal: Reveal?
    @StateObject private var audio = TutorAudio()
    @State private var sessionId: String?
    @State private var response = ""
    @State private var grade: CardGrade?
    @FocusState private var answering: Bool
    @State private var working = false
    @State private var issue: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if let issue {
                    Text(issue).foregroundStyle(.red)
                    Button("Refresh review") { Task { await run("next-review") } }
                }
                if let review, issue == nil || sessionId != nil {
                    if let card = review.ticket {
                        Text("\(review.remaining) remaining").font(.subheadline.bold()).foregroundStyle(.teal)
                        Prose(card.question, role: "card")
                        Divider()
                        if sessionId != nil {
                            aiControls(card)
                        } else if let reveal {
                            Prose(reveal.answer)
                            LazyVGrid(columns: [.init(.adaptive(minimum: 135))]) {
                                ForEach(1...4, id: \.self) { rating in
                                    Button { Task { await run("rate-review", rating) } } label: {
                                        VStack(spacing: 6) {
                                            Text(["Again", "Hard", "Good", "Easy"][rating - 1]).bold()
                                            if let ms = reveal.intervals[String(rating)] {
                                                Text(Duration.seconds(ms / 1000).formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .abbreviated, maximumUnitCount: 1)))
                                                    .font(.caption)
                                            }
                                        }.frame(maxWidth: .infinity).padding(.vertical, 8)
                                    }.buttonStyle(.bordered).tint(rating == 1 ? .orange : .teal)
                                }
                            }
                        } else {
                            Button { Task { await run("reveal-review") } } label: {
                                Text("Show answer").frame(maxWidth: .infinity)
                            }.buttonStyle(.borderedProminent).controlSize(.large)
                            Button {
                                sessionId = UUID().uuidString
                            } label: {
                                Label("AI review", systemImage: "waveform").frame(maxWidth: .infinity)
                            }.buttonStyle(.bordered).controlSize(.large)
                            Text("Hear questions and feedback in your desktop voice. AI grades your answers and schedules reviews. API charges may apply.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        ContentUnavailableView("All caught up", systemImage: "checkmark.circle", description: Text("No flashcards are due right now."))
                        if let due = review.nextDue { Text("Next review \(Date(timeIntervalSince1970: due / 1000), style: .relative) from now") }
                        Button("Check again") { Task { await run("next-review") } }
                    }
                }
                if working { ProgressView() }
            }.disabled(working).padding(24).frame(maxWidth: 650).background(.background, in: RoundedRectangle(cornerRadius: 22)).padding()
        }.background(Color(uiColor: .systemGroupedBackground)).navigationTitle("Review")
            .task { if review == nil { await run("next-review") } }
            .onDisappear { audio.stop() }
            .recordsStudyTime(client, "cards") { audio.playing }
    }

    @ViewBuilder private func aiControls(_ card: Review.Card) -> some View {
        if let grade {
            Text(grade.summary).font(.subheadline.bold()).foregroundStyle(.teal)
            Text(grade.feedback).font(.body)
                .task(id: card.id) {
                    audio.readCard(card.id, part: "feedback", client: client) {
                        Task { await run("next-review") }
                    }
                }
            Button("Next card") { Task { await run("next-review") } }
                .buttonStyle(.bordered)
        } else {
            TextField("Type or dictate your answer", text: $response)
                .textFieldStyle(.roundedBorder).focused($answering)
                .submitLabel(.send).onSubmit { submit() }
                .task(id: card.id) {
                    answering = true
                    audio.readCard(card.id, part: "question", client: client) {}
                }
            Button { submit() } label: {
                Label("Submit answer", systemImage: "arrow.up.circle.fill").frame(maxWidth: .infinity)
            }.buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(response.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        TutorAudioControls(audio: audio)
    }

    private func submit() {
        guard !working, grade == nil, !response.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        answering = false
        Task { await run("grade-review") }
    }

    private func run(_ action: String, _ rating: Int = 0) async {
        guard !working else { return }
        audio.stop()
        working = true
        defer { working = false }
        var payload: [String: Any] = ["action": action, "ticketId": review?.ticket?.id ?? "", "rating": rating]
        do {
            if let deckId { payload["deckId"] = deckId }
            issue = nil
            if action == "grade-review", let sessionId {
                payload["sessionId"] = sessionId
                payload["response"] = response.trimmingCharacters(in: .whitespacesAndNewlines)
                grade = try await client.send(CardGrade.self, payload)
            } else if action == "reveal-review" {
                reveal = try await client.send(Reveal.self, payload)
            } else {
                if action == "rate-review" { _ = try await client.send(Receipt.self, payload) }
                var next: [String: Any] = ["action": "next-review"]
                if let deckId { next["deckId"] = deckId }
                if let sessionId { next["sessionId"] = sessionId }
                review = try await client.send(Review.self, next)
                grade = nil
                response = ""
                reveal = nil
            }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }
}

struct CardLibrary: Decodable {
    struct Card: Decodable, Identifiable {
        let id, question, answer, name, propositionId: String
        let version: Int
    }
    struct Deck: Decodable, Identifiable {
        let id, name: String
        let due: Int
        let cards: [Card]
    }
    struct Batch: Decodable {
        let id, kind, status: String
        let name, deckId: String?
        let completed, total, added: Int
        let hasError: Bool?
        var active: Bool { status == "running" || status == "cancelling" }
        var canRetry: Bool { kind == "file" && ["partial", "interrupted", "cancelled"].contains(status) }
        var summary: String {
            let cards = added == 1 ? "card" : "cards"
            return "Processed \(completed) of \(total) · \(added) \(cards) added"
        }
        var title: String {
            switch status {
            case "running": "Generating flashcards"
            case "cancelling": "Stopping generation"
            case "cancelled": "Generation cancelled"
            case "completed": "Generation complete"
            case "interrupted": "Generation interrupted"
            default: "Some cards couldn’t be generated"
            }
        }
    }
    let decks: [Deck]
    let batch: Batch?
}

private enum CardPreview: Decodable {
    struct Plan: Decodable {
        let id: String
        let estimatedTokens: Int
        let name: String?
        let propositionCount: Int?
        let notices: [String]
    }
    struct Existing: Decodable {
        let existing: Bool
        let name: String
        let deckId: String?
    }
    case plan(Plan), existing(Existing)

    init(from decoder: Decoder) throws {
        if let file = try? Existing(from: decoder), file.existing { self = .existing(file) }
        else { self = .plan(try Plan(from: decoder)) }
    }
}

private struct CardGenerator: View {
    struct Sources: Decodable {
        struct Node: Decodable, Identifiable { let id, name, statement: String }
        struct Session: Decodable, Identifiable {
            let id, title: String
            let folder: String?
            let conceptIds: [String]
        }
        let nodes: [Node]
        let sessions: [Session]?
    }
    let client: Client
    let library: CardLibrary
    let started: (CardLibrary) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var sources: Sources?
    @State private var selection: Set<String> = []
    @State private var search = ""
    @State private var pickingFile = false
    @State private var preview: CardPreview?
    @State private var working = false
    @State private var issue: String?

    var body: some View {
        NavigationStack {
            List {
                if let issue { Text(issue).foregroundStyle(.red) }
                if working { ProgressView("Contacting the MacBook…") }
                switch preview {
                case .plan(let plan):
                    Section("Preview") {
                        if let name = plan.name { Label(name, systemImage: "doc.text") }
                        if let count = plan.propositionCount { Text(count == 1 ? "1 concept selected" : "\(count) concepts selected") }
                        Text("About \(plan.estimatedTokens) input tokens")
                        ForEach(plan.notices, id: \.self) { Text($0).foregroundStyle(.secondary) }
                        Text("Your PC will send this material to the configured model. Usage charges may apply.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Button("Start generation") {
                        Task {
                            await perform {
                                let updated = try await client.send(CardLibrary.self, ["action": "start-generation",
                                    "preflightId": plan.id, "requestId": plan.id])
                                started(updated)
                                dismiss()
                            }
                        }
                    }
                case .existing(let file):
                    Section("Already imported") {
                        if let deck = library.decks.first(where: { $0.id == file.deckId }) {
                            Text("Cards for \(file.name) are in the deck “\(deck.name)”.")
                        } else { Text("\(file.name) has already been imported. Refresh Cards to check the deck.") }
                    }
                case nil:
                    picker
                }
                if preview != nil {
                    Button("Change source") { preview = nil; issue = nil }
                }
            }
            .disabled(working)
            .navigationTitle("Generate flashcards")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.disabled(working) }
                if preview == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Preview") {
                            Task { await prepare(["action": "preflight-cards", "propositionIds": selection.sorted()]) }
                        }.disabled(working || selection.isEmpty)
                    }
                }
            }
            .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.pdf, .plainText, UTType(filenameExtension: "md") ?? .plainText]) { result in
                Task {
                    await perform { preview = try await client.previewCardFile(CardPreview.self, file: result.get()) }
                }
            }
            .task { await perform { sources = try await client.send(Sources.self, ["action": "card-sources"]) } }
        }.interactiveDismissDisabled(working)
    }

    @ViewBuilder private var picker: some View {
        if let batch = library.batch, batch.canRetry {
            Section(batch.name ?? "Last file") {
                Button("Retry unfinished parts") {
                    Task { await prepare(["action": "retry-card-file", "batchId": batch.id]) }
                }
            }
        }
        Button { pickingFile = true } label: { Label("Choose PDF or text file", systemImage: "doc.badge.plus") }
        if let sources {
            let sessions = sources.sessions ?? []
            Section("Learned material · \(selection.count) selected") {
                if sources.nodes.isEmpty {
                    Text("No learned material yet. Choose a file or complete a lesson.").foregroundStyle(.secondary)
                } else {
                    TextField(sessions.isEmpty ? "Search concepts" : "Search sessions or concepts", text: $search)
                }
            }
            let groups = sessions.filter { search.isEmpty || ($0.title + " " + ($0.folder ?? "")).localizedCaseInsensitiveContains(search) }
            let matches = sources.nodes.filter { search.isEmpty || ($0.name + " " + $0.statement).localizedCaseInsensitiveContains(search) }
            if !groups.isEmpty {
                Section("Sessions") {
                    ForEach(groups) { session in
                        sessionRow(session)
                    }
                }
            }
            if !matches.isEmpty {
                Section("Concepts") {
                    ForEach(matches) { node in
                        Button {
                            if !selection.insert(node.id).inserted { selection.remove(node.id) }
                        } label: {
                            HStack {
                                Image(systemName: selection.contains(node.id) ? "checkmark.circle.fill" : "circle")
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(node.name).font(.headline).foregroundStyle(.primary)
                                    Text(node.statement).font(.subheadline).foregroundStyle(.secondary)
                                }
                            }
                        }.accessibilityAddTraits(selection.contains(node.id) ? .isSelected : [])
                    }
                }
            } else if groups.isEmpty && !sources.nodes.isEmpty {
                ContentUnavailableView.search(text: search)
            }
        }
    }

    private func sessionRow(_ session: Sources.Session) -> some View {
        let count = session.conceptIds.count(where: selection.contains)
        let all = count == session.conceptIds.count
        let icon = all ? "checkmark.circle.fill" : count == 0 ? "circle" : "minus.circle.fill"
        return Button {
            if all { selection.subtract(session.conceptIds) }
            else { selection.formUnion(session.conceptIds) }
        } label: {
            HStack {
                Image(systemName: icon)
                VStack(alignment: .leading, spacing: 4) {
                    Text(session.title).foregroundStyle(.primary)
                    if let folder = session.folder { Text(folder).font(.subheadline).foregroundStyle(.secondary) }
                }
                Spacer()
                Text("\(count)/\(session.conceptIds.count)").monospacedDigit().foregroundStyle(.secondary)
            }
        }
        .accessibilityLabel([session.title, session.folder].compactMap { $0 }.joined(separator: ", "))
        .accessibilityValue("\(count) of \(session.conceptIds.count) concepts selected")
        .accessibilityAddTraits(all ? .isSelected : [])
    }

    private func prepare(_ body: [String: Any]) async {
        await perform { preview = try await client.send(CardPreview.self, body) }
    }

    private func perform(_ action: () async throws -> Void) async {
        guard !working else { return }
        working = true
        issue = nil
        defer { working = false }
        do { try await action() }
        catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }
}

struct Decks: View {
    let client: Client
    let active: Bool
    @State private var library: CardLibrary?
    @State private var issue: String?
    @State private var loading = false
    @State private var editing = false
    @State private var generating = false
    @State private var sheetIssue: String?
    @State private var deckId: String?
    @State private var selected: CardLibrary.Card?
    @State private var name = ""
    @State private var question = ""
    @State private var answer = ""
    @State private var requestId = ""
    @State private var search = ""

    var body: some View {
        List {
            if let issue {
                Text(issue).foregroundStyle(.red)
                Button("Refresh library") { Task { await run() } }
            }
            if let library {
                if let batch = library.batch {
                    Section(batch.title) {
                        if let name = batch.name { Text(name) }
                        if batch.active {
                            ProgressView(value: Double(batch.completed), total: Double(batch.total))
                        }
                        Text(batch.summary)
                            .font(.subheadline).foregroundStyle(.secondary)
                        if batch.hasError == true { Text("Check Flashcards in the desktop app to finish saving results.").foregroundStyle(.red) }
                        if batch.status == "running" {
                            Button("Cancel generation", role: .destructive) { Task { await run(cancel: batch.id) } }.disabled(loading)
                        }
                    }
                }
                Button { generating = true } label: { Label("Generate flashcards", systemImage: "sparkles") }
                    .disabled(loading || library.batch?.active == true)
                NavigationLink(value: "review") { Label("Review all decks", systemImage: "play.fill") }
                Button { edit(nil) } label: { Label("New deck", systemImage: "folder.badge.plus") }
                let filtered = library.decks.filter { search.isEmpty || !matches($0).isEmpty }
                if !search.isEmpty && filtered.isEmpty { ContentUnavailableView.search(text: search) }
                ForEach(filtered) { deck in
                    Section {
                        NavigationLink(value: "deck:" + deck.id) {
                            Label("Review this deck", systemImage: "rectangle.stack")
                        }
                        Button { edit(deck.id) } label: { Label("Add card", systemImage: "plus") }
                        if search.isEmpty {
                            DisclosureGroup(deck.cards.count == 1 ? "1 card" : "\(deck.cards.count) cards") { rows(deck) }
                        } else { rows(deck) }
                    } header: { Text("\(deck.name) · \(deck.due) due") }
                }
            } else if loading { ProgressView() }
        }
        .searchable(text: $search, prompt: "Search cards")
        .refreshable { await run() }
        .task(id: active) { if active { await run() } }
        .task(id: active && library?.batch?.active == true && !editing && !generating) {
            while active && library?.batch?.active == true && !editing && !generating && !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await run()
            }
        }
        .sheet(isPresented: $generating, onDismiss: { Task { await run() } }) {
            if let library {
                CardGenerator(client: client, library: library) { updated in
                    self.library = updated
                    issue = nil
                    search = ""
                }
            }
        }
        .sheet(isPresented: $editing) {
            NavigationStack {
                Form {
                    if selected == nil { TextField("Name", text: $name) }
                    if deckId != nil {
                        Section("Question") { TextField("Front", text: $question, axis: .vertical) }
                        Section("Answer") { TextField("Back", text: $answer, axis: .vertical) }
                    }
                    if let sheetIssue {
                        Text(sheetIssue).foregroundStyle(.red)
                        if selected != nil { Button("Check latest version and keep my draft") { Task { await refreshVersion() } } }
                    }
                }.navigationTitle(deckId == nil ? "New deck" : selected == nil ? "New card" : "Edit card")
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = false }.disabled(loading) }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Save") { Task { await run(save: true) } }
                                .disabled(loading || blank(name) || (deckId != nil && (blank(question) || blank(answer))))
                        }
                    }
            }.interactiveDismissDisabled(loading)
        }
    }

    private func blank(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func matches(_ deck: CardLibrary.Deck) -> [CardLibrary.Card] {
        deck.cards.filter { search.isEmpty || ($0.name + " " + $0.question + " " + $0.answer).localizedCaseInsensitiveContains(search) }
    }

    private func rows(_ deck: CardLibrary.Deck) -> some View {
        ForEach(matches(deck)) { card in
            Button { edit(deck.id, card) } label: {
                VStack(alignment: .leading, spacing: 5) {
                    Text(card.name).font(.headline)
                    Text(card.question).lineLimit(3).foregroundStyle(.secondary)
                }
            }.buttonStyle(.plain)
        }
    }

    private func refreshVersion() async {
        guard let old = selected, !loading else { return }
        await run()
        if let issue { sheetIssue = issue + " Try checking again."; return }
        guard let latest = library?.decks.flatMap(\.cards).first(where: { $0.id == old.id }) else {
            sheetIssue = "The card is unavailable. Copy your draft before closing."
            return
        }
        selected = latest
        sheetIssue = "Saving replaces the latest card. Current question: " + latest.question + "\nCurrent answer: " + latest.answer
    }

    private func edit(_ id: String?, _ card: CardLibrary.Card? = nil) {
        deckId = id
        selected = card
        name = card?.name ?? ""
        question = card?.question ?? ""
        answer = card?.answer ?? ""
        requestId = UUID().uuidString
        sheetIssue = nil
        editing = true
    }

    private func run(save: Bool = false, cancel: String? = nil) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            var payload: [String: Any] = ["action": "card-library"]
            if let cancel { payload = ["action": "cancel-generation", "batchId": cancel] }
            if save {
                payload = ["action": deckId == nil ? "create-deck" : selected == nil ? "create-card" : "edit-card",
                           "name": name, "question": question, "answer": answer, "requestId": requestId]
                if let deckId { payload["deckId"] = deckId }
                if let selected {
                    payload["cueId"] = selected.id
                    payload["propositionId"] = selected.propositionId
                    payload["version"] = selected.version
                }
            }
            library = try await client.send(CardLibrary.self, payload)
            issue = nil
            if save { editing = false }
        } catch {
            if !Task.isCancelled {
                if save { sheetIssue = error.localizedDescription }
                else { issue = error.localizedDescription }
            }
        }
    }
}
