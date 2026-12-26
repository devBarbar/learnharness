import SwiftUI

struct Conversation: View {
    let client: Client
    let id: String
    let openingGoal: String?
    let practice: Bool
    let canMove: Bool
    let editVersion: Int
    let edit: (SessionEdit) -> Void
    let reload: () async -> Void
    let openLesson: (String) -> Void
    @State private var showingProgress = false
    @State private var showCourse = false
    @State private var choosingTutor = false
    @StateObject private var audio = TutorAudio()
    @EnvironmentObject private var preferences: PreferenceSync
    private var autoRead: Bool { preferences.autoRead }
    @State private var passage: URL?
    @State private var demo: Session.Entry?
    private var german: Bool {
        guard let session, session.course != nil else { return false }
        return session.title.range(of: #"[äöüß]|\b(wie|welche|der|das|und|ist|bei|sind|warum|kann|durch|mit|für|über|von|ein)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }
    private var lastQuestion: String {
        let prompt = session?.items.last(where: { $0.role == "user" })?.text ?? ""
        return prompt.hasPrefix("Start this research lesson: ") ? String(prompt.dropFirst("Start this research lesson: ".count)) : prompt
    }
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var showingPlan = false
    @State private var showingSources = false
    @State private var writing = false
    @State private var keepsKeyboard = false
    @State private var changedPages = 0
    @State private var planFailed = false
    @State private var planReport: Session.Plan.Readiness?
    @State private var planReportFailed = false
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

    @ViewBuilder private func transcript(_ s: Session) -> some View {
        let answer = s.course != nil && s.items.last?.role == "assistant" ? s.items.last?.text ?? "" : ""
        let legacy = answer.hasPrefix("Evidence gap. I couldn't verify an answer")
        let retry = s.readOnly != true && (legacy || answer.hasSuffix("with the same papers.") || answer.hasSuffix("mit denselben Quellen erneut."))
        let explanation = german ? "Deine Antwort ist gespeichert. Wir können hier weitermachen." : "Your answer is saved. We can continue from here."
        let entries = retry ? Array(s.items.dropLast()) + [Session.Entry(role: "assistant", text: explanation)] : s.items
        let visible = s.course != nil && s.readOnly != true && s.plan != nil ? entries.filter { $0.role != "plan" } : entries
        Prose(entries: visible, onListen: { key in
            guard !composing else { return }
            audio.listen(key, client: client, id: id)
        }, onDemo: { id in
            typing = false
            demo = visible.first { $0.demo?.id == id }
        }) { url in
            if let binding = s.course, url.path.hasPrefix("/api/research/" + binding.courseId + "/papers/"),
               s.items.contains(where: { $0.role == "assistant" && $0.text.contains("](" + url.path + "?" + (url.query ?? "") + ")") }) {
                passage = url
            }
        }
        if s.readOnly != true && !s.busy && s.question == nil && s.problem == nil {
            if retry && !lastQuestion.isEmpty {
                Button(german ? "Mit meiner Antwort weiter" : "Continue from my answer") {
                    submit("resume-lesson")
                }.buttonStyle(.bordered)
            } else if answer.localizedCaseInsensitiveContains("evidence gap") || answer.localizedCaseInsensitiveContains("Forschungslücke") {
                Button(german ? "Diese Frage recherchieren" : "Research this question") { typing = false; showCourse = true }.buttonStyle(.bordered)
            }
        }
    }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let s = session {
                        if let course = s.course {
                            Text(s.title).font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
                            if s.readOnly != true, let plan = s.plan {
                                Button {
                                    typing = false
                                    planFailed = false
                                    showingPlan = true
                                } label: {
                                    VStack(spacing: 6) {
                                        LessonContent(document: .plan(plan), compact: true)
                                            .frame(height: 208).allowsHitTesting(false)
                                        Label(german ? "Plan vergrößern" : "Expand plan", systemImage: "arrow.up.left.and.arrow.down.right")
                                            .font(.subheadline)
                                    }.padding(.vertical, 10).frame(maxWidth: .infinity)
                                        .background(.quaternary, in: RoundedRectangle(cornerRadius: 18))
                                }.buttonStyle(.plain)
                            }
                            if !s.items.isEmpty {
                                CourseReferences(client: client, courseId: course.courseId, entries: s.items)
                            }
                        }
                        if s.course == nil && s.items.isEmpty && !s.busy && s.question == nil && s.problem == nil && s.reasoning == nil {
                            ContentUnavailableView(practice ? "What would you like to practice?" : "Send your goal to start the session",
                                                   systemImage: practice ? "pencil" : "book")
                        }
                        if !s.items.isEmpty {
                            transcript(s)
                        }
                        if s.failed {
                            Text(s.failureReason == "claude-sign-in"
                                ? "Claude Code is signed out. Sign in on the computer running Learning Harness, then try again."
                                : "The tutor stopped early. Check the desktop for details and try again.")
                                .foregroundStyle(.orange)
                        }
                        if s.readOnly == true {
                            Label(german ? "Kursverlauf · Nur lesen" : "Course history · Read only", systemImage: "clock")
                        } else if s.busy { ProgressView("Tutor is working…") }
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
                if session?.course != nil && session?.items.contains(where: { $0.role == "user" }) == false { return }
                DispatchQueue.main.async { reader.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: session?.revision) { _, _ in
                if session?.course != nil && session?.items.contains(where: { $0.role == "user" }) == false { return }
                DispatchQueue.main.async { reader.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: typing) { _, focused in
                if focused { withAnimation { reader.scrollTo("end", anchor: .bottom) } }
            }
            .refreshable { await refresh() }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 10) {
                    TutorAudioControls(audio: audio)
                    if !voicePreview.isEmpty { Label(voicePreview, systemImage: "waveform").font(.callout).lineLimit(3).truncationMode(.head) }
                    if text.utf16.count > 32000 { Text("Shorten the draft to 32,000 characters before sending.").foregroundStyle(.red) }
                    if let error = offline ?? issue {
                        Text(error).font(.callout).foregroundStyle(.red)
                    }
                    if session?.readOnly == true {
                        Button(german ? "Kurs fortsetzen" : "Continue course") { showCourse = true }
                    } else if let s = session, !s.desktopOnly && !s.busy {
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
        .navigationTitle(session?.course == nil ? (session?.title ?? "Session") : "").navigationBarTitleDisplayMode(.inline)
        .onChange(of: editVersion) { _, _ in Task { if !sending { await refresh() } } }
        .fullScreenCover(isPresented: $writing, onDismiss: {
            typing = keepsKeyboard
            Task { await refresh() }
        }) {
            Notebook(client: client, id: id, prompt: session?.question?.question ?? session?.problem?.statement,
                     label: session.map(draftLabel) ?? "", draft: $text, keepsKeyboard: $keepsKeyboard) { draft, count in
                changedPages = count
                if let draft { text += (text.isEmpty ? "" : "\n") + draft }
            }
        }
        .toolbar {
            if let session {
                ToolbarItem(placement: .principal) {
                    Menu {
                        Button { typing = false; choosingTutor = true } label: {
                            Label("Tutor model", systemImage: "cpu")
                            Text(session.tutorModel?.label ?? "Choose a model")
                        }.disabled(session.busy || sending || composing)
                        Toggle(isOn: Binding(get: { autoRead }, set: { preferences.save(client, ["autoRead": $0]) })) {
                            Label("Read new replies aloud", systemImage: "speaker.wave.2")
                            Text("Uses desktop speech settings. API charges may apply.")
                        }.disabled(preferences.saving)
                        if let issue = preferences.error { Text(issue).foregroundStyle(.red) }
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
                                Text(session.course == nil ? session.title : (german ? "Kurs" : "Course")).font(.headline).lineLimit(1).truncationMode(.tail)
                                Image(systemName: "chevron.down").font(.caption2.bold())
                            }
                            if session.course == nil, let folder = session.folder { FolderLabel(folder: folder) }
                        }.frame(minHeight: 44)
                    }.disabled(offline != nil || session.readOnly == true).accessibilityHint("Tutor model, audio and session options")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if session?.course != nil {
                    Button { typing = false; showCourse = true } label: {
                        Label(german ? "Kurs und Quellen" : "Course and papers", systemImage: "books.vertical")
                    }
                } else {
                    Button(action: openNotebook) { Label("Write", systemImage: "pencil.tip") }
                        .disabled(composing || sending || session == nil || offline != nil)
                }
            }
            if !practice, let session, session.course == nil, !session.items.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { typing = false; showingProgress = true } label: {
                        Label("Session progress", systemImage: "chart.bar")
                    }
                }
            }
            if session?.plan != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Plan") { typing = false; planFailed = false; showingPlan = true }
                }
            }
        }
        .fullScreenCover(isPresented: Binding(get: { demo != nil }, set: { if !$0 { demo = nil } })) {
            if let entry = demo, let page = entry.demo { DemoScreen(title: entry.text, demo: page) }
        }
        .sheet(isPresented: $showingProgress) {
            LessonProgressSheet(client: client, id: id, start: canStartCheckpoint ? startCheckpoint : nil)
        }
        .sheet(isPresented: $choosingTutor) {
            TutorModelPicker(client: client, chatID: id, draft: nil) { _ in await refresh() }
        }
        .onChange(of: autoRead) { _, enabled in if !enabled { audio.stop() } }
        .onChange(of: composing) { _, active in if active { audio.stop() } }
        .onDisappear { audio.stop() }
        .sheet(isPresented: $showingSources) {
            NavigationStack {
                List(session?.lessonSources ?? []) { SourceRow(source: $0) }
                    .navigationTitle("Session sources")
                    .toolbar { Button("Done") { showingSources = false } }
            }
        }
        .sheet(isPresented: Binding(get: { passage != nil }, set: { if !$0 { passage = nil } })) {
            if let passage, let binding = session?.course,
               let args = URLComponents(url: passage, resolvingAgainstBaseURL: false)?.queryItems,
               let v = Int(args.first(where: { $0.name == "v" })?.value ?? ""),
               let page = Int(args.first(where: { $0.name == "page" })?.value ?? "") {
                NavigationStack {
                    ResearchPassage(client: client, courseId: binding.courseId, paperId: passage.lastPathComponent, version: v, draft: nil, page: page)
                        .toolbar { Button(german ? "Fertig" : "Done") { self.passage = nil } }
                }
            }
        }
        .sheet(isPresented: $showCourse) {
            if let binding = session?.course {
                NavigationStack {
                    ResearchDetail(client: client, courseId: binding.courseId, inChat: session?.readOnly != true,
                                   initialQuestion: lastQuestion == session?.title ? "" : lastQuestion) { next in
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
                        LessonContent(document: .plan(livePlan(plan)), onStudy: studyWeakest, onError: { planFailed = true })
                            .task(id: session?.revision) { await readPlan(plan) }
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
            if q.kind != "ask" {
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

    // The keyboard moves along with the draft, so a running dictation goes on in the notebook.
    private func openNotebook() {
        keepsKeyboard = typing
        typing = false
        writing = true
    }

    private func draftLabel(_ s: Session) -> String {
        if let question = s.question { return question.mode == "text" ? "Your answer" : "Reasoning (optional)" }
        return s.problem != nil ? "Show your work" : german ? "Nachricht an deinen Tutor" : "Message your tutor"
    }

    private func composer(_ s: Session) -> some View {
        let options = s.question.map { $0.mode != "text" } ?? false
        return HStack(alignment: .bottom, spacing: 6) {
            DraftTools(draft: $text, working: $composing, preview: $voicePreview, issue: $issue,
                       write: s.course == nil ? openNotebook : nil)
            TextField(draftLabel(s), text: $text, axis: .vertical)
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
            if let previous = session, previous.revision != next.revision && !sending,
               !(next.course != nil && next.question != nil && previous.question?.id == next.question?.id) {
                changedPages = 0
                choices = []
                confidence = 50
                if !text.isEmpty { issue = "This lesson changed on another device. Check your draft before sending." }
            }
            if session == nil, next.items.isEmpty, next.question == nil, next.problem == nil, !next.busy, text.isEmpty, let starter = next.starter ?? openingGoal {
                text = starter
            }
            let changed = session != nil && next.metadata != session?.metadata
            audio.update(next, client: client, id: id, enabled: autoRead && !composing && next.readOnly != true)
            session = next
            offline = nil
            if changed { await reload() }
        } catch is Client.Unchanged {
            if sequence == request { offline = nil }
        } catch { if sequence == request && !Task.isCancelled { offline = error.localizedDescription } }
    }

    private func livePlan(_ plan: Session.Plan) -> Session.Plan {
        var result = plan
        if let planReport, planReport.topics.map(\.id) == plan.nodes.map(\.id),
           planReport.topics.map(\.title) == plan.nodes.map(\.title) {
            result.readiness = planReport
        }
        result.readinessFailed = planReportFailed
        result.canStudy = canStartCheckpoint && !planReportFailed && !writing && !practice && session?.course == nil
        return result
    }

    private func readPlan(_ plan: Session.Plan) async {
        guard !practice, session?.course == nil else { return }
        while !Task.isCancelled {
            do {
                let report = try await client.send(Session.Plan.Readiness.self, query: ["view": "readiness", "id": id])
                guard !Task.isCancelled else { return }
                planReport = report
                planReportFailed = report.topics.map(\.id) != plan.nodes.map(\.id) ||
                    report.topics.map(\.title) != plan.nodes.map(\.title)
            } catch {
                if !Task.isCancelled { planReportFailed = true }
            }
            try? await Task.sleep(for: .seconds(30))
        }
    }

    private func studyWeakest() {
        guard canStartCheckpoint, !writing, let plan = session?.plan, livePlan(plan).canStudy,
              livePlan(plan).readiness?.weakest != nil else { return }
        showingPlan = false
        text = "Help me study my weakest topic from the plan."
        submit("text")
    }

    private var canStartCheckpoint: Bool {
        guard let session else { return false }
        return !session.busy && !session.failed && !session.desktopOnly && session.question == nil && session.problem == nil &&
            !sending && !composing && offline == nil && text.isEmpty && changedPages == 0
    }

    private func startCheckpoint() {
        guard canStartCheckpoint else { return }
        showingProgress = false
        text = "Give me my next session checkpoint without hints."
        submit("text")
    }

    private func submit(_ action: String, skip: Bool = false) {
        guard let session, !sending, offline == nil else { return }
        typing = false
        sending = true
        request += 1
        issue = nil
        var payload: [String: Any] = [
            "action": action, "id": id, "revision": session.revision,
            "target": session.question?.id ?? session.problem?.id ?? "",
            "text": skip || action == "resume-lesson" ? "" : text, "values": skip ? [] : Array(choices),
            "confidence": confidence, "dontKnow": skip
        ]
        if let version = session.modelVersion { payload["modelVersion"] = version }
        Task {
            do {
                _ = try await client.send(Receipt.self, payload)
                if action == "thinking" || action == "answer" { changedPages = 0 }
                if action != "resume-lesson" { text = "" }
                choices = []
                confidence = 50
            } catch { issue = error.localizedDescription }
            await refresh()
            sending = false
        }
    }
}
