import SwiftUI

extension SessionFolder {
    var tint: Color {
        switch accent {
        case "indigo": .indigo
        case "orange": .orange
        case "pink": .pink
        case "blue": .blue
        case "purple": .purple
        default: StudyStyle.accent
        }
    }
}

struct FolderLabel: View {
    let folder: SessionFolder
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "folder.fill").foregroundStyle(folder.tint).accessibilityHidden(true)
            Text(folder.path).lineLimit(1).truncationMode(.middle)
        }.font(.caption.weight(.medium)).foregroundStyle(.secondary)
    }
}

enum SessionEdit: Identifiable {
    case rename(String, String)
    case move(String, String, String?)
    case create(SessionFolder?)
    case renameFolder(SessionFolder)

    var id: String {
        switch self {
        case .rename(let id, _): "rename-" + id
        case .move(let id, _, _): "move-" + id
        case .create(let parent): "create-" + (parent?.id ?? "")
        case .renameFolder(let folder): "folder-" + folder.id
        }
    }

    var heading: String {
        switch self {
        case .rename: "Rename session"
        case .move: "Move to folder"
        case .create(let parent): parent == nil ? "New folder" : "New subfolder"
        case .renameFolder: "Rename folder"
        }
    }

    var original: String {
        switch self {
        case .rename(_, let title): title
        case .renameFolder(let folder): folder.name
        default: ""
        }
    }

    func payload(name: String, destination: String?) -> [String: Any] {
        switch self {
        case .rename(let id, let old):
            return ["action": "rename-session", "id": id, "name": name, "previous": old]
        case .move(let id, _, let old):
            return ["action": "move-session", "id": id, "parentId": destination ?? NSNull() as Any,
                    "previous": old ?? NSNull() as Any]
        case .create(let parent):
            return ["action": "create-folder", "name": name, "parentId": parent?.id ?? NSNull() as Any]
        case .renameFolder(let folder):
            return ["action": "rename-folder", "id": folder.id, "name": name, "previous": folder.name]
        }
    }
}

struct SessionActions: View {
    let id: String
    let title: String
    let folderId: String?
    let canMove: Bool
    let edit: (SessionEdit) -> Void

    var body: some View {
        Button { edit(.rename(id, title)) } label: { Label("Rename session", systemImage: "pencil") }
            .tint(.indigo)
        if canMove {
            Button { edit(.move(id, title, folderId)) } label: { Label("Move to folder", systemImage: "folder") }
                .tint(.teal)
        }
    }
}

struct SessionEditor: View {
    let client: Client
    let edit: SessionEdit
    let reload: () async -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var name = ""
    @State private var saving = false
    @State private var error: String?
    @State private var filter = ""
    @State private var destinations: [SessionFolder]?
    @State private var loadError: String?

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var valid: Bool { !trimmed.isEmpty && trimmed != edit.original && !saving }

    var body: some View {
        NavigationStack {
            Group {
                if case .move(let id, let title, let current) = edit {
                    List {
                        if let error { Text(error).foregroundStyle(.red) }
                        if let loadError {
                            Text(loadError).foregroundStyle(.red)
                            Button("Retry") { Task { await loadFolders(id, current) } }
                        } else if let destinations {
                            Section {
                                destination(nil, current)
                                ForEach(destinations.filter { filter.isEmpty || $0.path.localizedCaseInsensitiveContains(filter) }) {
                                    destination($0, current)
                                }
                            } header: { Text(title).textCase(nil) }
                            if destinations.isEmpty {
                                Text("Create a folder in Library to organize this session.").foregroundStyle(.secondary)
                            }
                        } else { ProgressView("Loading folders…") }
                    }.searchable(text: $filter, prompt: "Find a folder")
                        .task { await loadFolders(id, current) }
                } else {
                    Form {
                        if case .create(let parent?) = edit { FolderLabel(folder: parent) }
                        TextField(edit.heading, text: $name, axis: .vertical)
                            .lineLimit(1...4).focused($focused).disabled(saving)
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                    .onAppear { name = edit.original; focused = true }
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Save") { save(nil) }.disabled(!valid)
                        }
                    }
                }
            }
            .navigationTitle(edit.heading).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
            }
            .overlay { if saving { ProgressView().padding().background(.regularMaterial, in: Capsule()) } }
        }.interactiveDismissDisabled(saving).presentationDetents([.medium, .large])
    }

    // The library normally stops polling inside a lesson. A destination may
    // have been created or renamed in the desktop app without changing this lesson.
    private func loadFolders(_ id: String, _ current: String?) async {
        loadError = nil
        destinations = nil
        do {
            let library = try await client.send(Library.self)
            try Task.checkCancellation()
            guard let folders = library.folders else { throw Failure(error: "Check folders in the desktop app.") }
            guard let item = library.lessons.first(where: { $0.id == id }), item.folderId == current else {
                loadError = "This session moved or was removed. Close and reopen the editor."
                await reload()
                return
            }
            destinations = folders
        } catch { if !Task.isCancelled { loadError = error.localizedDescription } }
    }

    private func destination(_ folder: SessionFolder?, _ current: String?) -> some View {
        Button { save(folder?.id) } label: {
            HStack {
                Image(systemName: folder == nil ? "tray" : "folder.fill").foregroundStyle(folder?.tint ?? Color.secondary)
                Text(folder?.path ?? "Unfiled").foregroundStyle(.primary)
                Spacer()
                if folder?.id == current { Image(systemName: "checkmark") }
            }.padding(.vertical, 6).contentShape(Rectangle())
        }.disabled(saving || folder?.id == current)
    }

    private func save(_ destination: String?) {
        guard !saving else { return }
        saving = true
        error = nil
        Task {
            do {
                _ = try await client.send(Receipt.self, edit.payload(name: trimmed, destination: destination))
                await reload()
                dismiss()
            } catch {
                self.error = error.localizedDescription
                saving = false
                await reload()
            }
        }
    }
}

// Flatten only visible branches so SwiftUI can retain stable row identities
// while sessions move or change title. Search never alters disclosure state.
enum LibraryRow: Identifiable {
    case folder(SessionFolder, Int, Int)
    case lesson(Lesson, Int)
    case unfiled
    var id: String {
        switch self {
        case .folder(let f, _, _): "folder-" + f.id
        case .lesson(let l, _): "lesson-" + l.id
        case .unfiled: "unfiled"
        }
    }

    static func rows(_ lessons: [Lesson], _ folders: [SessionFolder], collapsed: Set<String>) -> [LibraryRow] {
        let children = Dictionary(grouping: folders, by: \.parentId)
        let groups = Dictionary(grouping: lessons, by: \.folderId)
        var result: [LibraryRow] = []
        func append(_ parent: String?, _ depth: Int) -> Int {
            let direct = groups[parent] ?? []
            var count = direct.count
            for folder in children[parent] ?? [] {
                let start = result.count
                result.append(.folder(folder, depth, 0))
                let total = append(folder.id, depth + 1)
                result[start] = .folder(folder, depth, total)
                if collapsed.contains(folder.id) { result.removeSubrange((start + 1)...) }
                count += total
            }
            if parent == nil && !folders.isEmpty && !direct.isEmpty { result.append(.unfiled) }
            result += direct.map { .lesson($0, depth) }
            return count
        }
        _ = append(nil, 0)
        return result
    }
}
