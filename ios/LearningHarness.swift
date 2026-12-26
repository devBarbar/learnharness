import SwiftUI

@main
struct LearningHarness: App {
    @State private var token = Keychain.read()
    var body: some Scene {
        WindowGroup {
            if let token {
                Home(client: Client(token: token)) {
                    try Keychain.save(nil)
                    self.token = nil
                }
            } else {
                PairView { token = $0 }
            }
        }
    }
}

struct PairView: View {
    let finish: (String) -> Void
    @State private var code = ""
    @FocusState private var enteringCode: Bool
    @State private var working = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Image(systemName: "books.vertical.fill").font(.system(size: 48)).foregroundStyle(.teal)
                Text("Learning Harness").font(.largeTitle.bold())
                Text("Connect your library").font(.title2.bold())
                Label("Connect to Tailscale with the same account as your MacBook.", systemImage: "network")
                Label("In the desktop app, open Settings → iPad companion. Under iPhone and iPad app, choose Get code.", systemImage: "desktopcomputer")
                TextField("8-digit code", text: $code)
                    .keyboardType(.numberPad).textContentType(.oneTimeCode)
                    .font(.title.monospacedDigit()).multilineTextAlignment(.center)
                    .padding().background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
                    .focused($enteringCode)
                    .onChange(of: code) { _, value in
                        code = String(value.filter(\.isNumber).prefix(8))
                        if code.count == 8 { enteringCode = false }
                    }
                Button {
                    working = true
                    Task {
                        defer { working = false }
                        do {
                            let grant = try await Client(token: "pair").send(Grant.self, ["code": code])
                            try Keychain.save(grant.token)
                            finish(grant.token)
                        } catch { self.error = error.localizedDescription }
                    }
                } label: {
                    Text(working ? "Connecting…" : "Connect").frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large).disabled(working || code.count != 8)
                if let error { Text(error).foregroundStyle(.red) }
                Text(Client.host).font(.caption).foregroundStyle(.secondary)
            }.frame(maxWidth: 480).padding(28).padding(.top, 40)
        }.scrollDismissesKeyboard(.interactively)
    }
}

struct Home: View {
    let client: Client
    let disconnect: () throws -> Void
    @Environment(\.scenePhase) private var phase
    @State private var lessons: [Lesson]?
    @State private var folders: [SessionFolder]?
    @State private var supportsSources = false
    @State private var defaultsFolder: SessionFolder?
    @State private var sourceDraft = SourceDraft()
    @State private var tutorModel: TutorChoice?
    @State private var choosingTutor = false
    @State private var collapsed: Set<String> = []
    @State private var editing: SessionEdit?
    @State private var pendingDeletion: Lesson?
    @State private var deleting = false
    @State private var deletionError: String?
    @State private var editVersion = 0
    @State private var path: [String] = []
    @State private var error: String?
    @State private var search = ""
    @State private var creating = false
    @State private var signingOut = false
    @State private var title = ""
    /// The title the app filled in itself.
    @State private var suggestion = ""
    @State private var kind = "teach"
    @State private var targetDate: String?
    @State private var saving = false
    @State private var createError: String?
    @State private var skippedSources: [String] = []
    @State private var reasoning: ReasoningQueue?
    @State private var startingReview = false
    @State private var reviewError: String?
    @State private var libraryRequest = 0

    @Environment(\.horizontalSizeClass) private var width
    @State private var section = StudyArea.today
    @State private var preferredColumn = NavigationSplitViewColumn.detail
    @State private var reportRequest = 0
    @State private var openingGoal: (id: String, text: String)?
    @State private var report: StudyHistory?
    @State private var studyError: String?
    @State private var selection: [String] = []
    @State private var showSettings = false
    @StateObject private var preferences = PreferenceSync()
    @State private var sizeDraft: Double?
    @AppStorage("showConfidence") private var showConfidence = true
    @AppStorage("paperStyle") private var paperStyle = "system"
    @AppStorage("readSize") private var readSize = 1.0

    var body: some View {
        NavigationSplitView(preferredCompactColumn: $preferredColumn) {
                    List {
                        Section("Study") {
                            ForEach(StudyArea.allCases) { area in
                                Button { switchTo(area) } label: {
                                    Label(area.rawValue, systemImage: area.icon)
                                        .font(.headline).frame(maxWidth: .infinity, alignment: .leading)
                                        .padding(.vertical, 7).contentShape(Rectangle())
                                }.listRowBackground(section == area && path.isEmpty ? Color.teal.opacity(0.13) : Color.clear)
                            }
                        }
                        Section("Recent sessions") {
                            ForEach(Array((lessons ?? []).prefix(12))) { item in
                                Button { preferredColumn = .detail; path = [item.id] } label: {
                                    LessonRow(item: item, folder: folder(for: item))
                                }.buttonStyle(.plain).contextMenu { actions(item) }
                            }
                        }
                    }.navigationTitle("LearnHarness")
                    .toolbar { Button { showSettings = true } label: { Label("Settings", systemImage: "gearshape") } }
        } detail: {
            workspace.safeAreaInset(edge: .bottom, spacing: 0) {
                    if width != .regular && path.isEmpty {
                        HStack(spacing: 0) {
                            ForEach(StudyArea.allCases) { area in
                                Button { switchTo(area) } label: {
                                    VStack(spacing: 4) {
                                        Image(systemName: area.icon).font(.title3)
                                        Text(area.rawValue).font(.caption2.weight(.medium))
                                    }.frame(maxWidth: .infinity, minHeight: 52).contentShape(Rectangle())
                                }.foregroundStyle(section == area ? Color.teal : Color.secondary)
                                    .accessibilityAddTraits(section == area ? .isSelected : [])
                            }
                        }.padding(.horizontal, 6).padding(.vertical, 3).background(.bar)
                    }
            }
        }
        .tint(Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? .systemTeal : UIColor(red: 0.02, green: 0.42, blue: 0.42, alpha: 1)
        }))
        .environmentObject(preferences)
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await preferences.refresh(client)
                try? await Task.sleep(for: .seconds(5))
            }
        }
        .preferredColorScheme(paperStyle == "system" ? nil : paperStyle == "dark" ? .dark : .light)
        .task(id: phase == .active && path.isEmpty) {
            guard phase == .active && path.isEmpty else { return }
            await load()
            await loadStudy()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(12))
                if !Task.isCancelled { await load(); await loadStudy() }
            }
        }
        .sheet(item: $editing) { edit in
            SessionEditor(client: client, edit: edit) {
                editVersion += 1
                await load()
            }
        }
        .sheet(isPresented: $showSettings) {
            NavigationStack {
                Form {
                    Section {
                        NavigationLink {
                            SharedSettingsScreen(client: client)
                        } label: {
                            Label("All settings", systemImage: "slider.horizontal.3")
                        }
                    }
                    Section("Reading") {
                        Picker("Appearance", selection: Binding(get: { paperStyle }, set: { preferences.save(client, ["reading": ["paperStyle": $0]]) })) {
                            Text("System").tag("system")
                            Text("Light").tag("light")
                            Text("Dark").tag("dark")
                        }
                        Text("Lesson text \(Int(((sizeDraft ?? readSize) * 100).rounded()))%")
                        Slider(value: Binding(get: { sizeDraft ?? readSize }, set: { sizeDraft = $0 }),
                               in: 0.85...1.5, step: 0.05) { editing in
                            if !editing, let value = sizeDraft {
                                preferences.save(client, ["reading": ["readSize": min(1.5, max(0.85, value))]])
                            }
                        }
                        .onChange(of: preferences.saving) { _, busy in if !busy { sizeDraft = nil } }
                        Toggle("Confidence summary on Today", isOn: Binding(get: { showConfidence }, set: {
                            preferences.save(client, ["reading": ["showConfidence": $0]])
                        }))
                        if let issue = preferences.error { Text(issue).foregroundStyle(.red) }
                    }.disabled(preferences.saving)
                    Section("About") {
                        NavigationLink { ChangelogScreen(client: client) } label: {
                            LabeledContent("What’s new", value: ChangelogScreen.installed)
                        }
                    }
                    Section("Paired computer") {
                        Label(Client.host, systemImage: "desktopcomputer")
                        Button("Disconnect", role: .destructive) { signingOut = true }
                            .confirmationDialog("Disconnect this device?", isPresented: $signingOut) {
                                Button("Disconnect", role: .destructive) {
                                    do { try disconnect() } catch { self.error = error.localizedDescription }
                                }
                            }
                    }
                }.navigationTitle("Study settings")
                    .task { await preferences.refresh(client) }
                    .toolbar { Button("Done") { showSettings = false } }
            }
        }
        .alert("Unavailable defaults skipped for this session", isPresented: Binding(
            get: { !skippedSources.isEmpty }, set: { if !$0 { skippedSources = [] } }
        )) { Button("OK") { skippedSources = [] } } message: { Text(skippedSources.joined(separator: "\n")) }
        .sheet(item: $defaultsFolder) { folder in
            FolderDefaults(client: client, folder: folder)
        }
        .sheet(isPresented: $creating) { [kind] in // Read here, or the first sheet opens with the old kind.
            NavigationStack {
                SourceForm(client: client, draft: $sourceDraft, folders: folders ?? [],
                           submissionError: $createError, enabled: supportsSources) {
                    Picker("Session", selection: $kind) {
                        Text("Lesson").tag("teach")
                        Text("Practice").tag("practice")
                    }.pickerStyle(.segmented)
                    TextField(kind == "teach" ? "What do you want to be able to do?" : "Session title", text: $title, axis: .vertical)
                    if kind == "teach" {
                        SessionTargetPicker(value: $targetDate)
                        Text("Send the goal in your session to start. Your tutor checks your starting point, coaches you and revisits it later. Progress is saved automatically.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Button { choosingTutor = true } label: {
                        LabeledContent("Tutor model", value: tutorModel?.label ?? "Desktop default")
                    }
                    if kind == "practice" && !selection.isEmpty { Text(selection.count == 1 ? "1 concept selected" : "\(selection.count) concepts selected").foregroundStyle(.secondary) }
                } actions: {
                    Button("Create session") { Task { await create() } }
                        .disabled(saving || !sourceDraft.ready || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.disabled(saving).navigationTitle("New session")
                    .sheet(isPresented: $choosingTutor) {
                        TutorModelPicker(client: client, chatID: nil, draft: tutorModel) { tutorModel = $0 }
                    }
                    .toolbar { Button("Cancel") { creating = false }.disabled(saving || sourceDraft.uploading) }
            }.interactiveDismissDisabled(saving || sourceDraft.uploading).presentationDetents([.medium, .large])
        }
    }

    private func switchTo(_ area: StudyArea) {
        path = []
        preferredColumn = .detail
        section = area
        search = ""
    }

    private func begin(_ mode: String, _ ids: [String] = [], folder: SessionFolder? = nil) {
        tutorModel = nil
        sourceDraft = SourceDraft(folderID: folder?.id)
        kind = mode
        targetDate = nil
        selection = ids
        suggestion = ids.isEmpty ? "" : ids.count > 1 ? "Mixed practice" : String((report?.concepts.first { $0.id == ids.first }?.name ?? "Independent practice").prefix(95))
        title = suggestion
        createError = nil
        creating = true
    }

    private var workspace: some View {
        NavigationStack(path: $path) {
            Group {
                switch section {
                case .today: today
                case .library: library
                case .progress:
                    ProgressScreen(report: report, issue: studyError, path: $path, covered: creating || showSettings,
                                   practice: { begin("practice", $0) }, start: { begin("teach") }, reload: loadStudy)
                case .cards: Decks(client: client, active: path.isEmpty && phase == .active)
                }
            }
            .navigationTitle(section.rawValue)
            .navigationBarBackButtonHidden(width != .regular)
            .toolbar {
                if width != .regular {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { showSettings = true } label: { Label("Settings", systemImage: "gearshape") }
                    }
                }
                if section == .progress, report?.concepts.isEmpty == false {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { path.append(ProgressRoute.ideas(of: nil).path) } label: { Label("Find an idea", systemImage: "magnifyingglass") }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { begin("teach") } label: { Label("Start session", systemImage: "plus.circle.fill") }
                }
            }
            .navigationDestination(for: String.self) { id in
                if id == "review" { Flashcards(client: client) }
                else if id.hasPrefix("deck:") { Flashcards(client: client, deckId: String(id.dropFirst(5))) }
                else if let route = ProgressRoute(id) {
                    ProgressPage(route: route, report: report, open: { path.append($0) }, practice: { begin("practice", $0) }, reload: loadStudy)
                }
                else {
                    Conversation(client: client, id: id, openingGoal: openingGoal?.id == id ? openingGoal?.text : nil, practice: lessons?.first { $0.id == id }?.kind == "practice",
                                 canMove: folders != nil, editVersion: editVersion, edit: { editing = $0 }, reload: load,
                                 openLesson: { next in
                                     if let index = path.lastIndex(of: next) { path.removeSubrange((index + 1)...) }
                                     else { path.append(next) }
                                 }).id(id)
                }
            }
        }
    }

    private var today: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 21) {
                if let error {
                    Label(error, systemImage: "wifi.exclamationmark").foregroundStyle(.red)
                    Button("Reconnect") { Task { await load(); await loadStudy() } }
                    Button("Pair again") { showSettings = true }
                }
                if let session = report?.sessions?.first(where: { $0.next?.ready == true && $0.next?.followUp == true }), let next = session.next {
                    Button { path.append(session.id) } label: {
                        Label(next.label + " ready · " + (report?.label(session.id, session.title) ?? session.title), systemImage: "checkmark.circle")
                            .frame(maxWidth: .infinity, alignment: .leading).padding(14)
                            .background(.background, in: RoundedRectangle(cornerRadius: 16))
                    }
                }
                if let queue = reasoning {
                    ReviewBanner(queue: queue, loading: startingReview, open: { Task { await openReasoning(queue) } })
                        .disabled(startingReview || error != nil || queue.token == nil)
                    if queue.canDefer == true {
                        Button("Skip until tomorrow") { Task { await openReasoning(queue, postpone: true) } }
                            .disabled(startingReview || error != nil)
                    }
                } else if lessons == nil && error == nil { ProgressView("Opening library…") }
                if let reviewError { Text(reviewError).foregroundStyle(.red) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 135), spacing: 12)], spacing: 12) {
                    StudyTile(name: "New session", icon: "book.fill", color: .teal) { begin("teach") }
                    StudyTile(name: "Practice", icon: "pencil.and.outline", color: .indigo) { begin("practice") }
                    if let report, report.mix.count > 1 {
                        StudyTile(name: "Mixed practice", icon: "shuffle", color: .orange) { begin("practice", report.mix) }
                    }
                    StudyTile(name: "Review cards", icon: "rectangle.stack.fill", color: .blue) { path.append("review") }
                }
                if let item = report?.concepts.first, item.priority > 1, reasoning?.resume != true {
                    Button { begin("practice", [item.id]) } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            Label("Worth revisiting", systemImage: "arrow.clockwise").font(.subheadline.bold()).foregroundStyle(.teal)
                            Text(item.name).font(.headline)
                            Text(item.next).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(18)
                            .background(.background, in: RoundedRectangle(cornerRadius: 20))
                    }.buttonStyle(.plain)
                }
                if let report, showConfidence && report.confident > 0 {
                    Button { switchTo(.progress); path = [ProgressRoute.answers(misses: true).path] } label: {
                        Label("\(report.misses) missed out of \(report.confident) high-confidence answers", systemImage: "chart.bar.xaxis")
                            .font(.subheadline).multilineTextAlignment(.leading)
                    }
                }
                HStack {
                    Text("Continue learning").font(.title3.bold())
                    Spacer()
                    Button("See all") { switchTo(.library) }
                }
                if let lessons, !lessons.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(lessons.prefix(4))) { item in
                            NavigationLink(value: item.id) { LessonRow(item: item, folder: folder(for: item)).padding(.vertical, 9) }
                                .buttonStyle(.plain).contextMenu { actions(item) }
                            if item.id != lessons.prefix(4).last?.id { Divider() }
                        }
                    }.padding(.horizontal, 16).background(.background, in: RoundedRectangle(cornerRadius: 20))
                } else if lessons != nil { Text("Start a lesson to build your library.").foregroundStyle(.secondary) }
            }.frame(maxWidth: 820).padding(20).frame(maxWidth: .infinity)
        }.background(Color(uiColor: .systemGroupedBackground)).refreshable { await load(); await loadStudy() }
    }

    private func folder(for item: Lesson) -> SessionFolder? {
        folders?.first { $0.id == item.folderId }
    }

    @ViewBuilder private func actions(_ item: Lesson, allowDelete: Bool = false) -> some View {
        SessionActions(id: item.id, title: item.title, folderId: item.folderId, canMove: folders != nil) { editing = $0 }
        if allowDelete && item.courseId == nil {
            Button(role: .destructive) { pendingDeletion = item } label: {
                Label("Delete", systemImage: "trash")
            }.disabled(deleting)
        }
    }

    private func lessonLink(_ item: Lesson, depth: Int, showPath: Bool = false) -> some View {
        NavigationLink(value: item.id) {
            LessonRow(item: item, folder: showPath ? folder(for: item) : nil)
                .padding(.leading, CGFloat(min(depth, 4)) * 14)
        }.contextMenu { actions(item, allowDelete: true) }
            .swipeActions(allowsFullSwipe: false) { actions(item, allowDelete: true) }
    }

    private func folderRow(_ folder: SessionFolder, depth: Int, count: Int) -> some View {
        let closed = collapsed.contains(folder.id)
        return HStack(spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    if closed { collapsed.remove(folder.id) } else { collapsed.insert(folder.id) }
                }
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: "chevron.right").font(.caption.bold()).rotationEffect(.degrees(closed ? 0 : 90))
                        .foregroundStyle(.secondary)
                    Image(systemName: "folder.fill").foregroundStyle(folder.tint)
                    Text(folder.name).font(.headline).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Text(String(count)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityValue(closed ? "Collapsed" : "Expanded")
            Menu {
                if supportsSources {
                    Button { begin("teach", folder: folder) } label: { Label("New session", systemImage: "plus") }
                    Button { defaultsFolder = folder } label: { Label("Default sources", systemImage: "paperclip") }
                }
                Button { editing = .renameFolder(folder) } label: { Label("Rename folder", systemImage: "pencil") }
                Button { editing = .create(folder) } label: { Label("New subfolder", systemImage: "folder.badge.plus") }
            } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle()) }
                .buttonStyle(.borderless).accessibilityLabel("Options for " + folder.name)
        }.padding(.leading, CGFloat(min(depth, 4)) * 14)
    }

    private var library: some View {
        List {
            if let error { Text(error).foregroundStyle(.red) }
            if let lessons {
                if search.isEmpty {
                    if folders != nil {
                        Button { editing = .create(nil) } label: { Label("New folder", systemImage: "folder.badge.plus") }
                    } else { Text("Folders unavailable. Check the desktop app.").foregroundStyle(.secondary) }
                    if lessons.isEmpty { Text("Use + to start a lesson.") }
                    ForEach(LibraryRow.rows(lessons, folders ?? [], collapsed: collapsed)) { row in
                        switch row {
                        case .folder(let folder, let depth, let count): folderRow(folder, depth: depth, count: count)
                        case .lesson(let item, let depth): lessonLink(item, depth: depth)
                        case .unfiled: Label("Unfiled", systemImage: "tray").font(.headline).foregroundStyle(.secondary)
                        }
                    }
                } else {
                    let visible = lessons.filter { $0.title.localizedCaseInsensitiveContains(search)
                        || folder(for: $0)?.path.localizedCaseInsensitiveContains(search) == true }
                    if visible.isEmpty { Text("No matching sessions.") }
                    ForEach(visible) { item in lessonLink(item, depth: 0, showPath: true) }
                }
            } else if error == nil { ProgressView() }
        }.searchable(text: $search, prompt: "Search sessions or folders").refreshable { await load() }
        .alert("Delete session?", isPresented: Binding(
            get: { pendingDeletion != nil }, set: { if !$0 { pendingDeletion = nil } }
        ), presenting: pendingDeletion) { item in
            Button("Delete", role: .destructive) { Task { await deleteSession(item) } }
            Button("Cancel", role: .cancel) {}
        } message: { item in
            Text("“\(item.title)” and its conversation will be permanently deleted on all devices. Your knowledge graph stays intact.")
        }
        .alert("Couldn’t delete session", isPresented: Binding(
            get: { deletionError != nil }, set: { if !$0 { deletionError = nil } }
        )) { Button("OK") {} } message: { Text(deletionError ?? "") }
    }

    private func deleteSession(_ item: Lesson) async {
        guard !deleting else { return }
        deleting = true
        defer { deleting = false }
        do {
            let result = try await client.send(Receipt.self, [
                "action": "delete-session", "id": item.id, "updatedAt": item.updatedAt, "title": item.title
            ])
            guard result.ok else { throw Failure(error: "Refresh the library and try again.") }
            lessons?.removeAll { $0.id == item.id }
            if let index = path.firstIndex(of: item.id) { path.removeSubrange(index...) }
        } catch { deletionError = error.localizedDescription }
        await load()
        await loadStudy()
    }

    private func loadStudy() async {
        reportRequest += 1
        let sequence = reportRequest
        do {
            let history = try await client.send(StudyHistory.self, query: ["view": "study"])
            try Task.checkCancellation()
            guard sequence == reportRequest else { return }
            report = history
            studyError = nil
        } catch { if sequence == reportRequest && !Task.isCancelled { studyError = "Couldn’t load progress. Check the desktop version and connection." } }
    }

    private func load() async {
        libraryRequest += 1
        let sequence = libraryRequest
        do {
            let result = try await client.send(Library.self)
            try Task.checkCancellation()
            guard sequence == libraryRequest else { return }
            lessons = result.lessons
            folders = result.folders
            if !creating { supportsSources = result.lessonSources == true }
            if reasoning?.token != result.reasoning?.token { reviewError = nil }
            reasoning = result.reasoning
            error = nil
        } catch { if !Task.isCancelled && sequence == libraryRequest { self.error = error.localizedDescription } }
    }

    private func openReasoning(_ queue: ReasoningQueue, postpone: Bool = false) async {
        guard !startingReview, let token = queue.token else { return }
        startingReview = true
        reviewError = nil
        defer { startingReview = false }
        do {
            let created = try await client.send(Created.self, ["action": postpone ? "defer-reasoning" : "start-reasoning", "token": token])
            await load()
            if !postpone && path.isEmpty { path.append(created.id) }
        } catch {
            await load()
            reviewError = error.localizedDescription
        }
    }

    private func create() async {
        guard !saving, sourceDraft.ready else { return }
        createError = nil
        saving = true
        defer { saving = false }
        do {
            // The server caps session titles at 200 UTF-16 units. Preserve the full goal in the draft.
            let goal = title.trimmingCharacters(in: .whitespacesAndNewlines)
            let label = String(decoding: goal.utf16.prefix(200), as: UTF16.self)
            var payload: [String: Any] = ["action": "create", "title": label, "kind": kind]
            if kind == "teach", let targetDate { payload["targetDate"] = targetDate }
            if let tutorModel { payload["tutorModel"] = tutorModel.payload }
            sourceDraft.apply(to: &payload)
            if kind == "practice" && !selection.isEmpty { payload["concepts"] = selection }
            // A title the learner didn't write is one the tutor may improve.
            if kind == "practice" && title == suggestion { payload["named"] = false }
            let created = try await client.send(Created.self, payload)
            if kind == "teach" { openingGoal = (created.id, goal) }
            creating = false
            title = ""
            createError = nil
            await load()
            path.append(created.id)
            skippedSources = created.skippedSources ?? []
        } catch { createError = error.localizedDescription }
    }
}
