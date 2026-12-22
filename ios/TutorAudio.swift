import SwiftUI
import AVFoundation

// The first snapshot is history. Track replies even with automatic reading
// off so enabling it or refreshing session metadata never replays old text.
struct NewTutorReplies {
    private var seen: Set<String>?
    mutating func update(_ keys: [String], enabled: Bool) -> [String] {
        let initial = seen == nil
        if initial { seen = [] }
        let fresh = keys.filter { seen!.insert($0).inserted }
        return enabled && !initial ? fresh : []
    }
}

struct SpeechPart: Decodable {
    let type: String
    let audio: Data?
    let speed: Float?
}

@MainActor final class TutorAudio: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published private(set) var current: String?
    @Published private(set) var playing = false
    @Published private(set) var paused = false
    @Published var issue: String?
    private var player: AVAudioPlayer?
    private var chunks: [SpeechPart] = []
    private var pending: [String] = []
    private var stream: Task<Void, Never>?
    private var replies = NewTutorReplies()
    private var connection: (Client, String)?

    func update(_ session: Session, client: Client, id: String, enabled: Bool) {
        let keys = session.items.compactMap { $0.role == "assistant" ? $0.speechKey : nil }
        if let current, !keys.contains(current) { stop() }
        pending.removeAll { !keys.contains($0) }
        let fresh = replies.update(keys, enabled: enabled)
        guard !fresh.isEmpty else { return }
        connection = (client, id)
        pending += fresh
        if current == nil { advance() }
    }

    func listen(_ key: String, client: Client, id: String) {
        if current == key {
            if paused { togglePause() }
            return
        }
        stop()
        connection = (client, id)
        pending = [key]
        advance()
    }

    private var reviewFinished: (() -> Void)?

    func readCard(_ ticket: String, part: String, client: Client, finished: @escaping () -> Void) {
        stop()
        let key = ticket + "/" + part
        current = key
        reviewFinished = finished
        stream = Task { [weak self] in
            do {
                let parts = try await client.send([SpeechPart].self, [
                    "action": "speak-review", "ticketId": ticket, "part": part
                ])
                guard let self, !Task.isCancelled, self.current == key else { return }
                guard !parts.isEmpty else { self.fail("Audio unavailable."); return }
                self.chunks = parts
                self.stream = nil
                self.playNext()
            } catch {
                if !Task.isCancelled { self?.fail(error.localizedDescription) }
            }
        }
    }

    private func advance() {
        if let finished = reviewFinished {
            stop()
            finished()
            return
        }
        guard let (client, id) = connection, !pending.isEmpty else { stop(); return }
        let key = pending.removeFirst()
        current = key
        stream = Task { [weak self] in
            do {
                try await client.listen(id: id, key: key) { [weak self] part in
                    guard let self, !Task.isCancelled, self.current == key else { return }
                    self.chunks.append(part)
                    self.playNext()
                }
                guard let self, !Task.isCancelled else { return }
                self.stream = nil
                self.playNext()
            } catch {
                if !Task.isCancelled { self?.fail(error.localizedDescription) }
            }
        }
    }

    private func playNext() {
        guard !paused, player == nil else { return }
        guard !chunks.isEmpty else {
            playing = false
            if stream == nil { advance() }
            return
        }
        let part = chunks.removeFirst()
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .spokenAudio)
            try session.setActive(true)
            let next = try AVAudioPlayer(data: part.audio ?? Data())
            next.enableRate = true
            next.rate = part.speed ?? 1
            next.delegate = self
            player = next
            guard next.play() else { fail("Couldn’t play the audio."); return }
            playing = true
        } catch { fail("Couldn’t play the audio.") }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            guard self.player === player else { return }
            guard flag else { self.fail("Audio playback was interrupted."); return }
            self.player = nil
            self.playNext()
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor in
            if self.player === player { self.fail("Couldn’t decode the audio.") }
        }
    }

    func togglePause() {
        if paused {
            paused = false
            if let player {
                if !player.play() { fail("Couldn’t resume playback.") }
            } else { playNext() }
        } else {
            player?.pause()
            paused = true
        }
    }

    private func fail(_ message: String) { stop(); issue = message }

    func stop() {
        reviewFinished = nil
        stream?.cancel()
        stream = nil
        player?.stop()
        player = nil
        if current != nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        chunks.removeAll()
        pending.removeAll()
        current = nil
        connection = nil
        playing = false
        paused = false
        issue = nil
    }
}

struct TutorAudioControls: View {
    @ObservedObject var audio: TutorAudio

    var body: some View {
        if let issue = audio.issue {
            HStack {
                Text(issue).font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Dismiss") { audio.stop() }
            }
        } else if audio.current != nil {
            HStack(spacing: 16) {
                if audio.playing {
                    Label(audio.paused ? "Paused" : "Reading aloud", systemImage: "waveform")
                    Spacer()
                    Button { audio.togglePause() } label: {
                        Image(systemName: audio.paused ? "play.fill" : "pause.fill").frame(width: 44, height: 44)
                    }.accessibilityLabel(audio.paused ? "Resume" : "Pause")
                } else {
                    ProgressView()
                    Text("Preparing audio…")
                    Spacer()
                }
                Button { audio.stop() } label: {
                    Image(systemName: "stop.fill").frame(width: 44, height: 44)
                }.accessibilityLabel("Stop reading")
            }.font(.callout)
        }
    }
}
