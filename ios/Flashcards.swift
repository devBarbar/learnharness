import SwiftUI
import UniformTypeIdentifiers

private struct CardLesson: Decodable {
    let id, error: String?
}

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
    var deckName: String? = nil
    let openLesson: (String) -> Void
    @Environment(\.dynamicTypeSize) private var type
    @State private var review: Review?
    @State private var reveal: Reveal?
    @StateObject private var audio = TutorAudio()
    @State private var sessionId: String?
    @State private var response = ""
    @State private var grade: CardGrade?
    @FocusState private var answering: Bool
    @State private var working = false
    @State private var issue: String?
    @State private var lessonIssue: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if let issue {
                    Text(issue).foregroundStyle(.red)
                    Button("Refresh review") { Task { await run("next-review") } }
                }
                if let review, issue == nil || sessionId != nil {
                    if let card = review.ticket {
                        question(card)
                        if sessionId != nil { aiControls(card) }
                        else if let reveal {
                            if let lessonIssue {
                                Text(lessonIssue).foregroundStyle(.red)
                                Button("Retry explanation") { Task { await run("explain-review") } }
                                    .buttonStyle(StudyButtonStyle())
                                Button("Continue review") { Task { await run("next-review") } }
                                    .buttonStyle(StudyButtonStyle(outlined: true))
                            } else {
                                ReviewRatings(intervals: reveal.intervals) { rating in
                                    Task { await run("rate-review", rating) }
                                }
                                VStack(spacing: 7) {
                                    Button { Task { await run("explain-review") } } label: {
                                        Label("Explain this concept", systemImage: "graduationcap")
                                    }
                                    .buttonStyle(StudyButtonStyle(outlined: true))
                                    .accessibilityHint("Counts as Again and opens a new lesson with your tutor.")
                                    Text("Counts as Again").font(.subheadline).foregroundStyle(StudyStyle.secondary)
                                }
                            }
                        } else { reviewActions }
                    } else {
                        ContentUnavailableView("All caught up", systemImage: "checkmark.circle", description: Text("No flashcards are due right now."))
                        if let due = review.nextDue { Text("Next review \(Date(timeIntervalSince1970: due / 1000), style: .relative) from now") }
                        Button("Check again") { Task { await run("next-review") } }.buttonStyle(StudyButtonStyle(outlined: true))
                    }
                }
                if working { ProgressView().frame(maxWidth: .infinity) }
            }
            .disabled(working).frame(maxWidth: 620).padding(.horizontal, 20).padding(.vertical, 22)
            .frame(maxWidth: .infinity)
        }
        .background(StudyStyle.paper).scrollDismissesKeyboard(.interactively)
        .navigationTitle("Review").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text("Review").font(.system(.title2, design: .serif, weight: .bold)).foregroundStyle(StudyStyle.ink)
                    .accessibilityAddTraits(.isHeader)
            }
            if let review, review.ticket != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    StudyBadge(text: "\(review.remaining) remaining").dynamicTypeSize(...DynamicTypeSize.xLarge)
                }
            }
        }
        .task { if review == nil { await run("next-review") } }
        .onDisappear { audio.stop() }
        .recordsStudyTime(client, "cards") { audio.playing }
    }

    private func question(_ card: Review.Card) -> some View {
        let short = card.question.count < 150 && !type.isAccessibilitySize && sessionId == nil
        let paper = RoundedRectangle(cornerRadius: 24, style: .continuous)
        return VStack(alignment: .leading, spacing: 24) {
            if let deckName, let deckId {
                HStack(spacing: 10) {
                    StudyStamp(cover: .subject(deckName, id: deckId), size: 38)
                    Text(deckName).font(.headline).foregroundStyle(StudyStyle.accent)
                    Spacer()
                    Image(systemName: "sparkle").foregroundStyle(StudyStyle.gold).accessibilityHidden(true)
                }
            }
            Prose(card.question, role: "card")
            if let reveal {
                Divider()
                Prose(reveal.answer)
            } else if short {
                // A neutral illustration never previews a card's proposition or answer.
                Image("BookVignette").resizable().scaledToFit().frame(maxWidth: 390)
                    .frame(maxWidth: .infinity).padding(.vertical, 12).accessibilityHidden(true)
            }
        }
        .padding(24).padding(.top, short && deckName == nil ? 16 : 0)
        .frame(maxWidth: .infinity, minHeight: short ? 340 : 0, alignment: .topLeading)
        .background(StudyStyle.surface, in: paper)
        .overlay { paper.strokeBorder(StudyStyle.ink.opacity(0.12)) }
        .background {
            paper.fill(StudyStyle.surface).overlay { paper.strokeBorder(StudyStyle.ink.opacity(0.12)) }
                .padding(.horizontal, 9).offset(y: 7)
                .shadow(color: .black.opacity(0.06), radius: 6, y: 3)
        }
        .padding(.bottom, 12)
    }

    private var reviewActions: some View {
        VStack(spacing: 14) {
            Button { Task { await run("reveal-review") } } label: { Text("Show answer") }
                .buttonStyle(StudyButtonStyle())
            Button { sessionId = UUID().uuidString } label: {
                Label("AI review", systemImage: "waveform")
            }.buttonStyle(StudyButtonStyle(outlined: true))
            Text("AI reads questions aloud, grades your answers and schedules reviews. API charges may apply.")
                .font(.subheadline).foregroundStyle(StudyStyle.secondary).multilineTextAlignment(.center)
                .padding(.horizontal, 6)
        }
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
            } else if action == "explain-review" {
                let lesson = try await client.send(CardLesson.self, payload)
                if let id = lesson.id {
                    // The view's task reads the same deck again when Back uncovers it.
                    review = nil
                    reveal = nil
                    lessonIssue = nil
                    openLesson(id)
                } else {
                    lessonIssue = "Saved as Again. " + (lesson.error ?? "Couldn’t open the lesson.")
                }
            } else {
                if action == "rate-review" { _ = try await client.send(Receipt.self, payload) }
                var next: [String: Any] = ["action": "next-review"]
                if let deckId { next["deckId"] = deckId }
                if let sessionId { next["sessionId"] = sessionId }
                review = try await client.send(Review.self, next)
                lessonIssue = nil
                grade = nil
                response = ""
                reveal = nil
            }
        } catch {
            guard !Task.isCancelled else { return }
            if action == "explain-review" {
                lessonIssue = error.localizedDescription + " Retrying won’t rate this card twice."
            } else { issue = error.localizedDescription }
        }
    }
}

private struct ReviewRatings: View {
    let intervals: [String: Double]
    let rate: (Int) -> Void
    @Environment(\.dynamicTypeSize) private var type
    private let choices = [
        ("Again", StudyStyle.adaptive(0xFBE5DD, 0x512F2A), StudyStyle.adaptive(0x8C351B, 0xFFCAB6)),
        ("Hard", StudyStyle.adaptive(0xF8EDCD, 0x4B3C21), StudyStyle.adaptive(0x795006, 0xFFDD91)),
        ("Good", StudyStyle.mint, StudyStyle.accent),
        ("Easy", StudyStyle.adaptive(0xE2EDF9, 0x213B55), StudyStyle.adaptive(0x234E80, 0xBADAFE))
    ]
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("How did you do?").font(.title3.bold()).foregroundStyle(StudyStyle.ink)
                .accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12),
                                     count: type.isAccessibilitySize ? 1 : 2), spacing: 12) {
                ForEach(choices.indices, id: \.self) { index in
                    let choice = choices[index]
                    Button { rate(index + 1) } label: {
                        VStack(spacing: 4) {
                            Text(choice.0).font(.headline)
                            if let ms = intervals[String(index + 1)] {
                                Text(Duration.seconds(ms / 1000).formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .wide, maximumUnitCount: 1)))
                                    .font(.subheadline)
                            }
                        }.frame(maxWidth: .infinity, minHeight: 52).padding(.vertical, 10)
                            .foregroundStyle(choice.2).background(choice.1, in: RoundedRectangle(cornerRadius: 16))
                    }.buttonStyle(.plain)
                }
            }
        }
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
                if working { ProgressView("Contacting Learning Harness…") }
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
    let review: (CardLibrary.Deck) -> Void
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.horizontalSizeClass) private var width
    @State private var expanded = Set<String>()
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
        VStack(spacing: 0) {
            if library?.decks.isEmpty != true || !search.isEmpty {
                StudySearch(prompt: "Search cards", text: $search)
                    .padding(.horizontal, width == .regular ? 28 : 19).padding(.bottom, 14)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if let issue {
                        Text(issue).foregroundStyle(.red)
                        Button("Refresh library") { Task { await run() } }.frame(minHeight: 44)
                    }
                    if let library {
                        if search.isEmpty { overview(library) }
                        if let batch = library.batch { generation(batch) }
                        let filtered = library.decks.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || !matches($0).isEmpty }
                        if filtered.isEmpty && !search.isEmpty { ContentUnavailableView.search(text: search) }
                        else if !filtered.isEmpty {
                            Text(search.isEmpty ? "Decks" : "Results").font(.title2.bold()).foregroundStyle(StudyStyle.ink)
                                .accessibilityAddTraits(.isHeader).padding(.top, 14).padding(.bottom, 7)
                            ForEach(filtered) { deck in
                                deckRow(deck)
                                if expanded.contains(deck.id) || !search.isEmpty { rows(deck) }
                                Divider()
                            }
                        }
                    } else if loading { ProgressView().frame(maxWidth: .infinity) }
                }
                .frame(maxWidth: 920).padding(.horizontal, width == .regular ? 28 : 19)
                .padding(.bottom, 24).frame(maxWidth: .infinity)
            }.scrollDismissesKeyboard(.interactively)
        }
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

    private func overview(_ library: CardLibrary) -> some View {
        let due = library.decks.reduce(0) { $0 + $1.due }
        let empty = library.decks.isEmpty
        let headline = empty ? "Your first deck" : due == 0 ? "All caught up" : due == 1 ? "1 card due" : "\(due) cards due"
        return VStack(spacing: 9) {
            StudyBanner(cards: true) {
                VStack(alignment: .leading, spacing: 13) {
                    Image(systemName: "sparkle").foregroundStyle(Color(red: 1, green: 0.81, blue: 0.48)).accessibilityHidden(true)
                    Text(headline)
                        .font(.system(width == .regular ? .largeTitle : .title, design: .serif, weight: .bold))
                        .accessibilityAddTraits(.isHeader)
                    if empty {
                        Text("Create a deck to start saving questions.").font(.subheadline)
                        Button { edit(nil) } label: { BannerAction(text: "New deck", icon: "plus") }
                            .buttonStyle(.plain)
                    } else {
                        NavigationLink(value: "review") {
                            BannerAction(text: due == 0 ? "Next review" : "Review all decks",
                                         icon: due == 0 ? "calendar" : "play.fill")
                        }.buttonStyle(.plain)
                    }
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack { creationActions(library, inline: true) }
                VStack(alignment: .leading, spacing: 0) { creationActions(library, inline: false) }
            }.font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading)
            Divider()
        }
    }

    @ViewBuilder private func creationActions(_ library: CardLibrary, inline: Bool) -> some View {
        Button { generating = true } label: { Label("Generate flashcards", systemImage: "sparkles") }
            .disabled(loading || library.batch?.active == true)
            .fixedSize(horizontal: inline, vertical: true).frame(minHeight: 44)
        if inline { Spacer(minLength: 4) }
        if !library.decks.isEmpty {
            Button { edit(nil) } label: { Label("New deck", systemImage: "folder.badge.plus") }
                .fixedSize(horizontal: inline, vertical: true).frame(minHeight: 44)
        }
    }

    private func generation(_ batch: CardLibrary.Batch) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(batch.title).font(.headline)
            if let name = batch.name { Text(name) }
            if batch.active { ProgressView(value: Double(batch.completed), total: Double(batch.total)) }
            Text(batch.summary).font(.subheadline).foregroundStyle(StudyStyle.secondary)
            if batch.hasError == true { Text("Check Flashcards in the desktop app to finish saving results.").foregroundStyle(.red) }
            if batch.status == "running" {
                Button("Cancel generation", role: .destructive) { Task { await run(cancel: batch.id) } }.disabled(loading)
            }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(StudyStyle.wash, in: RoundedRectangle(cornerRadius: 16)).padding(.top, 12)
    }

    private func deckRow(_ deck: CardLibrary.Deck) -> some View {
        let open = expanded.contains(deck.id) || !search.isEmpty
        return HStack(spacing: 4) {
            Button {
                if !search.isEmpty { expanded.insert(deck.id); search = "" }
                else if open { expanded.remove(deck.id) }
                else { expanded.insert(deck.id) }
            } label: {
                HStack(spacing: 13) {
                    if !type.isAccessibilitySize { StudyStamp(cover: .subject(deck.name, id: deck.id)) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(deck.name).font(.headline).foregroundStyle(StudyStyle.ink)
                        Text(deck.cards.count == 1 ? "1 card" : "\(deck.cards.count) cards")
                            .font(.subheadline).foregroundStyle(StudyStyle.secondary)
                        if type.isAccessibilitySize { StudyBadge(text: "\(deck.due) due", active: deck.due > 0) }
                    }
                    Spacer(minLength: 0)
                    if !type.isAccessibilitySize { StudyBadge(text: "\(deck.due) due", active: deck.due > 0) }
                }.frame(minHeight: 56).contentShape(Rectangle())
            }
            .buttonStyle(.plain).multilineTextAlignment(.leading)
            .accessibilityValue(!search.isEmpty ? "Show all cards in deck" : open ? "Expanded" : "Collapsed")
            .accessibilityAction(named: "Review this deck") { review(deck) }
            .accessibilityAction(named: "Add card") { edit(deck.id) }
            Menu {
                Button { review(deck) } label: { Label("Review this deck", systemImage: "play") }
                Button { edit(deck.id) } label: { Label("Add card", systemImage: "plus") }
            } label: {
                Image(systemName: "ellipsis").font(.headline).frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel("Options for " + deck.name)
        }.padding(.vertical, 11)
    }

    private func blank(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func matches(_ deck: CardLibrary.Deck) -> [CardLibrary.Card] {
        if search.isEmpty || deck.name.localizedCaseInsensitiveContains(search) { return deck.cards }
        return deck.cards.filter { ($0.name + " " + $0.question + " " + $0.answer).localizedCaseInsensitiveContains(search) }
    }

    @ViewBuilder private func rows(_ deck: CardLibrary.Deck) -> some View {
        if deck.cards.isEmpty { Button("Add card") { edit(deck.id) }.frame(minHeight: 44) }
        ForEach(matches(deck)) { card in
            Button { edit(deck.id, card) } label: {
                VStack(alignment: .leading, spacing: 5) {
                    Text(card.name).font(.headline)
                    Text(card.question).lineLimit(3).foregroundStyle(StudyStyle.secondary)
                }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(14)
                    .background(StudyStyle.surface, in: RoundedRectangle(cornerRadius: 12))
                    .padding(.bottom, 8).multilineTextAlignment(.leading)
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
