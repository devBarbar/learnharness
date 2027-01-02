import SwiftUI

struct Conversation: View {
    let client: Client
    let id: String
    /// Set when the learner just created this session. It starts without a second Send.
    let opening: Opening?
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
    @StateObject private var voice = VoiceDraft()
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
    @State private var planFailed = false
    @State private var planReport: Session.Plan.Readiness?
    @State private var planReportFailed = false
    @State private var session: Session?
    @State private var composer = Composer()
    /// Sent, but nobody knows yet whether it arrived.
    @State private var unconfirmed: (slot: String, draft: Draft, note: String)?
    @State private var sending = false
    /// Where the lesson scrolls to when something new appears.
    @State private var target = "end"
    @State private var arrivals = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var type
    @State private var paneWidth: CGFloat = 390
    private var wide: Bool { paneWidth >= 640 && !type.isAccessibilitySize }
    // Leave room for the grouped Plan and progress buttons, including their glass margins.
    private var titleWidth: CGFloat { max(100, paneWidth - (wide ? 410 : 210)) }
    @State private var composing = false
    @State private var confirmingSkip = false
    @State private var issue: String?
    @State private var offline: String?
    @State private var request = 0
    /// Picked here and still on its way to the Mac.
    @State private var pickedLanguage: String?
    @State private var picking: Task<Void, Never>?
    @FocusState private var typing: Bool

    @ViewBuilder private func transcript(_ s: Session) -> some View {
        let answer = s.course != nil && s.items.last?.role == "assistant" ? s.items.last?.text ?? "" : ""
        let legacy = answer.hasPrefix("Evidence gap. I couldn't verify an answer")
        let retry = s.readOnly != true && (legacy || answer.hasSuffix("with the same papers.") || answer.hasSuffix("mit denselben Quellen erneut."))
        let explanation = german ? "Deine Antwort ist gespeichert. Wir können hier weitermachen." : "Your answer is saved. We can continue from here."
        let entries = retry ? Array(s.items.dropLast()) + [Session.Entry(role: "assistant", text: explanation)] : s.items
        let visible = s.course != nil && s.readOnly != true && s.plan != nil ? entries.filter { $0.role != "plan" } : entries
        // The reply is a part of its own, so the lesson can scroll to where it begins.
        let split = visible.lastIndex { $0.role == "user" }.map { $0 + 1 } ?? 0
        if split > 0 { prose(Array(visible[..<split]), s) }
        if split < visible.count { prose(Array(visible[split...]), s).id("reply") }
        if s.readOnly != true && !s.busy && s.question == nil && s.problem == nil {
            if retry && !lastQuestion.isEmpty {
                Button(german ? "Mit meiner Antwort weiter" : "Continue from my answer") {
                    submit("resume-lesson")
                }.buttonStyle(.bordered).disabled(sending)
            } else if answer.localizedCaseInsensitiveContains("evidence gap") || answer.localizedCaseInsensitiveContains("Forschungslücke") {
                Button(german ? "Diese Frage recherchieren" : "Research this question") { typing = false; showCourse = true }.buttonStyle(.bordered)
            }
        }
    }

    private func prose(_ entries: [Session.Entry], _ s: Session) -> some View {
        Prose(entries: entries, onListen: { key in
            guard !composing, !voice.active else { return }
            audio.listen(key, client: client, id: id)
        }, onDemo: { id in
            typing = false
            demo = entries.first { $0.demo?.id == id }
        }) { url in
            if let binding = s.course, url.path.hasPrefix("/api/research/" + binding.courseId + "/papers/"),
               s.items.contains(where: { $0.role == "assistant" && $0.text.contains("](" + url.path + "?" + (url.query ?? "") + ")") }) {
                passage = url
            }
        }
    }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let s = session {
                        if let course = s.course {
                            Text(s.title).font(.system(.title2, design: .serif, weight: .bold)).foregroundStyle(StudyStyle.ink).fixedSize(horizontal: false, vertical: true)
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
                            FailedTurn(session: s, sending: sending || composing || offline != nil, changeTutor: {
                                typing = false
                                choosingTutor = true
                            }) { submit("retry") }
                        }
                        if s.readOnly == true {
                            Label(german ? "Kursverlauf · Nur lesen" : "Course history · Read only", systemImage: "clock")
                        } else if s.busy { ProgressView("Tutor is working…") }
                        else if s.desktopOnly { Label("Continue this plugin activity on the desktop.", systemImage: "desktopcomputer") }
                        else {
                            if let p = s.problem {
                                Label("Practice problem", systemImage: "pencil.and.outline").font(.headline).foregroundStyle(StudyStyle.accent)
                                Prose(p.statement)
                                if s.reasoning == "active" {
                                    Button("Skip until tomorrow") {
                                        if composer.draft.isEmpty && s.pages ?? 0 == 0 { submit("skip-reasoning", skip: true) }
                                        else { confirmingSkip = true }
                                    }
                                    .disabled(offline != nil || sending)
                                    .confirmationDialog("Skip this review? Your draft will be cleared. Saved notebook pages will stay in this session.", isPresented: $confirmingSkip, titleVisibility: .visible) {
                                        Button("Skip without sending", role: .destructive) { submit("skip-reasoning", skip: true) }
                                        Button("Cancel", role: .cancel) {}
                                    }
                                }
                            }
                            if let q = s.question {
                                QuestionForm(question: q, draft: $composer.draft) { submit("answer", skip: true) }
                                    .disabled(sending || composing)
                                    .padding(18).background(StudyStyle.wash, in: RoundedRectangle(cornerRadius: 22))
                            }
                            else if let outcome = s.reasoning, s.problem == nil {
                                Text(outcome == "independent" ? "Solved independently" :
                                     outcome == "skipped" ? "Skipped · no credit" :
                                     outcome == "assisted" ? "Scheduled for another attempt" :
                                     outcome == "blocked" ? "Start a fresh attempt from the library." : "Resume from the library to try again.")
                                    .font(.subheadline).foregroundStyle(.secondary)
                                Button("Back to reviews") { dismiss() }.buttonStyle(.bordered)
                            }
                            else if practice && s.problem == nil && !s.items.isEmpty {
                                Button("Next problem") { submit("next") }.buttonStyle(.bordered).disabled(sending)
                            }
                        }
                    } else if offline == nil { ProgressView("Loading lesson…") }
                    Color.clear.frame(height: 1).id("end")
                }
                .frame(maxWidth: 750, alignment: .leading).padding(.horizontal, wide ? 30 : 18).padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            // The bar centres a title without a limit under its own buttons.
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { paneWidth = $0 }
            // The iPad's keyboard has a key to hide it. Scrolling must not end a dictation there.
            .scrollDismissesKeyboard(UIDevice.current.userInterfaceIdiom == .pad ? .never : .interactively)
            .onPreferenceChange(ContentHeight.self) { _ in follow(reader) }
            .onChange(of: arrivals) { _, _ in follow(reader) }
            .onChange(of: typing) { _, focused in
                if focused { withAnimation(reduceMotion ? nil : .default) { reader.scrollTo("end", anchor: .bottom) } }
            }
            .refreshable { if !sending { await refresh() } }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 10) {
                    TutorAudioControls(audio: audio)
                    if !voice.partial.isEmpty { Label(voice.partial, systemImage: "waveform").font(.callout).lineLimit(3).truncationMode(.head) }
                    if composer.draft.text.utf16.count > 32000 { Text("Shorten the draft to 32,000 characters before sending.").foregroundStyle(.red) }
                    if let error = offline ?? issue ?? voice.error {
                        Text(error).font(.callout).foregroundStyle(.red)
                    }
                    if offline != nil, unconfirmed != nil {
                        Text("Your message is kept here. When you reconnect, the app checks whether it arrived.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    if session?.readOnly == true {
                        Button(german ? "Kurs fortsetzen" : "Continue course") { showCourse = true }
                    } else if let s = session, !s.desktopOnly {
                        if let pages = s.pages, pages > 0, s.course == nil, s.asked != nil {
                            Label(pages == 1 ? "1 notebook page will go with your answer" :
                                  "\(pages) notebook pages will go with your answer", systemImage: "paperclip")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        field(s)
                    }
                }.frame(maxWidth: 800).padding(.horizontal, 14).padding(.vertical, 8)
                    .frame(maxWidth: .infinity).background(StudyStyle.paper).overlay(alignment: .top) { Divider() }
            }
        }
        .background(StudyStyle.paper).toolbarBackground(StudyStyle.paper, for: .navigationBar)
        .navigationTitle(session?.course == nil ? (session?.title ?? "Session") : "").navigationBarTitleDisplayMode(.inline)
        .onChange(of: editVersion) { _, _ in Task { if !sending { await refresh() } } }
        .fullScreenCover(isPresented: $writing, onDismiss: {
            typing = keepsKeyboard
            Task { if !sending { await refresh() } }
        }) {
            Notebook(client: client, id: id, session: session, practice: practice, sending: sending, notice: offline ?? issue ?? voice.error,
                     label: session.map(draftLabel) ?? "", draft: $composer.draft, keepsKeyboard: $keepsKeyboard, voice: voice, dictate: dictate, language: language, speak: speak,
                     poll: { await poll(.notebook) }, send: { await send($0, skip: $1, saving: $2) }) { transcript in
                if let transcript { composer.draft.text += (composer.draft.text.isEmpty ? "" : "\n") + transcript }
            }.recordsStudyTime(client, "session", chat: id) { voice.active || audio.playing }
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
                        HStack(spacing: 8) {
                            if wide && paneWidth > 720 && session.course == nil {
                                StudyStamp(cover: .subject(session.title, id: id), size: 36)
                            }
                            VStack(alignment: .leading, spacing: 1) {
                                HStack(spacing: 4) {
                                    Text(session.course == nil ? session.title : (german ? "Kurs" : "Course"))
                                        .font(.system(.headline, design: .serif, weight: .bold)).lineLimit(1).truncationMode(.tail)
                                        .foregroundStyle(StudyStyle.ink)
                                    Image(systemName: "chevron.down").font(.caption2.bold())
                                }
                                if session.course == nil, let folder = session.folder { FolderLabel(folder: folder) }
                            }
                        }.frame(maxWidth: titleWidth, minHeight: 44)
                            .dynamicTypeSize(...DynamicTypeSize.xLarge)
                    }.disabled(offline != nil || session.readOnly == true).accessibilityHint("Tutor model, audio and session options")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if session?.course != nil {
                    Button { typing = false; showCourse = true } label: {
                        Label(german ? "Kurs und Quellen" : "Course and papers", systemImage: "books.vertical")
                    }
                } else if wide || session?.desktopOnly == true {
                    writeButton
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
            LessonProgressSheet(client: client, id: id, start: canStartCheck ? { check in Task { await startCheck(check) } } : nil)
        }
        .sheet(isPresented: $choosingTutor) {
            TutorModelPicker(client: client, chatID: id, draft: nil) { _ in await refresh() }
        }
        .onChange(of: autoRead) { _, enabled in if !enabled { audio.stop() } }
        .onChange(of: composing) { _, active in if active { audio.stop() } }
        .onChange(of: voice.active) { _, active in if active { audio.stop() } }
        .onChange(of: composer.draft) { _, _ in store() }
        .environment(\.typingDraft, typing)
        .onDisappear {
            audio.stop()
            guard surface == .lesson, demo == nil, voice.active else { return }
            var left = composer
            Task { [voice] in
                await voice.finished {
                    left.draft.hear($0)
                    Drafts.save(left.draft, id, left.slot)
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
            }.task(id: phase) { if phase == .active { await poll(.plan) } }
        }
        .task(id: phase) { if phase == .active { await poll(.lesson) } }
        .recordsStudyTime(client, "session", chat: id) { voice.active || audio.playing }
    }

    private enum Surface { case lesson, plan, notebook }
    private var surface: Surface { writing ? .notebook : showingPlan ? .plan : .lesson }

    // A full-screen presentation can suspend the underlying conversation's task.
    private func poll(_ from: Surface) async {
        while !Task.isCancelled {
            if surface == from && !sending { await refresh() }
            try? await Task.sleep(for: .seconds(session?.busy == true ? 2 : 5))
        }
    }

    private func follow(_ reader: ScrollViewProxy) {
        if session?.course != nil && session?.items.contains(where: { $0.role == "user" }) == false { return }
        DispatchQueue.main.async { reader.scrollTo(target, anchor: target == "end" ? .bottom : .top) }
    }

    private func dictate() {
        audio.stop()
        issue = nil
        let spoken = language
        let grant = session?.liveDictation == true ? { [client, id] in try await client.dictation(id, spoken) } : nil
        Task { await voice.start(live: grant) { composer.draft.hear($0) } }
    }

    /// Nothing if the device recognizes speech itself. It does that in its own language.
    private var language: String? { session?.liveDictation == true ? pickedLanguage ?? session?.dictationLanguage : nil }

    private func speak(_ next: String) {
        pickedLanguage = next
        issue = nil
        // One after the other, so the last tap also arrives last.
        picking = Task { [picking] in
            await picking?.value
            do {
                _ = try await client.send(Receipt.self, ["action": "set-dictation-language", "id": id, "language": next])
                if pickedLanguage == next { await refresh() }
            } catch { if pickedLanguage == next { issue = error.localizedDescription } }
            if pickedLanguage == next { pickedLanguage = nil }
        }
    }

    // The keyboard moves along with the draft, so a running dictation goes on in the notebook.
    private func openNotebook() {
        keepsKeyboard = typing
        typing = false
        writing = true
    }

    private func draftLabel(_ s: Session) -> String {
        if s.busy { return german ? "Für danach" : "For what comes next" }
        if let question = s.question { return question.mode == "text" ? "Your answer" : "Reasoning (optional)" }
        return s.problem != nil ? "Show your work" : german ? "Nachricht an deinen Tutor" : "Message your tutor"
    }

    // The field stays while an answer is on its way and while the tutor works. Taking it away would
    // close the keyboard and end a dictation. What is said meanwhile is the next draft.
    private func field(_ s: Session) -> some View {
        // Keep one TextField alive as the window changes width or the tutor replies.
        let layout = wide ? AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
                          : AnyLayout(VStackLayout(spacing: 3))
        return layout {
            TextField(draftLabel(s), text: $composer.draft.text, prompt: Text(draftLabel(s)).foregroundStyle(StudyStyle.secondary), axis: .vertical)
                .lineLimit(1...6).focused($typing).padding(.horizontal, 15).padding(.vertical, 12)
                .frame(minHeight: 46)
                .background(StudyStyle.surface, in: RoundedRectangle(cornerRadius: 18))
                .overlay {
                    RoundedRectangle(cornerRadius: 18).strokeBorder(StudyStyle.accent.opacity(typing ? 0.63 : 0.22))
                }
            HStack(spacing: 4) {
                DraftTools(draft: $composer.draft.text, working: $composing, issue: $issue,
                           write: s.course == nil ? openNotebook : nil)
                if !wide {
                    if s.course == nil { writeButton }
                    Spacer(minLength: 0)
                }
                if let language {
                    LanguageSwitch(language: language, choose: speak).disabled(voice.active)
                }
                MicButton(voice: voice, start: dictate).font(.title2)
                Button { submit(s.action) } label: {
                    Group {
                        if sending { ProgressView() }
                        else { Image(systemName: "arrow.up.circle.fill").font(.system(size: 36)) }
                    }.frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Send")
                    .disabled(offline != nil || composing || sending || !(s.accepts(composer.draft) || voice.active && !s.busy))
            }
        }
    }

    private var writeButton: some View {
        Button(action: openNotebook) {
            HStack(spacing: 6) {
                Image(systemName: "pencil.tip")
                Text("Write")
            }.font(.subheadline.weight(.semibold)).dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Write in notebook")
        .disabled(composing || session == nil || offline != nil)
    }

    private func keep(_ draft: Draft, _ slot: String) { Drafts.save(draft, id, slot) }
    private func store() { keep(composer.draft, composer.slot) }

    /// A kept draft, unless it reached the Mac after all.
    private func recall(_ slot: String, _ session: Session) -> Draft? {
        guard var draft = Drafts.load(id, slot) else { return nil }
        if session.received(draft) {
            keep(Draft(), slot)
            return nil
        }
        draft.sent = nil
        return draft
    }

    /// The Mac answers again. Either the message is in the lesson, or it goes back into the field.
    private func settle(_ session: Session) {
        guard let left = unconfirmed else { return }
        unconfirmed = nil
        if session.received(left.draft) {
            keep(Draft(), left.slot)
            issue = nil
        } else {
            composer.giveBack((left.slot, left.draft), keep: keep)
            issue = left.note
        }
    }

    private func refresh() async {
        request += 1
        let sequence = request
        do {
            let next = try await client.session(id, previous: session)
            guard sequence == request, !Task.isCancelled else { return }
            let first = session == nil
            var starts = false
            settle(next)
            if first, let words = recall(Composer.next, next) { composer.draft = words.followed(by: composer.draft) }
            let slot = composer.slot
            if composer.move(to: next.slot, aside: next.aside, stored: { recall($0, next) }, offered: next.question?.draft, keep: keep) {
                issue = "This lesson changed on another device. Check your draft before sending."
            }
            if composer.slot != slot { store() }
            if first, next.items.isEmpty, next.slot == "chat", composer.draft.isEmpty, let goal = opening?.goal ?? next.starter {
                composer.draft.text = goal
                starts = opening != nil
            }
            if next.failed { target = "end" }
            else if let session, next.items.count != session.items.count { target = next.reply.isEmpty ? "end" : "reply" }
            let shown = session.map { [String($0.items.count), $0.asked ?? "", String($0.busy), String($0.failed)] }
            if shown != [String(next.items.count), next.asked ?? "", String(next.busy), String(next.failed)] { arrivals += 1 }
            let changed = session != nil && next.metadata != session?.metadata
            audio.update(next, client: client, id: id, enabled: autoRead && !composing && !voice.active && next.readOnly != true)
            session = next
            offline = nil
            if starts { await send("text") }
            if changed { await reload() }
        } catch is Client.Unchanged {
            guard sequence == request else { return }
            offline = nil
            if let session { settle(session) }
        } catch { if sequence == request && !Task.isCancelled { offline = error.localizedDescription } }
    }

    private func livePlan(_ plan: Session.Plan) -> Session.Plan {
        var result = plan
        if let planReport, planReport.topics.map(\.id) == plan.nodes.map(\.id),
           planReport.topics.map(\.title) == plan.nodes.map(\.title) {
            result.readiness = planReport
        }
        result.readinessFailed = planReportFailed
        result.canStudy = canStartCheck && session?.question == nil && !planReportFailed && !writing && !practice && session?.course == nil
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
        guard !writing, let plan = session?.plan, livePlan(plan).canStudy, livePlan(plan).readiness?.weakest != nil else { return }
        showingPlan = false
        Task { await send("text", words: "Help me study my weakest topic from the plan.") }
    }

    private var canStartCheck: Bool {
        guard let session else { return false }
        return !session.busy && !session.failed && !session.desktopOnly && session.problem == nil && !sending && !composing && offline == nil
    }

    /// An open question steps aside. Its draft stays here and goes along, so the tutor has it too.
    private func startCheck(_ check: SessionProgress.Next) async {
        guard canStartCheck, let session else { return }
        showingProgress = false
        if session.question?.check != nil { return }
        sending = true
        request += 1
        issue = nil
        await voice.finished()
        let taken = composer.take()
        keep(taken.draft, taken.slot)
        let question = session.question.map { $0.resumes ?? $0.id }
        var body: [String: Any] = ["action": "start-next", "kind": "check", "id": id, "title": check.title, "label": check.label,
                                   "question": question ?? NSNull() as Any]
        if question != nil && !taken.draft.text.isEmpty { body["draft"] = taken.draft.text }
        do { _ = try await client.send(Created.self, body) }
        catch {
            composer.giveBack(taken, keep: keep)
            issue = error.localizedDescription
        }
        target = "end"
        await refresh()
        sending = false
    }

    private func submit(_ action: String, skip: Bool = false) { Task { await send(action, skip: skip) } }

    /// Sends what is in the field right now, or `words` instead. It counts as sent once it is saved on the Mac.
    /// The notebook's pages are saved first: `saving` does that and says how many changed. What is written or
    /// dictated meanwhile is the next draft. Returns why nothing was sent, if the learner has to do something.
    @discardableResult
    private func send(_ action: String, skip: Bool = false, words: String? = nil, saving: (() async throws -> Int)? = nil) async -> String? {
        guard let session, !sending, offline == nil else { return offline }
        sending = true
        request += 1
        issue = nil
        target = "end"
        if voice.active {
            // What was just said belongs to this message.
            await voice.finished()
            let checks = ["answer", "thinking", "text"].contains(action) && words == nil && saving == nil && !skip
            // If words got lost, the learner looks at the draft before it goes out.
            if voice.error != nil || (checks && !session.accepts(composer.draft)) {
                sending = false
                if voice.error == nil { issue = session.missing(composer.draft) }
                return voice.error ?? issue
            }
        }
        voice.error = nil
        var taken: (slot: String, draft: Draft)?
        if words == nil && ["answer", "thinking", "text", "skip-reasoning"].contains(action) {
            taken = composer.take()
            taken?.draft.sent = UUID().uuidString
            if let taken { keep(taken.draft, taken.slot) }
        } else { composer.carry(keep: keep) }
        let draft = taken?.draft ?? Draft()
        if let saving {
            do {
                // Pages of a question that came back count too, without a new stroke.
                let pages = max(try await saving(), session.pages ?? 0)
                guard skip || session.accepts(draft, pages: pages) else { throw Failure(error: session.missing(draft)) }
            } catch {
                if let taken { composer.giveBack(taken, keep: keep) }
                sending = false
                return (error as? Failure)?.error ?? "Couldn’t save the notebook. Check the connection and try again."
            }
        }
        let text = words ?? (action == "skip-reasoning" ? "" : draft.text)
        var payload: [String: Any] = [
            "action": action, "id": id, "revision": session.revision, "target": session.asked ?? "",
            "text": text, "values": skip ? [] : Array(draft.choices), "dontKnow": skip
        ]
        if let asked = session.question?.question ?? session.problem?.statement { payload["question"] = asked }
        if let confidence = draft.confidence { payload["confidence"] = confidence }
        if let sent = draft.sent { payload["submissionId"] = sent }
        if !skip && session.asked != nil && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { payload["handwritten"] = true }
        if let version = session.modelVersion { payload["modelVersion"] = version }
        do {
            _ = try await client.send(Receipt.self, payload)
            if let taken { keep(Draft(), taken.slot) }
        } catch {
            let note = (error as? Failure)?.error ?? "That didn’t reach the server. Send it again."
            if let taken { unconfirmed = (taken.slot, taken.draft, note) } else { issue = note }
        }
        await refresh()
        sending = false
        return nil
    }
}

/// What the learner wants from a session they just created. Prepared practice brings its own first message.
struct Opening: Equatable { let id: String; let goal: String? }

/// The open question with everything an answer needs, in the lesson and in the notebook.
struct QuestionForm: View {
    let question: Session.Question
    @Binding var draft: Draft
    let skip: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Your turn", systemImage: "sparkle").font(.subheadline.bold()).foregroundStyle(StudyStyle.accent)
                .accessibilityAddTraits(.isHeader)
            if let context = question.context { Prose(context) }
            Prose(question.question, role: "prompt")
            let multi = question.mode == "multi-select"
            if multi { Text("Select all that apply").font(.caption).foregroundStyle(.secondary) }
            ForEach(question.options, id: \.value) { option in
                let selected = draft.choices.contains(option.value)
                Button {
                    if selected { draft.choices.remove(option.value) }
                    else if multi { draft.choices.insert(option.value) }
                    else { draft.choices = [option.value] }
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: selected ? "checkmark.circle.fill" : multi ? "square" : "circle")
                            .foregroundStyle(StudyStyle.accent)
                        Prose(entries: [Session.Entry(role: "assistant", text: option.label)] +
                              (option.description.map { [Session.Entry(role: "detail", text: $0)] } ?? []))
                            .allowsHitTesting(false)
                            .accessibilityLabel([option.label, option.description].compactMap { $0 }.joined(separator: " "))
                    }.padding().background(selected ? StudyStyle.mint : StudyStyle.surface,
                                           in: RoundedRectangle(cornerRadius: 14))
                }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
            }
            if question.kind != "ask" {
                ViewThatFits(in: .horizontal) {
                    HStack { confidence.fixedSize(); Spacer(); unknown.fixedSize() }
                    VStack(alignment: .leading, spacing: 3) { confidence; unknown }
                }
            }
        }
    }

    private var confidence: some View {
        Menu {
            ForEach([0, 30, 50, 70, 90, 100], id: \.self) { value in
                Button { draft.confidence = value } label: {
                    if draft.confidence == value { Label("\(value)%", systemImage: "checkmark") }
                    else { Text("\(value)%") }
                }
            }
            Divider()
            Button("Clear") { draft.confidence = nil }.disabled(draft.confidence == nil)
        } label: {
            HStack(spacing: 6) {
                Text(draft.confidence.map { "Confidence · \($0)%" } ?? "Confidence")
                Image(systemName: "chevron.down").font(.caption.bold())
            }
            .font(.subheadline.weight(.semibold)).padding(.horizontal, 12).padding(.vertical, 8)
            .background(StudyStyle.surface, in: Capsule()).frame(minHeight: 44)
        }
        .accessibilityLabel("Confidence").accessibilityValue(draft.confidence.map { "\($0)%" } ?? "Not set")
    }

    private var unknown: some View {
        Button(action: skip) { Text("I don’t know").font(.subheadline.weight(.medium)).frame(minHeight: 44) }
    }
}

/// The tutor stopped before the reply was finished. The learner's message is safe.
struct FailedTurn: View {
    let session: Session
    let sending: Bool
    var changeTutor: (() -> Void)? = nil
    let retry: () -> Void

    private var needsVerification: Bool {
        session.failureReason == "antigravity-verification" && session.tutorModel?.provider == "antigravity"
    }

    private var explanation: String {
        if needsVerification {
            return "Your message is saved. Verify your Google account in Antigravity on the server or choose a tutor from another provider."
        }
        if session.failureReason == "claude-sign-in" {
            return "Claude Code is signed out. Sign in on the computer running Learning Harness, then try again."
        }
        return session.canRetry == true ? "Your last message is saved, but the tutor didn’t finish replying."
            : "The tutor stopped early. Check the desktop for details and try again."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(explanation).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack { actions }.fixedSize()
                VStack(alignment: .leading) { actions }
            }.controlSize(.large).disabled(sending)
        }
    }

    @ViewBuilder private var actions: some View {
        if needsVerification, let changeTutor {
            Button("Change tutor", action: changeTutor).buttonStyle(.bordered)
        }
        if session.canRetry == true {
            Button("Try again", action: retry).buttonStyle(.borderedProminent).foregroundStyle(StudyStyle.onAccent)
        }
    }
}
