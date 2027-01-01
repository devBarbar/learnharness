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

/// Speech for the lesson's draft. Its words go through `hear`: phrase by phrase with Deepgram, at the end when
/// the device itself listens. It needs no keyboard and goes on between the lesson and its notebook.
@MainActor
final class VoiceDraft: ObservableObject {
    @Published private(set) var active = false {
        // The hand may rest on the page for minutes. A locked screen would end the recording.
        didSet { UIApplication.shared.isIdleTimerDisabled = active }
    }
    @Published private(set) var finishing = false
    /// What the device has understood so far.
    @Published private(set) var partial = ""
    @Published var error: String?
    private let engine = AVAudioEngine()
    private var recognition: SFSpeechRecognitionTask?
    private var stream: SFSpeechAudioBufferRecognitionRequest?
    private var live: Task<Void, Never>?
    private var feed: AsyncStream<Data>.Continuation?
    private var hear: (String) -> Void = { _ in }
    private var ended: [CheckedContinuation<Void, Never>] = []
    private var generation = 0
    private var buffer = SpeechBuffer()

    init() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
        center.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(changedMicrophone), name: .AVAudioEngineConfigurationChange, object: engine)
    }

    /// With `grant` the recording goes to Deepgram, without it stays on the device.
    func start(live grant: (() async throws -> LiveSpeech.Grant)?, hear: @escaping (String) -> Void) async {
        guard !active else { return }
        generation += 1
        let token = generation
        active = true
        buffer = SpeechBuffer()
        partial = ""
        error = nil
        self.hear = hear
        let microphone = await AVAudioApplication.requestRecordPermission()
        guard token == generation else { return }
        guard microphone else { return fail("Allow the microphone for this app in the Settings app to dictate.") }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: grant == nil ? .measurement : .default)
            try session.setActive(true)
            if let grant { try send(grant, token) } else { try await recognize(token) }
        } catch { if token == generation { fail(error.localizedDescription) } }
    }

    private func send(_ grant: @escaping () async throws -> LiveSpeech.Grant, _ token: Int) throws {
        let (audio, feed) = AsyncStream.makeStream(of: Data.self)
        self.feed = feed
        // The microphone is on before the connection is. LiveSpeech keeps what is said meanwhile.
        try capture()
        let speech = LiveSpeech(grant: grant) { [weak self] words in
            if let self, self.generation == token { self.hear(words) }
        }
        live = Task { [weak self] in
            var problem: String?
            do { try await speech.run(audio) } catch { problem = error.localizedDescription }
            guard let self, self.generation == token else { return }
            if let problem { self.fail(problem) } else { self.stop() }
        }
    }

    private func recognize(_ token: Int) async throws {
        let authorization = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard token == generation else { return }
        guard authorization == .authorized,
              let recognizer = SFSpeechRecognizer(), recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
            throw Failure(error: "On-device dictation is unavailable. Check microphone and speech permissions or use keyboard dictation.")
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        stream = request
        try capture()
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
    }

    private func capture() throws {
        let input = engine.inputNode
        input.removeTap(onBus: 0)
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 && format.channelCount > 0 else { throw Failure(error: "Microphone unavailable.") }
        if let feed {
            guard let convert = LiveSpeech.converter(from: format) else { throw Failure(error: "Microphone unavailable.") }
            input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
                if let sound = convert(buffer) { feed.yield(sound) }
            }
        } else if let stream {
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in stream.append(buffer) }
        }
        try engine.start()
    }

    /// Stops listening. The last words still arrive.
    func finish() {
        guard active, !finishing else { return }
        guard stream != nil || feed != nil else { return stop() }
        finishing = true
        endAudio()
        // The system may never send its final result. LiveSpeech always comes to an end.
        guard live == nil else { return }
        let token = generation
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if self?.generation == token { self?.stop() }
        }
    }

    /// Stops listening and waits for the last words. `hear` takes them if the lesson is no longer open.
    func finished(hear: ((String) -> Void)? = nil) async {
        guard active else { return }
        if let hear { self.hear = hear }
        await withCheckedContinuation {
            ended.append($0)
            finish()
        }
    }

    private func endAudio() {
        defer { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        guard stream != nil || feed != nil else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        stream?.endAudio()
        stream = nil
        feed?.finish()
        feed = nil
    }

    private func fail(_ problem: String) {
        error = problem
        stop()
    }

    /// Ends at once. What was understood stays.
    func stop() {
        guard active else { return }
        generation += 1
        finishing = false
        endAudio()
        recognition?.cancel()
        recognition = nil
        live?.cancel()
        live = nil
        if !partial.isEmpty { hear(partial) }
        partial = ""
        hear = { _ in }
        active = false
        let waiting = ended
        ended = []
        waiting.forEach { $0.resume() }
    }

    @objc nonisolated private func interrupted(_ note: Notification) {
        let kind = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        guard kind == AVAudioSession.InterruptionType.began.rawValue else { return }
        Task { @MainActor in finish() }
    }

    // The app has a few seconds left. That is enough for the last words from Deepgram.
    @objc nonisolated private func left() {
        Task { @MainActor in if live == nil { stop() } else { finish() } }
    }

    /// Headphones came or went. The engine has stopped by itself.
    @objc nonisolated private func changedMicrophone() {
        Task { @MainActor in
            guard active, !finishing, stream != nil || feed != nil, !engine.isRunning else { return }
            if feed == nil || (try? capture()) == nil { finish() }
        }
    }
}

/// Starts and stops dictation. Beside the draft in the lesson and in the notebook.
struct MicButton: View {
    @ObservedObject var voice: VoiceDraft
    let start: () -> Void

    var body: some View {
        Button { if voice.active { voice.finish() } else { start() } } label: {
            Group {
                if voice.finishing { ProgressView() }
                else if voice.active { Label("Stop dictation", systemImage: "stop.circle.fill").foregroundStyle(.red) }
                else { Label("Dictate", systemImage: "mic") }
            }.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }.labelStyle(.iconOnly).disabled(voice.finishing)
    }
}

/// The language of this session's dictation. A tap goes between German and English.
struct LanguageSwitch: View {
    let language: String
    let choose: (String) -> Void
    private var next: String { language.hasPrefix("de") ? "en" : "de" }

    var body: some View {
        Button { choose(next) } label: {
            Text(language == "multi" ? "Auto" : String(language.prefix { $0 != "-" }).uppercased())
                .font(.footnote.weight(.semibold)).lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xLarge)
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Dictation language")
        .accessibilityValue(language == "multi" ? "Automatic" : Locale(identifier: "en").localizedString(forIdentifier: language) ?? language)
        .accessibilityHint(next == "de" ? "Switches to German" : "Switches to English")
    }
}

struct DraftTools: View {
    @Binding var draft: String
    @Binding var working: Bool
    @Binding var issue: String?
    let write: (() -> Void)?
    @State private var document = false
    @State private var photo: PhotosPickerItem?
    @State private var importing = false
    @State private var choose = false
    @State private var pending: String?

    var body: some View {
        ZStack {
            if importing { ProgressView() }
            else {
                Menu {
                    if let write { Button(action: write) { Label("Write in notebook", systemImage: "pencil.tip") } }
                    Button { document = true } label: { Label("Attach text from file or PDF", systemImage: "paperclip") }
                    Button { choose = true } label: { Label("Read text from photo", systemImage: "photo") }
                } label: { Label("Input options", systemImage: "plus.circle").frame(width: 44, height: 44).contentShape(Rectangle()) }
            }
        }.font(.title2).labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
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
        .onDisappear { working = false }
        .alert("Insert extracted text?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
               presenting: pending) { extracted in
            Button("Insert") { draft += (draft.isEmpty ? "" : "\n\n") + extracted }
            Button("Cancel", role: .cancel) {}
        } message: { extracted in Text("Review the text before sending. Only text is included.\n\n" + String(extracted.prefix(220))) }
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
