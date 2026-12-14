import SwiftUI

struct Conversation: View {
    let client: Client
    let id: String
    let practice: Bool
    @Environment(\.scenePhase) private var phase
    @State private var session: Session?
    @State private var text = ""
    @State private var choices: Set<String> = []
    @State private var confidence = 50
    @State private var sending = false
    @State private var issue: String?
    @State private var offline: String?
    @State private var request = 0
    @FocusState private var typing: Bool

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    if let s = session {
                        if s.items.isEmpty && !s.busy && s.question == nil && s.problem == nil {
                            ContentUnavailableView(practice ? "What would you like to practice?" : "What would you like to learn?",
                                                   systemImage: practice ? "pencil" : "book")
                        }
                        ForEach(s.items.indices, id: \.self) { i in
                            let item = s.items[i]
                            if item.role == "user" {
                                Prose(item.text).padding(14).background(.teal.opacity(0.13), in: RoundedRectangle(cornerRadius: 18))
                                    .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 32)
                            } else {
                                VStack(alignment: .leading, spacing: 6) {
                                    if item.role != "assistant" {
                                        Text(item.role.capitalized).font(.caption.bold()).foregroundStyle(.teal)
                                    }
                                    Prose(item.text)
                                }
                            }
                        }
                        if s.failed { Text("The tutor stopped early. Check the desktop for details.").foregroundStyle(.orange) }
                        if s.busy { ProgressView("Tutor is working…") }
                        else if s.desktopOnly { Label("Continue this plugin activity on the desktop.", systemImage: "desktopcomputer") }
                        else {
                            if let p = s.problem {
                                Text("Practice problem").font(.headline).foregroundStyle(.teal)
                                Prose(p.statement)
                            }
                            if let q = s.question { prompt(q) }
                            else if practice && s.problem == nil && !s.items.isEmpty {
                                Button("Next problem") { submit("next") }.buttonStyle(.bordered)
                            }
                        }
                    } else if offline == nil { ProgressView("Loading lesson…") }
                    Color.clear.frame(height: 1).id("end")
                }
                .disabled(sending)
                .frame(maxWidth: 700, alignment: .leading).padding()
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: session?.revision) { _, _ in
                DispatchQueue.main.async { reader.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: typing) { _, focused in
                if focused { withAnimation { reader.scrollTo("end", anchor: .bottom) } }
            }
            .refreshable { await refresh() }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 10) {
                    if let error = offline ?? issue {
                        Text(error).font(.callout).foregroundStyle(.red)
                    }
                    if let s = session, !s.desktopOnly && !s.busy {
                        composer(s)
                    }
                }.padding(.horizontal).padding(.vertical, 10).background(.bar)
            }
        }
        .navigationTitle(session?.title ?? "Session").navigationBarTitleDisplayMode(.inline)
        .task(id: phase) {
            while phase == .active && !Task.isCancelled {
                if !sending { await refresh() }
                try? await Task.sleep(for: .seconds(session?.busy == true ? 2 : 5))
            }
        }
    }

    private func prompt(_ q: Session.Question) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if let context = q.context { Prose(context) }
            Prose(q.question).font(.headline)
            let multi = q.mode == "multi-select"
            if multi { Text("Select all that apply").font(.caption).foregroundStyle(.secondary) }
            ForEach(q.options, id: \.value) { option in
                let selected = choices.contains(option.value)
                Button {
                    if selected { choices.remove(option.value) }
                    else if multi { choices.insert(option.value) }
                    else { choices = [option.value] }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Image(systemName: selected ? "checkmark.circle.fill" : multi ? "square" : "circle")
                            .foregroundStyle(.teal)
                        VStack(alignment: .leading) {
                            Text(Prose.render(option.label))
                            if let info = option.description { Text(info).font(.callout).foregroundStyle(.secondary) }
                        }
                        Spacer(minLength: 0)
                    }.padding().background(selected ? Color.teal.opacity(0.15) : Color.secondary.opacity(0.08),
                                           in: RoundedRectangle(cornerRadius: 14))
                }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
            }
            if q.kind == "quiz" {
                Text("Confidence").font(.caption.bold())
                Picker("Confidence", selection: $confidence) {
                    ForEach([0, 30, 50, 70, 90, 100], id: \.self) { n in Text("\(n)%").tag(n) }
                }.pickerStyle(.segmented)
            }
            if q.kind != "ask" {
                Button("I don’t know") { submit("answer", skip: true) }
            }
        }
    }

    private func composer(_ s: Session) -> some View {
        let options = s.question.map { $0.mode != "text" } ?? false
        let label = options ? "Reasoning (optional)" : s.question != nil ? "Your answer" : s.problem != nil ? "Show your work" : "Message your tutor"
        return HStack(alignment: .bottom, spacing: 12) {
            TextField(label, text: $text, axis: .vertical)
                .lineLimit(1...6).focused($typing).textFieldStyle(.roundedBorder)
            Button {
                submit(s.question != nil ? "answer" : s.problem != nil ? "thinking" : "text")
            } label: {
                if sending { ProgressView() }
                else { Image(systemName: "arrow.up.circle.fill").font(.largeTitle) }
            }.accessibilityLabel("Send")
                .disabled(options ? choices.isEmpty : text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }.disabled(sending || offline != nil)
    }

    private func refresh() async {
        request += 1
        let sequence = request
        do {
            let next = try await client.session(id, previous: session)
            guard sequence == request, !Task.isCancelled else { return }
            if let previous = session, previous.revision != next.revision && !sending {
                choices = []
                confidence = 50
                if !text.isEmpty { issue = "This lesson changed on another device. Check your draft before sending." }
            }
            session = next
            offline = nil
        } catch is Client.Unchanged {
            if sequence == request { offline = nil }
        } catch { if sequence == request && !Task.isCancelled { offline = error.localizedDescription } }
    }

    private func submit(_ action: String, skip: Bool = false) {
        guard let session, !sending, offline == nil else { return }
        typing = false
        sending = true
        request += 1
        issue = nil
        let payload: [String: Any] = [
            "action": action, "id": id, "revision": session.revision,
            "target": session.question?.id ?? session.problem?.id ?? "",
            "text": skip ? "" : text, "values": skip ? [] : Array(choices),
            "confidence": confidence, "dontKnow": skip
        ]
        Task {
            do {
                _ = try await client.send(Receipt.self, payload)
                text = ""
                choices = []
                confidence = 50
            } catch { issue = error.localizedDescription }
            await refresh()
            sending = false
        }
    }
}
