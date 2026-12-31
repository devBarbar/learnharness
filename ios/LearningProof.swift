import SwiftUI

/// The answer to "Is it working?". The server writes the verdict, so every device says the same.
/// The desktop shows it in components/progress/learning-proof.tsx.
struct LearningProof: View {
    let proof: StudyHistory.Proof
    let client: Client
    let reload: () async -> Void
    @State private var all = false
    @State private var adding = false
    @State private var removing: StudyHistory.Proof.Result?
    @State private var issue: String?

    var body: some View {
        VStack(spacing: 11) {
            Heading(title: proof.title, note: proof.note)
            if !proof.topics.isEmpty { Panel { topics } }
            Panel(inset: 4) {
                // Two sessions can share a name.
                ForEach(Array(proof.facts.enumerated()), id: \.offset) { index, fact in
                    if index > 0 { Divider() }
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(fact.label)
                            if let note = fact.note { Text(note).font(.subheadline).foregroundStyle(.secondary) }
                        }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        Text(fact.value).monospacedDigit().foregroundStyle(.secondary).multilineTextAlignment(.trailing)
                    }.padding(.vertical, 11).accessibilityElement(children: .combine)
                }
                Divider()
                DisclosureGroup("How this is measured") {
                    Text(proof.method).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).padding(.vertical, 8)
                }.tint(.secondary).padding(.vertical, 12)
            }
            results.padding(.top, 10)
        }
        .sheet(isPresented: $adding) { NewResult(client: client, saved: reload) }
        .confirmationDialog(removing.map { "Remove “\($0.name)”?" } ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { result in
            Button("Remove", role: .destructive) { Task { await remove(result) } }
        }
    }

    @ViewBuilder private var topics: some View {
        // Until there is a pair, the first tries alone show what is still to come.
        let pairs = proof.topics.filter { $0.later != nil }, shown = all ? proof.topics : Array((pairs.isEmpty ? proof.topics : pairs).prefix(6))
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) { legend }
            VStack(alignment: .leading, spacing: 4) { legend }
        }.font(.footnote).foregroundStyle(.secondary).padding(.bottom, 6).accessibilityHidden(true)
        ForEach(shown) { topic in
            if topic.id != shown.first?.id { Divider() }
            Pair(topic: topic)
        }
        if proof.topics.count > shown.count {
            Divider()
            Button("Show all \(proof.topics.count) topics") { withAnimation { all = true } }.frame(maxWidth: .infinity, minHeight: 48).padding(.bottom, -12)
        }
    }
    @ViewBuilder private var legend: some View {
        HStack(spacing: 6) { Circle().stroke(Color.skyHollow, lineWidth: 1.6).frame(width: 9, height: 9); Text("First try") }
        HStack(spacing: 6) { Circle().fill(Color.skyInk).frame(width: 10, height: 10); Text("A day or more later") }
        HStack(spacing: 6) { Circle().fill(Color.skyConfirmed).frame(width: 10, height: 10); Text("Solved alone") }
    }

    private var results: some View {
        VStack(alignment: .leading, spacing: 11) {
            Heading(title: "Real results", note: "An exam or mock that someone else graded is the best test of all this.")
            if !proof.results.isEmpty {
                Panel(inset: 4) {
                    ForEach(proof.results) { result in
                        if result.id != proof.results.first?.id { Divider() }
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(result.name)
                                if let day = SessionTargetPicker.formatter.date(from: result.date) {
                                    Text(day.formatted(date: .abbreviated, time: .omitted)).font(.subheadline).foregroundStyle(.secondary)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading)
                            Text(result.outcome).monospacedDigit().foregroundStyle(.secondary)
                            Button { removing = result } label: { Image(systemName: "trash").frame(minWidth: 44, minHeight: 44) }
                                .buttonStyle(.plain).foregroundStyle(.secondary).accessibilityLabel("Remove \(result.name)")
                        }.padding(.vertical, 4)
                    }
                }
            }
            if let issue { Text(issue).font(.subheadline).foregroundStyle(.red).padding(.horizontal, 4) }
            Button("Add a result") { issue = nil; adding = true }.buttonStyle(InkButton(filled: false))
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func remove(_ result: StudyHistory.Proof.Result) async {
        do {
            _ = try await client.send(Receipt.self, ["action": "remove-result", "id": result.id])
            issue = nil
            await reload()
        } catch { issue = error.localizedDescription }
    }
}

/// The first try as a ring, the latest later check as a dot, green when it was solved alone.
private struct Pair: View {
    let topic: StudyHistory.Proof.Topic
    var body: some View {
        let later = topic.later, tone: Color = later?.alone == true ? .skyConfirmed : .skyInk
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(topic.title).frame(maxWidth: .infinity, alignment: .leading)
                Text("\(topic.first.score)%" + (later.map { " → \($0.score)%" } ?? "")).monospacedDigit().fixedSize()
            }
            Canvas { context, size in
                let y = size.height / 2
                func x(_ score: Int) -> Double { 6 + Double(score) / 100 * (size.width - 12) }
                func line(_ from: Double, _ to: Double) -> Path { Path { $0.move(to: CGPoint(x: from, y: y)); $0.addLine(to: CGPoint(x: to, y: y)) } }
                func circle(_ x: Double, _ r: Double) -> Path { Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)) }
                let paper = Color(uiColor: .secondarySystemGroupedBackground)
                context.stroke(line(6, size.width - 6), with: .color(.skyHair))
                if let later { context.stroke(line(x(topic.first.score), x(later.score)), with: .color(tone), lineWidth: 2) }
                context.fill(circle(x(topic.first.score), 4.2), with: .color(paper))
                context.stroke(circle(x(topic.first.score), 4.2), with: .color(.skyHollow), lineWidth: 1.6)
                if let later {
                    context.fill(circle(x(later.score), 6), with: .color(paper))
                    context.fill(circle(x(later.score), 5), with: .color(tone))
                }
            }.frame(height: 16).accessibilityHidden(true)
            Text([topic.session, later.map { counted($0.days, "day") + " later" } ?? "No later check yet", later?.alone == true ? "solved alone" : ""]
                .filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
        }.fixedSize(horizontal: false, vertical: true).padding(.vertical, 10).accessibilityElement(children: .combine)
    }
}

private struct NewResult: View {
    let client: Client
    let saved: () async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var date = Date.now
    @State private var score = ""
    @State private var passed: Bool?
    @State private var saving = false
    @State private var issue: String?
    /// A German keypad writes 72,5.
    private var percent: Double? { Double(typed.replacingOccurrences(of: ",", with: ".")) }
    private var typed: String { score.trimmingCharacters(in: .whitespaces) }
    private var ready: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty && (typed.isEmpty ? passed != nil : percent.map { (0...100).contains($0) } == true)
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Name, such as Mock exam 1", text: $name)
                DatePicker("Date", selection: $date, displayedComponents: .date)
                LabeledContent("Score in %") { TextField("Optional", text: $score).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                Picker("Passed?", selection: $passed) {
                    Text("Not graded that way").tag(Bool?.none)
                    Text("Passed").tag(Bool?.some(true))
                    Text("Not passed").tag(Bool?.some(false))
                }
                if let issue { Text(issue).foregroundStyle(.red) }
            }
            .navigationTitle("Add a result").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await save() } }.disabled(!ready || saving) }
            }
        }.interactiveDismissDisabled(saving)
    }

    private func save() async {
        saving = true
        defer { saving = false }
        var body: [String: Any] = ["action": "add-result", "name": name.trimmingCharacters(in: .whitespaces), "date": SessionTargetPicker.formatter.string(from: date)]
        if let percent { body["percent"] = percent }
        if let passed { body["passed"] = passed }
        do {
            _ = try await client.send(Receipt.self, body)
            dismiss()
            await saved()
        } catch { issue = error.localizedDescription }
    }
}
