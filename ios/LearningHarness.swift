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
                StudyStamp(cover: .moon, size: 74)
                Text("Learning Harness").font(.system(.largeTitle, design: .serif, weight: .bold)).foregroundStyle(StudyStyle.ink)
                Text("Connect your library").font(.title2.bold())
                Label("Connect to Tailscale with the account you use for Learning Harness.", systemImage: "network")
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
        }.scrollDismissesKeyboard(.interactively).frame(maxWidth: .infinity)
            .background(StudyStyle.paper).tint(StudyStyle.accent)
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
    @State private var reviewDeckName: String?
    @State private var creating = false
    @State private var title = ""
    @State private var kind = "teach"
    @State private var targetDate: String?
    @State private var saving = false
    @State private var createError: String?
    @State private var skippedSources: [String] = []
    @State private var reasoning: ReasoningQueue?
    @State private var starting: NextStep?
    @State private var openedPractice = Set<String>()
    @State private var openingReview = false
    @State private var startError: String?
    @State private var libraryRequest = 0

    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var visibility = NavigationSplitViewVisibility.all
    @State private var section = StudyArea.today
    @State private var preferredColumn = NavigationSplitViewColumn.detail
    @State private var reportRequest = 0
    @State private var opening: Opening?
    @State private var showingOptions = false
    @FocusState private var entering: Bool
    @State private var report: StudyHistory?
    @State private var studyError: String?
    @State private var selection: [String] = []
    @State private var showSettings = false
    @StateObject private var preferences = PreferenceSync()
    @AppStorage("paperStyle") private var paperStyle = "system"

    private var hasSidebar: Bool { width == .regular && visibility != .detailOnly }

    private func showSidebar(_ visible: Bool) {
        withAnimation(reduceMotion ? nil : .default) { visibility = visible ? .all : .detailOnly }
    }

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility, preferredCompactColumn: $preferredColumn) {
            StudySidebar(selected: path.isEmpty ? section : nil, select: switchTo,
                         hide: { showSidebar(false) }, settings: { showSettings = true }) {
                ForEach(Array((lessons ?? []).prefix(12))) { item in
                    let selected = path.last == item.id
                    Button { preferredColumn = .detail; path = [item.id] } label: {
                        LessonRow(item: item, folder: folder(for: item), compact: true)
                            .padding(10).contentShape(Rectangle())
                    }
                    .background(selected ? StudyStyle.mint : Color.clear, in: RoundedRectangle(cornerRadius: 14))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .contextMenu { actions(item) }
                }
            }
        } detail: {
            workspace.safeAreaInset(edge: .bottom, spacing: 0) {
                if width != .regular && path.isEmpty { StudyTabs(current: section, select: switchTo) }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .tint(StudyStyle.accent)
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
            StudySettings(client: client, disconnect: disconnect, preferences: preferences)
        }
        .alert("Unavailable defaults skipped for this session", isPresented: Binding(
            get: { !skippedSources.isEmpty }, set: { if !$0 { skippedSources = [] } }
        )) { Button("OK") { skippedSources = [] } } message: { Text(skippedSources.joined(separator: "\n")) }
        .sheet(item: $defaultsFolder) { folder in
            FolderDefaults(client: client, folder: folder)
        }
        .sheet(isPresented: $creating) { [kind, selection] in // Read here, or the first sheet opens with the old kind.
            NavigationStack {
                SourceForm(client: client, draft: $sourceDraft, folders: folders ?? [],
                           submissionError: .constant(nil), enabled: supportsSources && showingOptions) {
                    Section {
                        VStack(alignment: .leading, spacing: 16) {
                            if selection.isEmpty {
                                HStack(alignment: .top, spacing: 8) {
                                    Image(systemName: "sparkle").foregroundStyle(StudyStyle.gold).accessibilityHidden(true)
                                        .padding(.top, 6)
                                    Text(kind == "teach" ? "What do you want to be able to do?" : "What do you want to practise?")
                                        .font(.system(.title, design: .serif, weight: .bold))
                                        .foregroundStyle(StudyStyle.ink).accessibilityAddTraits(.isHeader)
                                }
                                TextField(kind == "teach" ? "Describe your goal…" : "A topic or problem…", text: $title, axis: .vertical)
                                    .lineLimit(3...7).focused($entering).padding(16)
                                    .background(StudyStyle.surface, in: RoundedRectangle(cornerRadius: 16))
                                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(StudyStyle.accent.opacity(entering ? 0.65 : 0.2)) }
                                    .onAppear { entering = true }
                            } else {
                                ForEach(selection, id: \.self) { id in
                                    Text(report?.concepts.first { $0.id == id }?.name ?? "Saved idea").font(.headline)
                                }
                            }
                            Button { Task { await create() } } label: {
                                if saving { ProgressView().tint(StudyStyle.onAccent) }
                                else { HStack { Text("Start"); Image(systemName: "arrow.right").accessibilityHidden(true) } }
                            }.buttonStyle(StudyButtonStyle())
                                .disabled(saving || !sourceDraft.ready || (selection.isEmpty && title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                            if kind == "teach" {
                                Text("Your tutor finds your starting point and plans from there.")
                                    .font(.subheadline).foregroundStyle(StudyStyle.secondary).padding(.horizontal, 4)
                            }
                            if let createError { Text(createError).foregroundStyle(.red) }
                        }.padding(.vertical, 10).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                    }
                    Section {
                        Button { withAnimation(reduceMotion ? nil : .default) { showingOptions.toggle() } } label: {
                            HStack {
                                Text("Options").font(.headline)
                                Spacer()
                                Text(optionSummary).foregroundStyle(.secondary).lineLimit(1)
                                Image(systemName: "chevron.down").font(.caption.bold()).rotationEffect(.degrees(showingOptions ? 180 : 0)).foregroundStyle(.secondary)
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityValue(showingOptions ? "Open" : "Closed")
                        if showingOptions {
                            if selection.isEmpty {
                                Picker("Session", selection: $kind) {
                                    Text("Lesson").tag("teach")
                                    Text("Practice").tag("practice")
                                }.pickerStyle(.segmented)
                            }
                            if kind == "teach" { SessionTargetPicker(value: $targetDate) }
                            Button { choosingTutor = true } label: {
                                LabeledContent("Tutor model", value: tutorModel?.label ?? "Desktop default")
                            }
                        }
                    }
                } actions: { EmptyView() }
                .scrollContentBackground(.hidden).background(StudyStyle.paper).contentMargins(.top, 8, for: .scrollContent)
                .scrollDismissesKeyboard(.interactively).listSectionSpacing(18)
                .disabled(saving).navigationTitle(kind == "teach" ? "New session" : "Practice").navigationBarTitleDisplayMode(.inline)
                    .sheet(isPresented: $choosingTutor) {
                        TutorModelPicker(client: client, chatID: nil, draft: tutorModel) { tutorModel = $0 }
                    }
                    .toolbar { Button("Cancel") { creating = false }.disabled(saving || sourceDraft.uploading) }
            }.tint(StudyStyle.accent).interactiveDismissDisabled(saving || sourceDraft.uploading).presentationDetents([.large]).presentationDragIndicator(.visible)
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
        title = ""
        createError = nil
        showingOptions = false
        creating = true
    }

    /// What is set, so the closed row says it.
    private var optionSummary: String {
        [kind == "teach" ? targetDate.flatMap { SessionTargetPicker.formatter.date(from: $0) }?.formatted(date: .abbreviated, time: .omitted) : nil,
         folders?.first { $0.id == sourceDraft.folderID }?.name,
         sourceDraft.items.isEmpty ? nil : "\(sourceDraft.items.count) \(sourceDraft.items.count == 1 ? "source" : "sources")",
         tutorModel?.label].compactMap { $0 }.joined(separator: " · ")
    }

    private var workspace: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 0) {
                StudyHeader(area: section, sidebar: width == .regular && !hasSidebar ? { showSidebar(true) } : nil,
                            settings: hasSidebar ? nil : { showSettings = true },
                            search: section == .progress && report?.concepts.isEmpty == false
                                ? { path.append(ProgressRoute.ideas(of: nil).path) } : nil,
                            create: { begin("teach") })
                switch section {
                case .today: today
                case .library: library
                case .progress:
                    ProgressScreen(client: client, report: report, issue: studyError, path: $path, covered: creating || showSettings,
                                   practice: { begin("practice", $0) }, start: { begin("teach") }, reload: loadStudy)
                case .cards: Decks(client: client, active: path.isEmpty && phase == .active) { deck in
                    reviewDeckName = deck.name
                    path.append("deck:" + deck.id)
                }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(StudyStyle.paper)
            .navigationTitle(section.rawValue).navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { id in
                if id == "review" || id.hasPrefix("deck:") {
                    let deck = id == "review" ? nil : String(id.dropFirst(5))
                    Flashcards(client: client, deckId: deck, deckName: deck == nil ? nil : reviewDeckName) { lesson in
                        guard path.last == id else { return }
                        path.append(lesson)
                        Task { await load() }
                    }
                }
                else if let route = ProgressRoute(id) {
                    ProgressPage(route: route, report: report, open: { path.append($0) }, practice: { begin("practice", $0) }, reload: loadStudy)
                }
                else {
                    Conversation(client: client, id: id, opening: opening?.id == id ? opening : nil,
                                 practice: openedPractice.contains(id) || lessons?.first { $0.id == id }?.kind == "practice",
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
            VStack(alignment: .leading, spacing: 0) {
                if let error {
                    VStack(alignment: .leading, spacing: 14) {
                        Label(error, systemImage: "wifi.exclamationmark").foregroundStyle(.red)
                        Button("Reconnect") { Task { await load(); await loadStudy() } }
                        Button("Pair again") { showSettings = true }
                    }.padding(.bottom)
                }
                if let steps = report?.next, !steps.isEmpty {
                    NextCard(steps: hasSidebar ? Array(steps.prefix(1)) : steps, starting: starting) { step in
                        Task { await run(step) }
                    }.disabled(error != nil || openingReview)
                } else if report == nil && error == nil {
                    if let studyError { Text(studyError).foregroundStyle(StudyStyle.secondary) }
                    else { ProgressView("Looking up what’s next…") }
                }
                if let startError { Text(startError).foregroundStyle(.red).padding(.vertical) }
                if hasSidebar { practiceChoices }
                else {
                    practiceMenu.padding(.horizontal, 6)
                    Divider().padding(.horizontal, 6)
                    recentLessons.padding(.horizontal, 6)
                }
            }
            .frame(maxWidth: 1020).padding(.horizontal, width == .regular ? 28 : 13)
            .padding(.bottom, 24).frame(maxWidth: .infinity)
        }.refreshable { await load(); await loadStudy() }
    }

    private var recentLessons: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Recent lessons").font(.title2.bold()).foregroundStyle(StudyStyle.ink).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("See all") { switchTo(.library) }.frame(minHeight: 44)
            }.padding(.top, 12).padding(.bottom, 3)
            if let lessons, !lessons.isEmpty {
                ForEach(Array(lessons.prefix(4))) { item in
                    NavigationLink(value: item.id) {
                        HStack(spacing: 4) {
                            LessonRow(item: item, folder: folder(for: item))
                            StudyChevron()
                        }.padding(.vertical, 10).contentShape(Rectangle())
                    }.buttonStyle(.plain).contextMenu { actions(item) }
                    if item.id != lessons.prefix(4).last?.id { Divider() }
                }
            } else if lessons != nil { Text("Start a lesson to build your library.").foregroundStyle(StudyStyle.secondary) }
        }
    }

    private var reasoningDetail: String {
        if reasoning?.token != nil { return reasoning?.resume == true ? "Continue the one you started" : "Connect earlier ideas" }
        return reasoning?.nextDate.map { "Next on \($0)" } ?? "Available after lessons with reasoning chains"
    }

    private var practiceChoices: some View {
        let steps = report?.next ?? []
        let offered = Set(steps.map(\.kind))
        return VStack(alignment: .leading, spacing: 16) {
            Text("More ways to practise").font(.title2.bold()).foregroundStyle(StudyStyle.ink)
                .accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: 36, alignment: .top)], spacing: 0) {
                ForEach(Array(steps.dropFirst().enumerated()), id: \.offset) { _, step in
                    let cards = step.kind == "cards"
                    PracticeChoice(cover: step.cover, title: cards ? step.action : step.label,
                                   detail: [step.title, step.lesson, step.note].compactMap { $0 }.joined(separator: " · "),
                                   badge: cards, loading: starting == step) { Task { await run(step) } }
                        .accessibilityHint(step.reason)
                }
                if !offered.contains("cards") {
                    PracticeChoice(cover: .cards, title: "Review cards", detail: "Short answers from memory") {
                        path.append("review")
                    }
                }
                PracticeChoice(cover: .pencil, title: "Practice", detail: "Bring your own problem") { begin("practice") }
                if let report, report.mix.count > 1 {
                    PracticeChoice(cover: .mixed, title: "Mix lessons", detail: "Practise across your lessons") {
                        begin("practice", report.mix)
                    }
                }
                if !offered.contains("review") {
                    PracticeChoice(cover: .stars, title: "Reasoning review", detail: reasoningDetail, loading: openingReview) {
                        Task { await openReview() }
                    }.disabled(reasoning?.token == nil).opacity(reasoning?.token == nil ? 0.72 : 1)
                }
            }.disabled(error != nil || openingReview || starting != nil)
        }.padding(.top, 22)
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
                .padding(.leading, CGFloat(min(depth, 4)) * 20).padding(.vertical, 7)
        }.contextMenu { actions(item, allowDelete: true) }
            .swipeActions(allowsFullSwipe: false) { actions(item, allowDelete: true) }
    }

    private func folderRow(_ folder: SessionFolder, depth: Int, count: Int) -> some View {
        let closed = collapsed.contains(folder.id)
        return HStack(spacing: 8) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
                    if closed { collapsed.remove(folder.id) } else { collapsed.insert(folder.id) }
                }
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: "chevron.right").font(.caption.bold()).rotationEffect(.degrees(closed ? 0 : 90))
                        .foregroundStyle(.secondary)
                    Image(systemName: "folder.fill").foregroundStyle(folder.tint)
                    Text(folder.name).font(.headline).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Text(String(count)).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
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
        VStack(spacing: 0) {
            StudySearch(prompt: "Search sessions or folders", text: $search)
                .padding(.horizontal, width == .regular ? 28 : 19).padding(.bottom, 8)
            libraryList
        }
    }

    private var libraryList: some View {
        List {
            if let error { Text(error).foregroundStyle(.red) }
            if let lessons {
                if search.isEmpty {
                    if folders != nil {
                        HStack {
                            Text("Folders").font(.title2.bold()).foregroundStyle(StudyStyle.ink).accessibilityAddTraits(.isHeader)
                            Spacer()
                            Button { editing = .create(nil) } label: {
                                Label("New folder", systemImage: "folder.badge.plus").frame(minHeight: 44)
                            }.buttonStyle(.borderless)
                        }.listRowBackground(Color.clear).listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: 0, leading: 19, bottom: 0, trailing: 19))
                    } else { Text("Folders unavailable. Check the desktop app.").foregroundStyle(.secondary) }
                    if lessons.isEmpty { Text("Use + to start a lesson.") }
                    ForEach(LibraryRow.rows(lessons, folders ?? [], collapsed: collapsed)) { row in
                        switch row {
                        case .folder(let folder, let depth, let count): folderRow(folder, depth: depth, count: count)
                        case .lesson(let item, let depth): lessonLink(item, depth: depth)
                        case .unfiled: Label("Unfiled", systemImage: "tray").font(.headline).foregroundStyle(.secondary)
                        }
                    }.listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 2, leading: 19, bottom: 2, trailing: 14))
                } else {
                    let visible = lessons.filter { $0.title.localizedCaseInsensitiveContains(search)
                        || folder(for: $0)?.path.localizedCaseInsensitiveContains(search) == true }
                    if visible.isEmpty { Text("No matching sessions.") }
                    ForEach(visible) { item in lessonLink(item, depth: 0, showPath: true) }.listRowBackground(Color.clear)
                }
            } else if error == nil { ProgressView() }
        }.listStyle(.plain).scrollContentBackground(.hidden).scrollDismissesKeyboard(.interactively)
        .refreshable { await load() }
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
            reasoning = result.reasoning
            error = nil
        } catch { if !Task.isCancelled && sequence == libraryRequest { self.error = error.localizedDescription } }
    }

    /// Everything else to practise, also when the card shows something different.
    private var practiceMenu: some View {
        Menu {
            Button { begin("practice") } label: { Label("Practice", systemImage: "pencil.and.outline"); Text("Name a topic or bring your own problem") }
            if let report, report.mix.count > 1 {
                Button { begin("practice", report.mix) } label: { Label("Mix lessons", systemImage: "shuffle"); Text("Problems across your lessons") }
            }
            Button { path.append("review") } label: { Label("Review cards", systemImage: "rectangle.stack.fill"); Text("Short answers from memory") }
            Button { Task { await openReview() } } label: {
                Label("Reasoning review", systemImage: "point.3.connected.trianglepath.dotted")
                Text(reasoningDetail)
            }.disabled(reasoning?.token == nil)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "square.grid.2x2").font(.title2).foregroundStyle(StudyStyle.accent)
                    .frame(width: 32).accessibilityHidden(true)
                Text("More ways to practise").font(.headline).foregroundStyle(StudyStyle.ink)
                Spacer(minLength: 0)
                if openingReview { ProgressView() }
                else { Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(StudyStyle.secondary) }
            }.frame(minHeight: 54).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(error != nil || openingReview || starting != nil)
    }

    private func run(_ step: NextStep) async {
        guard starting == nil, error == nil else { return }
        startError = nil
        switch step.kind {
        case "lesson": if let id = step.id { path.append(id) }
        case "cards": path.append("review")
        case "start": begin("teach")
        default:
            starting = step
            defer { starting = nil }
            var body: [String: Any] = ["action": "start-next", "kind": step.kind]
            if let id = step.id {
                body["id"] = id
                body["title"] = step.title
                body["label"] = step.label
                body["question"] = step.question ?? NSNull() as Any
                // What is written here but not sent goes along with the question that steps aside.
                if let question = step.question, let text = Drafts.load(id, question)?.text, !text.isEmpty { body["draft"] = text }
            }
            do {
                let opened = try await client.send(Created.self, body)
                if step.kind == "practice" || step.kind == "review" {
                    openedPractice.insert(opened.id)
                    await load()
                }
                if path.isEmpty { path.append(opened.id) }
            } catch {
                await loadStudy()
                startError = error.localizedDescription
            }
        }
    }

    private func openReview() async {
        guard !openingReview, let token = reasoning?.token else { return }
        openingReview = true
        startError = nil
        defer { openingReview = false }
        do {
            let created = try await client.send(Created.self, ["action": "start-reasoning", "token": token])
            openedPractice.insert(created.id)
            await load()
            if path.isEmpty { path.append(created.id) }
        } catch {
            await load()
            startError = error.localizedDescription
        }
    }

    private func create() async {
        guard !saving, sourceDraft.ready else { return }
        createError = nil
        saving = true
        defer { saving = false }
        do {
            // The server caps session titles at 200 UTF-16 units. The full goal is the first message.
            let goal = selection.isEmpty ? title.trimmingCharacters(in: .whitespacesAndNewlines) : selection.count > 1 ? "Mixed practice"
                : String((report?.concepts.first { $0.id == selection[0] }?.name ?? "Independent practice").prefix(95))
            let label = String(decoding: goal.utf16.prefix(200), as: UTF16.self)
            var payload: [String: Any] = ["action": "create", "title": label, "kind": kind]
            if kind == "teach", let targetDate { payload["targetDate"] = targetDate }
            if let tutorModel { payload["tutorModel"] = tutorModel.payload }
            sourceDraft.apply(to: &payload)
            if kind == "practice" && !selection.isEmpty { payload["concepts"] = selection }
            // The learner wrote a goal, not a name. The tutor finds a better one.
            if kind == "practice" { payload["named"] = false }
            let created = try await client.send(Created.self, payload)
            opening = Opening(id: created.id, goal: selection.isEmpty ? goal : nil)
            creating = false
            title = ""
            createError = nil
            await load()
            path.append(created.id)
            skippedSources = created.skippedSources ?? []
        } catch { createError = error.localizedDescription }
    }
}
