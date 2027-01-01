import SwiftUI
import UniformTypeIdentifiers

struct LessonSource: Decodable, Identifiable {
    let path: String
    let directory: Bool
    var id: String { path }
    var name: String {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? path
    }
    var payload: [String: Any] { ["path": path, "directory": directory] }
}

struct SourceDefaults: Decodable {
    let sources: [LessonSource]
    let revision: String
    let unavailable: [String]?
}

struct SourceDraft {
    var folderID: String?
    var revision: String?
    var items: [LessonSource] = []
    var unavailable: [String] = []
    var uploading = false
    var ready: Bool { !uploading && (folderID == nil || revision != nil) }
    mutating func load(_ defaults: SourceDefaults, editingDefaults: Bool) {
        unavailable = defaults.unavailable ?? []
        items = defaults.sources.filter { editingDefaults || !unavailable.contains($0.path) }
        revision = defaults.revision
    }
    mutating func add(_ source: LessonSource) {
        unavailable.removeAll { $0 == source.path }
        if !items.contains(where: { $0.id == source.id }) { items.append(source) }
    }
    func apply(to payload: inout [String: Any]) {
        if let folderID { payload["folderId"] = folderID }
        if let revision { payload["sourceRevision"] = revision }
        if folderID != nil || !items.isEmpty { payload["sources"] = items.map(\.payload) }
    }
}

struct SourceRow: View {
    let source: LessonSource
    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 3) {
                Text(source.name).foregroundStyle(.primary)
                Text(source.path).font(.caption).foregroundStyle(.secondary).lineLimit(2).truncationMode(.middle)
            }
        } icon: { Image(systemName: source.directory ? "folder" : "doc") }
    }
}

struct FolderDefaults: View {
    let client: Client
    let folder: SessionFolder
    @State private var draft: SourceDraft
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var issue: String?

    init(client: Client, folder: SessionFolder) {
        self.client = client
        self.folder = folder
        _draft = State(initialValue: SourceDraft(folderID: folder.id))
    }

    var body: some View {
        NavigationStack {
            SourceForm(client: client, draft: $draft, folders: nil, submissionError: $issue) {
                Section {
                    FolderLabel(folder: folder)
                    Text("New lessons and practice sessions in this folder start with these sources.").foregroundStyle(.secondary)
                }
            } actions: { EmptyView() }
            .disabled(saving)
            .navigationTitle("Default sources")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving || draft.uploading) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(!draft.ready || saving)
                }
            }
        }.interactiveDismissDisabled(saving || draft.uploading)
    }

    private func save() async {
        guard !saving, draft.ready, let revision = draft.revision else { return }
        issue = nil
        saving = true
        defer { saving = false }
        do {
            _ = try await client.send(SourceDefaults.self, ["action": "save-folder-sources", "folderId": folder.id,
                                                           "revision": revision, "sources": draft.items.map(\.payload)])
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private let lessonFileTypes: [UTType] = [.pdf, .plainText, .png, .jpeg, .gif, .webP, .bmp] +
    ["md", "markdown", "rst", "org", "adoc", "tex"].compactMap { UTType(filenameExtension: $0) }

struct SourceForm<Intro: View, Actions: View>: View {
    let client: Client
    @Binding var draft: SourceDraft
    let folders: [SessionFolder]?
    @Binding var submissionError: String?
    var enabled = true
    @ViewBuilder let intro: () -> Intro
    @ViewBuilder let actions: () -> Actions
    @State private var issue: String?
    @State private var picking = false
    @State private var browsing = false
    @State private var reload = 0

    var body: some View {
        // A single presenter survives lazy row creation, removal and scrolling.
        Form {
            intro()
            if enabled { fields } else if let issue { Text(issue).foregroundStyle(.red) }
            if let submissionError { Text(submissionError).foregroundStyle(.red) }
            actions()
        }
        .sheet(isPresented: $browsing) { HostBrowser(client: client, draft: $draft) }
        .fileImporter(isPresented: $picking, allowedContentTypes: lessonFileTypes, allowsMultipleSelection: true) { result in
            Task { await copy(result) }
        }
        .task(id: (draft.folderID ?? "") + ":\(reload)") {
            submissionError = nil
            issue = nil
            guard let id = draft.folderID, draft.revision == nil else { return }
            do {
                let value = try await client.send(SourceDefaults.self, ["action": "folder-sources", "folderId": id])
                guard !Task.isCancelled, draft.folderID == id else { return }
                draft.load(value, editingDefaults: folders == nil)
            } catch { if !Task.isCancelled { issue = error.localizedDescription } }
        }
    }

    @ViewBuilder private var fields: some View {
        if let folders {
            Picker("Session folder", selection: Binding(get: { draft.folderID ?? "" }, set: { id in
                draft = SourceDraft(folderID: id.isEmpty ? nil : id)
            })) {
                Text("Automatic").tag("")
                if let id = draft.folderID, !folders.contains(where: { $0.id == id }) {
                    Text("Selected folder").tag(id)
                }
                ForEach(folders) { folder in Text(folder.path).tag(folder.id) }
            }.disabled(draft.uploading)
        }
        Section {
            if draft.uploading { ProgressView("Copying to the server…") }
            else if !draft.ready && issue == nil { ProgressView("Loading sources…") }
            if let issue { Text(issue).foregroundStyle(.red) }
            if folders != nil && !draft.unavailable.isEmpty {
                DisclosureGroup("Skipping \(draft.unavailable.count) unavailable for this session") {
                    ForEach(draft.unavailable, id: \.self) { path in Text(path).font(.caption) }
                }
            }
            ForEach(draft.items) { item in
                HStack {
                    VStack(alignment: .leading) {
                        SourceRow(source: item)
                        if folders == nil && draft.unavailable.contains(item.path) {
                            Text("Unavailable on this computer").font(.caption).foregroundStyle(.red)
                        }
                    }
                    Spacer()
                    Button(role: .destructive) { draft.items.removeAll { $0.id == item.id } } label: {
                        Image(systemName: "minus.circle").frame(width: 36, height: 36)
                    }.buttonStyle(.borderless).accessibilityLabel("Remove " + item.name)
                }
            }
            Group {
                Button { browsing = true } label: { Label("Browse server files", systemImage: "desktopcomputer") }
                Button { picking = true } label: { Label("Copy from Files", systemImage: "doc.badge.plus") }
                    .disabled(draft.items.count >= 64)
            }.disabled(!draft.ready)
            if draft.folderID != nil {
                Button("Reload defaults") { draft = SourceDraft(folderID: draft.folderID); reload += 1 }
            }
        } header: {
            Text(folders == nil ? "Sources" : "Session sources")
        } footer: {
            Text((folders == nil ? "" : "Changes apply to this session only. Switching folders replaces this list. ") +
                 "Server files stay linked. Copies from Files stay on the server even if removed here. PDF, text and images up to 25 MiB each.")
        }
        .disabled(draft.uploading)
    }

    private func copy(_ result: Result<[URL], Error>) async {
        guard !draft.uploading else { return }
        draft.uploading = true
        issue = nil
        defer { draft.uploading = false }
        do {
            let urls = try result.get()
            guard urls.count + draft.items.count <= 64 else { throw Failure(error: "Choose up to 64 sources.") }
            for url in urls {
                let source = try await client.copySource(url)
                draft.add(source)
            }
        } catch { issue = error.localizedDescription }
    }
}

private struct HostBrowser: View {
    struct Page: Decodable { let entries: [LessonSource]; let next: Int? }
    let client: Client
    @Binding var draft: SourceDraft
    @Environment(\.dismiss) private var dismiss
    @State private var trail: [LessonSource] = []
    @State private var entries: [LessonSource] = []
    @State private var next: Int?
    @State private var loading = false
    @State private var issue: String?
    @State private var retry = 0

    var body: some View {
        NavigationStack {
            List {
                if let folder = trail.last {
                    Section {
                        SourceRow(source: folder)
                        toggle(folder, label: "Use this folder")
                    }
                }
                Section {
                    ForEach(entries) { item in
                        if item.directory {
                            Button { navigate(item) } label: {
                                HStack { Label(item.name, systemImage: "folder"); Spacer(); Image(systemName: "chevron.right") }
                            }
                        } else { toggle(item, label: item.name) }
                    }
                    if loading { ProgressView() }
                    else if let issue {
                        Text(issue).foregroundStyle(.red)
                        Button("Retry") { Task { await load(next ?? 0) } }
                    } else if let next { Button("Show more") { Task { await load(next) } } }
                    else if entries.isEmpty { Text("No accessible items here.").foregroundStyle(.secondary) }
                } header: { Text(trail.isEmpty ? "Home and drives" : "Contents") }
            }
            .navigationTitle("Server files · \(draft.items.count) selected")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !trail.isEmpty {
                    ToolbarItem(placement: .topBarLeading) { Button("Back", systemImage: "chevron.left") { navigate(nil) } }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task(id: retry) { await load(0) }
        }
    }

    private func toggle(_ item: LessonSource, label: String) -> some View {
        let selected = draft.items.contains { $0.id == item.id }
        return Button {
            if selected { draft.items.removeAll { $0.id == item.id } }
            else { draft.add(item) }
        } label: {
            HStack {
                Label(label, systemImage: item.directory ? "folder.badge.plus" : "doc")
                Spacer()
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
            }
        }.disabled(!selected && draft.items.count >= 64)
            .accessibilityValue(selected ? "Selected" : "Not selected")
    }

    private func navigate(_ item: LessonSource?) {
        if let item { trail.append(item) } else { _ = trail.popLast() }
        entries = []
        next = nil
        retry += 1
    }

    private func load(_ offset: Int) async {
        let version = retry
        loading = true
        issue = nil
        defer { if version == retry { loading = false } }
        do {
            var body: [String: Any] = ["action": "browse-sources", "offset": offset]
            if let folder = trail.last { body["path"] = folder.path }
            let page = try await client.send(Page.self, body)
            guard version == retry, !Task.isCancelled else { return }
            if offset == 0 { entries = [] }
            for row in page.entries where !entries.contains(where: { $0.id == row.id }) { entries.append(row) }
            next = page.next
        } catch { if version == retry && !Task.isCancelled { issue = error.localizedDescription } }
    }
}
