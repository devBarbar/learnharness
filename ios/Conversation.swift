import SwiftUI

struct Conversation: View {
    let client: Client
    let id: String
    let practice: Bool
    let canMove: Bool
    let editVersion: Int
    let edit: (SessionEdit) -> Void
    let reload: () async -> Void
    let openLesson: (String) -> Void
    @State private var showCourse = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var showingPlan = false
    @State private var showingSources = false
    @State private var writing = false
    @State private var changedPages = 0
    @State private var planFailed = false
    @State private var session: Session?
    @State private var text = ""
    @State private var choices: Set<String> = []
    @State private var confidence = 50
    @State private var sending = false
    @State private var composing = false
    @State private var voicePreview = ""
    @State private var confirmingSkip = false
    @State private var issue: String?
    @State private var offline: String?
    @State private var request = 0
    @FocusState private var typing: Bool

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let s = session {
                        if let course = s.course {
                            Button { typing = false; showCourse = true } label: {
                                Label("Course and papers", systemImage: "books.vertical")
                            }.buttonStyle(.bordered)
                            if !s.items.isEmpty {
                                CourseReferences(client: client, courseId: course.courseId, entries: s.items)
                            }
                        }
                        if s.items.isEmpty && !s.busy && s.question == nil && s.problem == nil && s.reasoning == nil {
                            ContentUnavailableView(practice ? "What would you like to practice?" : "What would you like to learn?",
                                                   systemImage: practice ? "pencil" : "book")
                        }
                        if !s.items.isEmpty {
                            Prose(entries: s.items)
                            if s.course != nil && s.items.last?.text.localizedCaseInsensitiveContains("evidence gap") == true {
                                Button("Research this question") { typing = false; showCourse = true }.buttonStyle(.bordered)
                            }
                        }
                        if s.failed { Text("The tutor stopped early. Check the desktop for details.").foregroundStyle(.orange) }
                        if s.busy { ProgressView("Tutor is working…") }
                        else if s.desktopOnly { Label("Continue this plugin activity on the desktop.", systemImage: "desktopcomputer") }
                        else {
                            if let p = s.problem {
                                Label("Practice problem", systemImage: "pencil.and.outline").font(.headline).foregroundStyle(.teal)
                                Prose(p.statement)
                                if s.reasoning == "active" {
                                    Button("Skip until tomorrow") {
                                        if text.isEmpty && changedPages == 0 { submit("skip-reasoning") }
                                        else { confirmingSkip = true }
                                    }
                                    .disabled(offline != nil)
                                    .confirmationDialog("Skip this review? Your draft will be cleared. Saved notebook pages will stay in this session.", isPresented: $confirmingSkip, titleVisibility: .visible) {
                                        Button("Skip without sending", role: .destructive) { submit("skip-reasoning", skip: true) }
                                        Button("Cancel", role: .cancel) {}
                                    }
                                }
                            }
                            if let q = s.question { prompt(q).padding(16).background(Color.teal.opacity(0.055), in: RoundedRectangle(cornerRadius: 22)) }
                            else if let outcome = s.reasoning, s.problem == nil {
                                Text(outcome == "independent" ? "Solved independently" :
                                     outcome == "skipped" ? "Skipped · no credit" :
                                     outcome == "assisted" ? "Scheduled for another attempt" :
                                     outcome == "blocked" ? "Start a fresh attempt from the library." : "Resume from the library to try again.")
                                    .font(.subheadline).foregroundStyle(.secondary)
                                Button("Back to reviews") { dismiss() }.buttonStyle(.bordered)
                            }
                            else if practice && s.problem == nil && !s.items.isEmpty {
                                Button("Next problem") { submit("next") }.buttonStyle(.bordered)
                            }
                        }
                    } else if offline == nil { ProgressView("Loading lesson…") }
                    Color.clear.frame(height: 1).id("end")
                }
                .disabled(sending || composing)
                .frame(maxWidth: 760, alignment: .leading).padding()
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .onPreferenceChange(ContentHeight.self) { _ in
                DispatchQueue.main.async { reader.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: session?.revision) { _, _ in
                DispatchQueue.main.async { reader.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: typing) { _, focused in
                if focused { withAnimation { reader.scrollTo("end", anchor: .bottom) } }
            }
            .refreshable { await refresh() }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 10) {
                    if !voicePreview.isEmpty { Label(voicePreview, systemImage: "waveform").font(.callout).lineLimit(3).truncationMode(.head) }
                    if text.utf16.count > 32000 { Text("Shorten the draft to 32,000 characters before sending.").foregroundStyle(.red) }
                    if let error = offline ?? issue {
                        Text(error).font(.callout).foregroundStyle(.red)
                    }
                    if let s = session, !s.desktopOnly && !s.busy {
                        if changedPages > 0 && s.course == nil && (s.question != nil || s.problem != nil) {
                            Label(changedPages == 1 ? "1 notebook page will go with your answer" :
                                  "\(changedPages) notebook pages will go with your answer", systemImage: "paperclip")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        composer(s)
                    }
                }.frame(maxWidth: 800).padding(.horizontal).padding(.vertical, 10).frame(maxWidth: .infinity).background(.bar)
            }
        }
        .navigationTitle(session?.title ?? "Session").navigationBarTitleDisplayMode(.inline)
        .onChange(of: editVersion) { _, _ in Task { if !sending { await refresh() } } }
        .fullScreenCover(isPresented: $writing, onDismiss: { Task { await refresh() } }) {
            Notebook(client: client, id: id, prompt: session?.question?.question ?? session?.problem?.statement) { draft, count in
                changedPages = count
                if let draft { text += (text.isEmpty ? "" : "\n") + draft }
            }
        }
        .toolbar {
            if let session {
                ToolbarItem(placement: .principal) {
                    Menu {
                        if let sources = session.lessonSources, !sources.isEmpty {
                            Button { typing = false; showingSources = true } label: {
                                Label("Session sources (\(sources.count))", systemImage: "paperclip")
                            }
                        }
                        SessionActions(id: id, title: session.title, folderId: session.folder?.id, canMove: canMove) {
                            typing = false
                            edit($0)
                        }
                    } label: {
                        VStack(spacing: 1) {
                            HStack(spacing: 4) {
                                Text(session.title).font(.headline).lineLimit(1)
                                Image(systemName: "chevron.down").font(.caption2.bold())
                            }
                            if let folder = session.folder { FolderLabel(folder: folder) }
                        }.frame(minHeight: 44)
                    }.disabled(offline != nil).accessibilityHint("Rename or move this session")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { typing = false; writing = true } label: { Label("Write", systemImage: "pencil.tip") }
                    .disabled(composing || sending || session == nil || offline != nil)
            }
            if session?.plan != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Plan") { typing = false; planFailed = false; showingPlan = true }
                }
            }
        }
        .sheet(isPresented: $showingSources) {
            NavigationStack {
                List(session?.lessonSources ?? []) { SourceRow(source: $0) }
                    .navigationTitle("Session sources")
                    .toolbar { Button("Done") { showingSources = false } }
            }
        }
        .sheet(isPresented: $showCourse) {
            if let binding = session?.course {
                NavigationStack {
                    ResearchDetail(client: client, courseId: binding.courseId, lessonId: binding.lessonId,
                                   initialQuestion: session?.items.last(where: { $0.role == "user" })?.text ?? "") { next in
                        showCourse = false
                        openLesson(next)
                    }
                    .toolbar { Button("Done") { showCourse = false } }
                }
            }
        }
        .fullScreenCover(isPresented: $showingPlan) {
            NavigationStack {
                Group {
                    if planFailed {
                        ContentUnavailableView("Couldn’t display the plan", systemImage: "exclamationmark.triangle")
                    } else if let plan = session?.plan {
                        LessonContent(document: .plan(plan), onError: { planFailed = true })
                    } else {
                        ContentUnavailableView("No plan yet", systemImage: "point.3.connected.trianglepath.dotted")
                    }
                }
                .navigationTitle("The plan").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Done") { showingPlan = false } }
                .safeAreaInset(edge: .bottom) {
                    if offline != nil { Text("Offline · Showing saved progress").font(.caption) }
                }
            }.task(id: phase) { await pollSession(inPlan: true) }
        }
        .task(id: phase) {
            await pollSession(inPlan: false)
        }
    }

    // A full-screen presentation can suspend the underlying conversation's task.
    private func pollSession(inPlan: Bool) async {
        while phase == .active && !Task.isCancelled {
            if showingPlan == inPlan && !sending { await refresh() }
            try? await Task.sleep(for: .seconds(session?.busy == true ? 2 : 5))
        }
    }

    private func prompt(_ q: Session.Question) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if let context = q.context { Prose(context) }
            Prose(q.question, role: "prompt")
            let multi = q.mode == "multi-select"
            if multi { Text("Select all that apply").font(.caption).foregroundStyle(.secondary) }
            ForEach(q.options, id: \.value) { option in
                let selected = choices.contains(option.value)
                Button {
                    if selected { choices.remove(option.value) }
                    else if multi { choices.insert(option.value) }
                    else { choices = [option.value] }
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: selected ? "checkmark.circle.fill" : multi ? "square" : "circle")
                            .foregroundStyle(.teal)
                        Prose(entries: [Session.Entry(role: "assistant", text: option.label)] +
                              (option.description.map { [Session.Entry(role: "detail", text: $0)] } ?? []))
                            .allowsHitTesting(false)
                            .accessibilityLabel([option.label, option.description].compactMap { $0 }.joined(separator: " "))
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
        return HStack(alignment: .bottom, spacing: 6) {
            DraftTools(draft: $text, working: $composing, preview: $voicePreview, issue: $issue) { typing = false; writing = true }
            if s.course != nil {
                Button { typing = false; showCourse = true } label: {
                    Label("Research this question", systemImage: "books.vertical").labelStyle(.iconOnly)
                }
            }
            TextField(label, text: $text, axis: .vertical)
                .lineLimit(1...6).disabled(composing).focused($typing).padding(.horizontal, 14).padding(.vertical, 11)
                .background(.background, in: RoundedRectangle(cornerRadius: 19))
                .overlay(RoundedRectangle(cornerRadius: 19).stroke(.quaternary))
            Button {
                submit(s.question != nil ? "answer" : s.problem != nil ? "thinking" : "text")
            } label: {
                if sending { ProgressView() }
                else { Image(systemName: "arrow.up.circle.fill").font(.largeTitle) }
            }.accessibilityLabel("Send")
                .frame(minWidth: 44, minHeight: 44)
                .disabled(offline != nil || composing || text.utf16.count > 32000 || (options ? choices.isEmpty : text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
        }.disabled(sending)
    }

    private func refresh() async {
        request += 1
        let sequence = request
        do {
            let next = try await client.session(id, previous: session)
            guard sequence == request, !Task.isCancelled else { return }
            if let previous = session, previous.revision != next.revision && !sending {
                changedPages = 0
                choices = []
                confidence = 50
                if !text.isEmpty { issue = "This lesson changed on another device. Check your draft before sending." }
            }
            if session == nil, next.items.isEmpty, next.question == nil, next.problem == nil, !next.busy, text.isEmpty, let starter = next.starter {
                text = starter
            }
            let changed = session != nil && next.metadata != session?.metadata
            session = next
            offline = nil
            if changed { await reload() }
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
                if action == "thinking" || action == "answer" { changedPages = 0 }
                text = ""
                choices = []
                confidence = 50
            } catch { issue = error.localizedDescription }
            await refresh()
            sending = false
        }
    }
}
