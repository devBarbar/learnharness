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
                Label("Connect to Tailscale with the same account as your Windows PC.", systemImage: "network")
                Label("On Windows, open Settings → iPad companion. Under iPhone and iPad app, choose Get code.", systemImage: "desktopcomputer")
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
    @State private var path: [String] = []
    @State private var error: String?
    @State private var search = ""
    @State private var creating = false
    @State private var signingOut = false
    @State private var title = ""
    @State private var kind = "teach"
    @State private var saving = false
    @State private var createError: String?
    @State private var reasoning: ReasoningQueue?
    @State private var startingReview = false
    @State private var reviewError: String?
    @State private var libraryRequest = 0

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if let error {
                    Section {
                        Text(error).foregroundStyle(.red)
                        Button("Reconnect") { Task { await load() } }
                        Button("Pair again") { signingOut = true }
                    }
                }
                if search.isEmpty {
                    Section {
                        if let queue = reasoning {
                            Button {
                                Task { await openReasoning(queue) }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 6) {
                                        Label("Spaced reasoning", systemImage: "point.3.connected.trianglepath.dotted").font(.headline)
                                        Group {
                                            if queue.token != nil {
                                                Text("\(queue.due) due · \(queue.fresh) new")
                                            } else if let next = queue.nextDate {
                                                Text("Next review \(next)")
                                            } else {
                                                Text("Available after lessons with reasoning chains")
                                            }
                                        }.font(.subheadline).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if startingReview { ProgressView() }
                                    else if queue.token != nil { Text(queue.resume ? "Resume" : "Start").bold() }
                                }.padding(.vertical, 6)
                            }.disabled(startingReview || queue.token == nil || error != nil).tint(.teal)
                            if queue.canDefer == true {
                                Button("Skip until tomorrow") {
                                    Task { await openReasoning(queue, postpone: true) }
                                }.disabled(startingReview || error != nil)
                            }
                        }
                        if let reviewError { Text(reviewError).foregroundStyle(.red) }
                        NavigationLink(value: "review") {
                            Label("Review flashcards", systemImage: "rectangle.stack.fill")
                                .font(.headline).padding(.vertical, 8).foregroundStyle(.teal)
                        }
                    }
                }
                Section("Sessions") {
                    if let lessons {
                        let visible = lessons.filter { search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) }
                        if visible.isEmpty { Text(search.isEmpty ? "Use + to start a lesson." : "No matching lessons.") }
                        ForEach(visible) { lesson in
                            NavigationLink(value: lesson.id) {
                                VStack(alignment: .leading, spacing: 7) {
                                    Text(lesson.title).font(.headline).lineLimit(3)
                                    HStack {
                                        let practice = lesson.kind == "practice"
                                        Label(practice ? "Practice" : "Lesson", systemImage: practice ? "pencil" : "book")
                                        if lesson.busy { ProgressView().controlSize(.small) }
                                        else if lesson.pending { Text("Your turn").foregroundStyle(.teal).bold() }
                                        Spacer()
                                        if let date = try? Date(lesson.updatedAt, strategy: .iso8601.time(includingFractionalSeconds: true)) {
                                            Text(date, style: .relative)
                                        }
                                    }.font(.caption).foregroundStyle(.secondary)
                                }.padding(.vertical, 6)
                            }
                        }
                    } else if error == nil { ProgressView("Opening library…") }
                }
            }
            .navigationTitle("Learning Harness")
            .searchable(text: $search, prompt: "Search sessions")
            .refreshable { reviewError = nil; await load() }
            .task(id: phase == .active && path.isEmpty) {
                while phase == .active && path.isEmpty && !Task.isCancelled {
                    await load()
                    try? await Task.sleep(for: .seconds(12))
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Text(Client.host)
                        Button("Disconnect", role: .destructive) { signingOut = true }
                    } label: { Label("Connection", systemImage: "desktopcomputer") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { creating = true } label: { Label("Start session", systemImage: "plus") }
                }
            }
            .confirmationDialog("Disconnect this device?", isPresented: $signingOut) {
                Button("Disconnect", role: .destructive) {
                    do { try disconnect() } catch { self.error = error.localizedDescription }
                }
            }
            .sheet(isPresented: $creating) {
                NavigationStack {
                    Form {
                        Picker("Session", selection: $kind) {
                            Text("Lesson").tag("teach")
                            Text("Practice").tag("practice")
                        }.pickerStyle(.segmented)
                        TextField("Session title", text: $title)
                        if let createError { Text(createError).foregroundStyle(.red) }
                        Button("Create session") { Task { await create() } }
                            .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .navigationTitle("New session")
                    .toolbar { Button("Cancel") { creating = false }.disabled(saving) }
                }.interactiveDismissDisabled(saving).presentationDetents([.medium, .large])
            }
            .navigationDestination(for: String.self) { id in
                if id == "review" { Flashcards(client: client) }
                else { Conversation(client: client, id: id, practice: lessons?.first { $0.id == id }?.kind == "practice") }
            }
        }
    }

    private func load() async {
        libraryRequest += 1
        let sequence = libraryRequest
        do {
            let result = try await client.send(Library.self)
            try Task.checkCancellation()
            guard sequence == libraryRequest else { return }
            lessons = result.lessons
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
        saving = true
        defer { saving = false }
        do {
            let created = try await client.send(Created.self, ["action": "create", "title": title, "kind": kind])
            creating = false
            title = ""
            createError = nil
            await load()
            path.append(created.id)
        } catch { createError = error.localizedDescription }
    }
}
