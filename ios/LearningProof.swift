import SwiftUI

/// The answer to "Is it working?". The server writes the verdict, so every device says the same.
/// The desktop shows it in components/progress/learning-proof.tsx.
struct LearningProof: View {
    let proof: StudyHistory.Proof
    let client: Client
    let reload: () async -> Void
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .footnote) private var scoreWidth = 52.0
    @State private var all = false
    @State private var adding = false
    @State private var removing: StudyHistory.Proof.Result?
    @State private var issue: String?

    var body: some View {
        VStack(spacing: 11) {
            Heading(title: proof.title, note: proof.note)
            if !proof.topics.isEmpty { VStack(spacing: 0) { topics }.padding(.horizontal, 4) }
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
        if type <= .xLarge {
            HStack(spacing: 8) {
                Text("Topic").frame(maxWidth: .infinity, alignment: .leading)
                Text("First try").frame(width: scoreWidth, alignment: .trailing)
                Text("Later").frame(width: scoreWidth, alignment: .trailing)
            }.font(.footnote.weight(.medium)).foregroundStyle(StudyStyle.secondary)
                .padding(.bottom, 8).accessibilityHidden(true)
        }
        ForEach(shown) { topic in
            Divider()
            Pair(topic: topic, width: scoreWidth, stacked: type > .xLarge)
        }
        if proof.topics.count > shown.count {
            Divider()
            Button("Show all \(proof.topics.count) topics") {
                withAnimation(reduceMotion ? nil : .default) { all = true }
            }.frame(maxWidth: .infinity, minHeight: 48)
        }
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

/// A higher mark does not say whether the learner had help. Only the server
/// verdict can add "Solved alone". The dates and session are available on tap.
private struct Pair: View {
    let topic: StudyHistory.Proof.Topic
    let width: CGFloat
    let stacked: Bool
    @State private var expanded = false

    var body: some View {
        let later = topic.later
        let alone = later?.alone == true
        let score = later.map { "\($0.score)%" } ?? "—"
        let subtitle = alone ? "Solved alone" : later == nil ? "No later check yet" : nil
        Button { expanded.toggle() } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    if !stacked {
                        let sessionID = topic.id.split(separator: "/", maxSplits: 1).first.map(String.init) ?? topic.id
                        StudyStamp(cover: .subject(topic.session, id: sessionID), size: 36)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(topic.title).font(.subheadline.weight(.semibold))
                        if let subtitle {
                            Text(subtitle).font(.caption.weight(.medium))
                                .foregroundStyle(alone ? StudyStyle.accent : StudyStyle.secondary)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    if !stacked {
                        Text("\(topic.first.score)%").frame(width: width, alignment: .trailing)
                        Text(score).fontWeight(.semibold).foregroundStyle(alone ? StudyStyle.accent : StudyStyle.ink)
                            .frame(width: width, alignment: .trailing)
                    }
                }
                if stacked {
                    LabeledContent("First try", value: "\(topic.first.score)%")
                    LabeledContent("Later", value: score)
                }
                if expanded {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(topic.session).bold()
                        Text("First try · \(day(topic.first.at))")
                        if let later {
                            Text("\(counted(later.days, "day")) later · \(day(later.at))")
                            if !alone { Text("Not marked as solved alone.") }
                        }
                    }.font(.subheadline).foregroundStyle(StudyStyle.secondary)
                }
            }.font(.subheadline).monospacedDigit().foregroundStyle(StudyStyle.ink)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 11).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(topic.title), \(topic.session), first try \(topic.first.score)% on \(day(topic.first.at))")
        .accessibilityValue(later.map { "\(counted($0.days, "day")) later, \($0.score)% on \(day($0.at)), " + ($0.alone ? "Solved alone" : "Not marked as solved alone") } ?? "No later check yet")
        .accessibilityHint(expanded ? "Hide details" : "Show details")
    }

    private func day(_ ms: Double) -> String {
        Date(timeIntervalSince1970: ms / 1000).formatted(date: .abbreviated, time: .omitted)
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
