import type { ChatRecord } from "../../core/contracts/chat.ts";
import { isSpeechKey, type SpeechStreamEvent } from "../../core/speech.ts";
import { speechPieceFile, speechStore } from "../../store/speech.ts";
import { projectNativePoseMessages } from "../antigravity-pose.ts";
import { speechSpeak, type SpeechDeps } from "../speech/api.ts";
import { effectiveSettings } from "../stores.ts";
import { mobileError } from "./mobile-pairing.ts";
import { mobileSession } from "./mobile-session.ts";

// A paired device can select only a visible tutor reply. Use the original
// Markdown for a cache hit even when mobileMath adjusted its display.
export async function mobileSpeech(chat: ChatRecord, key: unknown, signal: AbortSignal, deps?: SpeechDeps) {
	if (!isSpeechKey(key)) return mobileError("Select a tutor reply.");
	const texts = new Map<string, string>();
	const session = mobileSession({ ...chat, messages: projectNativePoseMessages(chat) }, texts);
	const text = texts.get(key);
	if (!text || !session.items.some(item => item.speechKey === key))
		return mobileError("This reply is no longer available.", 404);

	const speed = effectiveSettings().speech.speed;
	const response = await speechSpeak(new Request("http://localhost/api/speech", {
		method: "POST", signal, body: JSON.stringify({ chatId: chat.id, text }),
	}), deps);
	if (!response.ok || !response.body) {
		if (response.status === 503) return mobileError("Set up OpenAI on the Mac to generate speech.", 503);
		if (response.status === 409) return mobileError("Audio is being prepared. Try again shortly.", 409);
		return mobileError("Could not read this reply.", response.status);
	}

	// The desktop stream contains local-only URLs and raw provider errors.
	// Send MP3s in order over this authenticated request, including cache hits.
	const encoder = new TextEncoder();
	const stream = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, Uint8Array>({
		transform(lines, controller) {
			// speechSpeak enqueues complete lines, or the whole cached manifest.
			for (const line of lines.split("\n")) {
				if (!line) continue;
				const event: SpeechStreamEvent = JSON.parse(line);
				const audio = event.type === "chunk" && speechStore.readPiece(chat.id, key, speechPieceFile(event.index));
				const result = audio ? { type: "chunk", audio: audio.toString("base64"), speed }
					: { type: event.type === "done" ? "done" : "error" };
				controller.enqueue(encoder.encode(JSON.stringify(result) + "\n"));
			}
		},
	}));
	return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
