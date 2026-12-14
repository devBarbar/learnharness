import SwiftUI

struct Flashcards: View {
    let client: Client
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
                        Prose(card.question).font(.title2.weight(.medium))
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
            }.disabled(working).padding(24).frame(maxWidth: 650)
        }.navigationTitle("Flashcards")
            .task { if review == nil { await run("next-review") } }
    }

    private func run(_ action: String, _ rating: Int = 0) async {
        guard !working else { return }
        working = true
        defer { working = false }
        let payload: [String: Any] = ["action": action, "ticketId": review?.ticket?.id ?? "", "rating": rating]
        do {
            issue = nil
            if action == "reveal-review" {
                reveal = try await client.send(Reveal.self, payload)
            } else {
                if action == "rate-review" { _ = try await client.send(Receipt.self, payload) }
                review = try await client.send(Review.self, ["action": "next-review"])
                reveal = nil
            }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }
}
