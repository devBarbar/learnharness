#!/bin/bash
# Live dictation against a stand-in for Deepgram: words arrive in order, a dropped connection loses and repeats
# nothing, and a recording that can't be saved says so. Needs no microphone, key or network.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d -t lh-live-speech)
trap '{ kill "${server:-}" && wait "$server"; } 2>/dev/null || true; rm -rf "$work"' EXIT
cat > "$work/main.swift" <<'SWIFT'
import AVFoundation

let port = CommandLine.arguments[1]
/// Two bytes per sample, so the stand-in can tell which part of the recording it got.
let recording = Data((0..<48_000).flatMap { [UInt8($0 & 0xff), UInt8($0 >> 8)] })

@MainActor func dictate(_ mode: String, pauses: [Double] = [0, 0.1], grants: Int = .max) async -> (words: [String], error: Error?) {
    var words: [String] = [], asked = 0
    let (audio, feed) = AsyncStream.makeStream(of: Data.self)
    let speech = LiveSpeech(pauses: pauses, grant: {
        asked += 1
        guard asked <= grants else { throw LiveSpeech.Lost() }
        return LiveSpeech.Grant(token: "token-\(asked)", url: URL(string: "ws://127.0.0.1:\(port)/\(mode)")!)
    }, hear: { words.append($0) })
    let run = Task { try await speech.run(audio) }
    for start in stride(from: 0, to: recording.count, by: 3200) {
        feed.yield(recording[start..<min(start + 3200, recording.count)])
        try? await Task.sleep(for: .milliseconds(5))
    }
    feed.finish()
    do { try await run.value; return (words, nil) } catch { return (words, error) }
}

@MainActor func check() async {
    let whole = ["second 1", "second 2", "second 3"]
    var result = await dictate("steady")
    precondition(result.error == nil && result.words == whole, "steady: \(result)")
    // The first connection drops after 1.5 seconds with one second heard. The rest is sent again.
    result = await dictate("drop")
    precondition(result.error == nil && result.words == whole, "drop: \(result)")
    // Dropped after the last audio, before its words.
    result = await dictate("drop-at-end")
    precondition(result.error == nil && result.words == whole, "drop at end: \(result)")
    // It never comes back: what was heard stays, and the learner is told.
    result = await dictate("drop", grants: 1)
    precondition(result.error is LiveSpeech.Lost && result.words == ["second 1"], "gone: \(result)")
    result = await dictate("refuse")
    precondition(result.error is LiveSpeech.Lost && result.words.isEmpty, "refused: \(result)")
    // The Mac's own message comes through, without waiting.
    result = await dictate("steady", pauses: [60], grants: 0)
    precondition(result.error is LiveSpeech.Lost && result.words.isEmpty, "no grant: \(result)")

    let (audio, feed) = AsyncStream.makeStream(of: Data.self)
    let speech = LiveSpeech(grant: { LiveSpeech.Grant(token: "token-1", url: URL(string: "ws://127.0.0.1:\(port)/steady")!) }, hear: { _ in })
    let run = Task { try await speech.run(audio) }
    feed.yield(recording.prefix(3200))
    try? await Task.sleep(for: .milliseconds(100))
    run.cancel()
    do { try await run.value; preconditionFailure("A cancelled recording must not finish.") } catch { precondition(error is CancellationError) }

    // Half a second of a stereo microphone at 48 kHz, in pieces that don't divide evenly.
    let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!
    let convert = LiveSpeech.converter(from: format)!
    var bytes = 0, loudest: Int16 = 0
    for piece in 0..<24 {
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1000)!
        buffer.frameLength = 1000
        for i in 0..<1000 {
            let value = Float(sin(Double(piece * 1000 + i) * 2 * .pi * 440 / 48_000)) * 0.5
            buffer.floatChannelData![0][i] = value
            buffer.floatChannelData![1][i] = value
        }
        let data = convert(buffer) ?? Data()
        bytes += data.count
        data.withUnsafeBytes { loudest = max(loudest, $0.bindMemory(to: Int16.self).max() ?? 0) }
    }
    precondition(abs(bytes - 16_000) < 200 && bytes.isMultiple(of: 2), "\(bytes) bytes")
    precondition(abs(Int(loudest) - 16_384) < 400, "peak \(loudest)")
    print("Order, reconnects, failures, cancelling and conversion passed")
}
await check()
SWIFT
swiftc -swift-version 5 LiveSpeech.swift "$work/main.swift" -o "$work/live-speech"
(cd .. && exec node --input-type=module - "$work/port") <<'JS' &
import { WebSocketServer } from "ws";
import fs from "node:fs";
const second = 32_000;
const lives = {};
const server = new WebSocketServer({ port: 0, host: "127.0.0.1",
	verifyClient: ({ req }) => !req.url.startsWith("/refuse"),
	handleProtocols: protocols => protocols.has("bearer") && "bearer" });
server.on("listening", () => fs.writeFileSync(process.argv[2], String(server.address().port)));
server.on("connection", (socket, req) => {
	const mode = req.url.slice(1);
	const life = lives[mode] = (lives[mode] ?? 0) + 1;
	const drops = mode !== "steady" && life % 2 === 1;
	let audio = Buffer.alloc(0), heard = 0;
	const say = () => {
		// Named after the samples, not the connection: a repeated or missing piece shows in the words.
		const from = audio.readUInt16LE(heard);
		const words = from % 16_000 === 0 ? `second ${from / 16_000 + 1}` : `misplaced ${from}`;
		socket.send(JSON.stringify({ type: "Results", start: heard / second, duration: 1, is_final: true, channel: { alternatives: [{ transcript: words }] } }));
		heard += second;
	};
	socket.on("message", (data, binary) => {
		if (!binary) {
			if (drops) return socket.terminate();
			while (audio.length - heard >= second) say();
			socket.send(JSON.stringify({ type: "Metadata", duration: audio.length / second, channels: 1 }));
			return socket.close(1000);
		}
		audio = Buffer.concat([audio, data]);
		if (audio.length - heard >= second + 6400 && !(mode === "drop-at-end" && drops && heard === second * 2)) say();
		if (mode === "drop" && drops && audio.length >= second * 1.5) socket.terminate();
	});
});
JS
server=$!
for _ in $(seq 100); do [[ -s "$work/port" ]] && break; sleep 0.1; done
"$work/live-speech" "$(cat "$work/port")"
