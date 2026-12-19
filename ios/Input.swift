import SwiftUI
import Speech
import AVFoundation
import PDFKit
import Vision
import UniformTypeIdentifiers
import PhotosUI

// Only reviewed draft text reaches the host. File URLs and originals stay on the device.
enum StudyDocument {
    static func read(_ url: URL) throws -> String {
        let granted = url.startAccessingSecurityScopedResource()
        defer { if granted { url.stopAccessingSecurityScopedResource() } }
        let info = try url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
        guard let bytes = info.fileSize, bytes <= 20_000_000 else { throw Failure(error: "Choose a file under 20 MB.") }
        if info.contentType?.conforms(to: .pdf) == true {
            guard let doc = PDFDocument(url: url), !doc.isLocked, doc.pageCount <= 250 else {
                throw Failure(error: "Choose an unlocked PDF with up to 250 pages.")
            }
            var result = ""
            for i in 0..<doc.pageCount {
                result += (doc.page(at: i)?.string ?? "") + "\n"
                if result.utf16.count > 30_000 { break }
            }
            return result
        }
        let data = try Data(contentsOf: url)
        if info.contentType?.conforms(to: .image) == true { return try recognize(data) }
        guard let text = String(data: data, encoding: .utf8) else { throw Failure(error: "Choose UTF-8 text.") }
        return text
    }

    static func recognize(_ data: Data) throws -> String {
        guard data.count <= 20_000_000 else { throw Failure(error: "Choose an image under 20 MB.") }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.automaticallyDetectsLanguage = true
        try VNImageRequestHandler(data: data).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }
}

// On-device recognition can restart its partial transcript after a pause.
// Replace revisions within one phrase, retaining earlier, disjoint phrases.
struct SpeechBuffer {
    private var prefix = ""
    private var phrase = ""
    private var lastEnd: TimeInterval = 0
    private var updated: TimeInterval = 0

    mutating func receive(_ text: String, start: TimeInterval?, end: TimeInterval?, now: TimeInterval) -> String {
        let next = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !next.isEmpty else { return prefix + phrase }
        let current = prefix + phrase
        if !prefix.isEmpty && next.lowercased().hasPrefix(prefix.lowercased()) {
            prefix = "" // The recognizer returned to cumulative results.
        } else if !phrase.isEmpty && !next.lowercased().hasPrefix(phrase.lowercased()) {
            let disjoint = lastEnd > 0 && (start ?? 0) >= lastEnd
            // A late correction (including spoken numbers becoming digits)
            // can arrive after Stop. Silence alone does not imply a reset.
            let words = phrase.lowercased().split { !$0.isLetter && !$0.isNumber }
            let incoming = next.lowercased().split { !$0.isLetter && !$0.isNumber }
            let common = zip(words, incoming).prefix { $0 == $1 }.count
            let rewound = lastEnd > 0 && (end ?? lastEnd) < lastEnd * 0.75
            let restarted = common == 0 || (rewound && incoming.count < words.count && common <= 1)
            if disjoint || (now - updated >= 1.5 && restarted) { prefix = current + " " }
        }
        phrase = next
        lastEnd = end ?? 0
        updated = now
        return prefix + phrase
    }
}

@MainActor
final class VoiceDraft: ObservableObject {
    @Published var active = false
    @Published var partial = ""
    @Published var error: String?
    private let engine = AVAudioEngine()
    private var recognition: SFSpeechRecognitionTask?
    private var stream: SFSpeechAudioBufferRecognitionRequest?
    private var generation = 0
    private var buffer = SpeechBuffer()
    @Published var finishing = false

    func start() async {
        guard !active else { return }
        generation += 1
        let token = generation
        active = true
        buffer = SpeechBuffer()
        partial = ""
        error = nil
        let authorization = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard token == generation else { return }
        guard authorization == .authorized, await AVAudioApplication.requestRecordPermission(),
              let recognizer = SFSpeechRecognizer(), recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
            if token == generation {
                error = "On-device dictation is unavailable. Check microphone and speech permissions or use keyboard dictation."
                stop()
            }
            return
        }
        guard token == generation else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement)
            try session.setActive(true)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0 && format.channelCount > 0 else { throw Failure(error: "Microphone unavailable.") }
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            stream = request
            try engine.start()
            recognition = recognizer.recognitionTask(with: request) { [weak self] result, failure in
                let transcript = result?.bestTranscription.formattedString
                let segments = result?.bestTranscription.segments
                let start = segments?.first?.timestamp
                let end = segments?.last.map { $0.timestamp + $0.duration }
                let final = result?.isFinal == true
                Task { @MainActor in
                    guard let self, self.generation == token else { return }
                    if let transcript {
                        self.partial = self.buffer.receive(transcript, start: start, end: end, now: Date().timeIntervalSinceReferenceDate)
                    }
                    if failure != nil && self.partial.isEmpty { self.error = "No speech recognized. Try again." }
                    if failure != nil || final { self.stop() }
                }
            }
        } catch { self.error = error.localizedDescription; stop() }
    }

    // A user stop flushes pending audio. Keep partial results if the OS
    // never sends a final callback, and tear down immediately on background.
    func finish() {
        guard active, !finishing else { return }
        guard stream != nil else { stop(); return }
        finishing = true
        let token = generation
        endAudio()
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if self?.generation == token { self?.stop() }
        }
    }

    private func endAudio() {
        if let stream {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            stream.endAudio()
            self.stream = nil
        }
    }

    func stop() {
        guard active else { return }
        generation += 1
        finishing = false
        endAudio()
        recognition?.cancel()
        recognition = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        active = false
    }
}

struct DraftTools: View {
    @Binding var draft: String
    @Binding var working: Bool
    @Binding var preview: String
    @Binding var issue: String?
    let write: (() -> Void)?
    @Environment(\.scenePhase) private var phase
    @StateObject private var voice = VoiceDraft()
    @State private var document = false
    @State private var photo: PhotosPickerItem?
    @State private var importing = false
    @State private var choose = false
    @State private var pending: String?

    var body: some View {
        ZStack {
            if voice.active {
                Button { voice.finish() } label: { Label("Stop dictation", systemImage: "stop.circle.fill").foregroundStyle(.red) }.disabled(voice.finishing)
            } else if importing { ProgressView() }
            else {
                Menu {
                    if let write { Button(action: write) { Label("Write in notebook", systemImage: "pencil.tip") } }
                    Button { Task { await voice.start() } } label: { Label("Dictate", systemImage: "mic") }
                    Button { document = true } label: { Label("Attach text from file or PDF", systemImage: "paperclip") }
                    Button { choose = true } label: { Label("Read text from photo", systemImage: "photo") }
                } label: { Label("Input options", systemImage: "plus.circle.fill") }
            }
        }.font(.title2).labelStyle(.iconOnly).frame(minWidth: 42, minHeight: 44)
        .fileImporter(isPresented: $document, allowedContentTypes: [.plainText, .pdf, .image, .sourceCode]) { result in
            do {
                let url = try result.get()
                Task { await attach { try StudyDocument.read(url) } }
            } catch { issue = error.localizedDescription }
        }
        .photosPicker(isPresented: $choose, selection: $photo, matching: .images)
        .onChange(of: photo) { _, value in
            guard let value else { return }
            Task {
                await attach {
                    guard let data = try await value.loadTransferable(type: Data.self) else { throw Failure(error: "Photo unavailable.") }
                    return try StudyDocument.recognize(data)
                }
                photo = nil
            }
        }
        .onChange(of: voice.active) { _, active in
            working = active
            preview = active ? "Listening…" : ""
            if !active { finishVoice() }
        }
        .onChange(of: voice.partial) { _, value in if voice.active && !value.isEmpty { preview = value } }
        .onChange(of: phase) { _, value in if value == .background { voice.stop() } }
        .onDisappear { voice.stop(); finishVoice(); working = false; preview = "" }
        .alert("Insert extracted text?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
               presenting: pending) { extracted in
            Button("Insert") { draft += (draft.isEmpty ? "" : "\n\n") + extracted }
            Button("Cancel", role: .cancel) {}
        } message: { extracted in Text("Review the text before sending. Only text is included.\n\n" + String(extracted.prefix(220))) }
    }

    private func finishVoice() {
        if let error = voice.error { issue = error; voice.error = nil }
        if !voice.partial.isEmpty {
            draft += (draft.isEmpty ? "" : " ") + voice.partial
            voice.partial = ""
        }
    }

    private func attach(_ read: @escaping @Sendable () async throws -> String) async {
        issue = nil
        importing = true
        working = true
        defer { importing = false; working = false }
        do {
            let input = try await Task.detached { try await read() }.value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !input.isEmpty else { throw Failure(error: "No text found. Use a photo of a scanned page instead.") }
            guard (draft + input).utf16.count <= 31_990 && input.utf16.count <= 30_000 else {
                throw Failure(error: "This document is too long. Choose an excerpt under 30,000 characters.")
            }
            pending = input
        } catch { issue = error.localizedDescription }
    }
}
