import SwiftUI

struct TutorChoice: Decodable, Equatable {
    let provider, id: String
    var thinkingLevel: String?

    var label: String { [provider, id, thinkingLevel].compactMap { $0 }.joined(separator: " · ") }
    var payload: [String: String] {
        var value = ["provider": provider, "id": id]
        value["thinkingLevel"] = thinkingLevel
        return value
    }
}

struct TutorCatalog: Decodable {
    struct Model: Decodable {
        let provider, id, name, preferredLevel: String
        let supportedLevels: [String]

        func matches(_ choice: TutorChoice?) -> Bool { choice?.provider == provider && choice?.id == id }
        func choice(using level: String?) -> TutorChoice {
            TutorChoice(provider: provider, id: id, thinkingLevel: level.flatMap { supportedLevels.contains($0) ? $0 : nil } ?? preferredLevel)
        }
    }
    let models: [Model]
    let tutorModel: TutorChoice?
    let modelVersion: String
}

struct TutorModelPicker: View {
    let client: Client
    let chatID: String?
    let draft: TutorChoice?
    let onSave: (TutorChoice) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: TutorCatalog?
    @State private var selection: TutorChoice?
    @State private var query = ""
    @State private var error: String?
    @State private var saving = false
    @State private var retry = 0

    private var selected: TutorCatalog.Model? { catalog?.models.first { $0.matches(selection) } }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Section {
                        Text(error).foregroundStyle(.red)
                        Button("Reload models") { retry += 1 }
                    }
                }
                if let catalog {
                    if let selected {
                        Section {
                            LabeledContent("Tutor", value: selected.name)
                            if selected.supportedLevels.count > 1 {
                                Picker("Thinking", selection: Binding(get: { selection?.thinkingLevel ?? selected.preferredLevel },
                                    set: { selection?.thinkingLevel = $0 })) {
                                    ForEach(selected.supportedLevels, id: \.self) { Text($0).tag($0) }
                                }
                            }
                        } footer: {
                            Text("Applies to this session on all devices. The selected provider may charge for use.")
                        }
                    } else if let selection {
                        Text("Unavailable · \(selection.label)").foregroundStyle(.secondary)
                    }
                    if catalog.models.isEmpty {
                        Text("Configure a supported model in Settings first.")
                    } else {
                        let matches = catalog.models.filter { query.isEmpty || [$0.name, $0.id, $0.provider].joined(separator: " ").localizedCaseInsensitiveContains(query) }
                        if matches.isEmpty { Text("No matching models").foregroundStyle(.secondary) }
                        ForEach(Set(matches.map(\.provider)).sorted(), id: \.self) { provider in
                            Section(provider) {
                                ForEach(matches.filter { $0.provider == provider }, id: \.id) { model in
                                    Button {
                                        selection = model.choice(using: selection?.thinkingLevel)
                                        query = ""
                                    } label: {
                                        HStack {
                                            VStack(alignment: .leading) {
                                                Text(model.name).foregroundStyle(.primary)
                                                if model.name != model.id { Text(model.id).font(.caption).foregroundStyle(.secondary) }
                                            }
                                            Spacer()
                                            if model.matches(selection) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                                        }.contentShape(Rectangle())
                                    }.buttonStyle(.plain)
                                        .accessibilityAddTraits(model.matches(selection) ? .isSelected : [])
                                }
                            }
                        }
                    }
                } else if error == nil { ProgressView("Loading models…") }
            }
            .disabled(saving)
            .searchable(text: $query, prompt: "Model or provider")
            .navigationTitle("Tutor model").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() }
                    else { Button("Save") { save() }.disabled(selected == nil || error != nil) }
                }
            }
            .task(id: retry) {
                catalog = nil
                error = nil
                var params = ["view": "models"]
                params["id"] = chatID
                do {
                    let result = try await client.send(TutorCatalog.self, query: params)
                    guard !Task.isCancelled else { return }
                    let current = draft ?? result.tutorModel
                    selection = result.models.first { $0.matches(current) }?.choice(using: current?.thinkingLevel) ?? current
                    catalog = result
                } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
        }.interactiveDismissDisabled(saving)
    }

    private func save() {
        guard !saving, let selection, let catalog, selected != nil else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                if let chatID {
                    _ = try await client.send(Receipt.self, ["action": "set-tutor-model", "id": chatID,
                        "modelVersion": catalog.modelVersion, "tutorModel": selection.payload])
                }
                await onSave(selection)
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}
