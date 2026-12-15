import SwiftUI

struct Flashcards: View {
    let client: Client
    var deckId: String? = nil
    @State private var review: Review?
    @State private var reveal: Reveal?
    @State private var working = false
    @State private var issue: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if let issue {
                    Text(issue).foregroundStyle(.red)
                    Button("Refresh review") { Task { await run("next-review") } }
                } else if let review {
                    if let card = review.ticket {
                        Text("\(review.remaining) remaining").font(.subheadline.bold()).foregroundStyle(.teal)
                        Prose(card.question, role: "card")
                        Divider()
                        if let reveal {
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
    }

    private func run(_ action: String, _ rating: Int = 0) async {
        guard !working else { return }
        working = true
        defer { working = false }
        var payload: [String: Any] = ["action": action, "ticketId": review?.ticket?.id ?? "", "rating": rating]
        do {
            if let deckId { payload["deckId"] = deckId }
            issue = nil
            if action == "reveal-review" {
                reveal = try await client.send(Reveal.self, payload)
            } else {
                if action == "rate-review" { _ = try await client.send(Receipt.self, payload) }
                var next: [String: Any] = ["action": "next-review"]
                if let deckId { next["deckId"] = deckId }
                review = try await client.send(Review.self, next)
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
    let decks: [Deck]
}

struct Decks: View {
    let client: Client
    let active: Bool
    @State private var library: CardLibrary?
    @State private var issue: String?
    @State private var loading = false
    @State private var editing = false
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
                            DisclosureGroup("\(deck.cards.count) cards") { rows(deck) }
                        } else { rows(deck) }
                    } header: { Text("\(deck.name) · \(deck.due) due") }
                }
            } else if loading { ProgressView() }
        }
        .searchable(text: $search, prompt: "Search cards")
        .refreshable { await run() }
        .task(id: active) { if active { await run() } }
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

    private func run(save: Bool = false) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            var payload: [String: Any] = ["action": "card-library"]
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
