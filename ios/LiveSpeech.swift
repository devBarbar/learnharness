import AVFoundation

/// Sends one recording to Deepgram while it is spoken and hands over every finished phrase. The Mac keeps the
/// key and gives out a token for each connection. Audio waits here until its words are back, so nothing said
/// while the connection opens or drops is lost.
@MainActor final class LiveSpeech {
    struct Grant: Decodable { let token: String; let url: URL }
    struct Lost: LocalizedError {
        var errorDescription: String? { "The connection to Deepgram was lost. The last words may be missing from your draft." }
    }

    private struct Reply: Decodable {
        struct Channel: Decodable {
            struct Alternative: Decodable { let transcript: String }
            let alternatives: [Alternative]
        }
        let type: String
        let channel: Channel?
        let start, duration: Double?
        let is_final: Bool?

        private enum CodingKeys: String, CodingKey { case type, channel, start, duration, is_final }
        init(from decoder: Decoder) throws {
            let input = try decoder.container(keyedBy: CodingKeys.self)
            type = try input.decode(String.self, forKey: .type)
            // Other messages use the same names for other things.
            guard type == "Results" else { channel = nil; start = nil; duration = nil; is_final = nil; return }
            channel = try input.decode(Channel.self, forKey: .channel)
            start = try input.decode(Double.self, forKey: .start)
            duration = try input.decode(Double.self, forKey: .duration)
            is_final = try input.decode(Bool.self, forKey: .is_final)
        }
    }

    /// 16-bit mono, as the address from the Mac announces it.
    nonisolated static let rate = 16_000.0
    private static let transport = URLSession(configuration: .ephemeral)
    private let grant: () async throws -> Grant
    private let hear: (String) -> Void
    /// Seconds before each new attempt. They start over once words come back.
    private let pauses: [Double]
    private var failures = 0
    private var socket: URLSessionWebSocketTask?
    private var listener: Task<Bool, Never>?
    private var watch: Task<Void, Never>?
    /// Audio without words yet, and how much of this connection's audio is done.
    private var waiting = Data()
    private var done = 0

    init(pauses: [Double] = [0, 1, 2, 4, 8], grant: @escaping () async throws -> Grant, hear: @escaping (String) -> Void) {
        self.pauses = pauses
        self.grant = grant
        self.hear = hear
    }

    /// Returns when the recording has ended and all its words are here.
    func run(_ audio: AsyncStream<Data>) async throws {
        defer { close() }
        try await connect()
        for await chunk in audio {
            waiting.append(chunk)
            do { try await socket?.send(.data(chunk)) } catch { try await reconnect() }
        }
        try Task.checkCancellation()
        while true {
            // Deepgram answers with the last words and then a summary.
            if (try? await socket?.send(.string(#"{"type":"CloseStream"}"#))) != nil, let listener {
                let limit = Task { [socket] in
                    try await Task.sleep(for: .seconds(10))
                    socket?.cancel()
                }
                defer { limit.cancel() }
                if await listener.value { return }
            }
            try await reconnect()
        }
    }

    private func connect() async throws {
        close()
        let grant = try await grant()
        try Task.checkCancellation()
        let next = Self.transport.webSocketTask(with: grant.url, protocols: ["bearer", grant.token])
        socket = next
        done = 0
        next.resume()
        listener = Task { [weak self] in
            while let message = try? await next.receive() {
                guard case .string(let text) = message, let reply = try? JSONDecoder().decode(Reply.self, from: Data(text.utf8)) else { continue }
                if reply.type == "Metadata" { return true }
                guard let self, self.socket === next else { return false }
                self.receive(reply)
            }
            return false
        }
        // A dead network takes audio for a long time without an error.
        watch = Task { [weak self] in
            var answered = ContinuousClock.now
            while !Task.isCancelled {
                next.sendPing { error in
                    if error == nil { Task { @MainActor in answered = .now } }
                }
                try? await Task.sleep(for: .seconds(4))
                if self == nil || answered.duration(to: .now) > .seconds(12) { return next.cancel() }
            }
        }
        if !waiting.isEmpty { try await next.send(.data(waiting)) }
    }

    private func reconnect() async throws {
        while failures < pauses.count {
            let pause = pauses[failures]
            failures += 1
            try await Task.sleep(for: .seconds(pause))
            do { return try await connect() } catch { try Task.checkCancellation() }
        }
        throw Lost()
    }

    private func receive(_ reply: Reply) {
        guard let start = reply.start, let duration = reply.duration, reply.is_final == true else { return }
        failures = 0
        let through = Int(((start + duration) * Self.rate).rounded()) * 2
        waiting = Data(waiting.dropFirst(max(0, through - done)))
        done = max(done, through)
        if let words = reply.channel?.alternatives.first?.transcript, !words.isEmpty { hear(words) }
    }

    private func close() {
        watch?.cancel()
        listener?.cancel()
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        listener = nil
    }

    /// Turns the microphone's sound into what Deepgram expects. Keeps its place between two pieces.
    nonisolated static func converter(from format: AVAudioFormat) -> ((AVAudioPCMBuffer) -> Data?)? {
        guard let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: format, to: target) else { return nil }
        return { buffer in
            let room = AVAudioFrameCount((Double(buffer.frameLength) * rate / format.sampleRate).rounded(.up)) + 32
            guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: room) else { return nil }
            var given = false
            converter.convert(to: output, error: nil) { _, status in
                status.pointee = given ? .noDataNow : .haveData
                defer { given = true }
                return given ? nil : buffer
            }
            guard output.frameLength > 0, let samples = output.int16ChannelData else { return nil }
            return Data(bytes: samples[0], count: Int(output.frameLength) * 2)
        }
    }
}
