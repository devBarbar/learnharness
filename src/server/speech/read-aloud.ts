import { SPEECH_SCRIPT_MODEL, SpeechChunker } from "../../core/speech.ts";
import { effectiveSettings } from "../stores.ts";
import { deliveryInstructions, speechLanguage, speechSource, translated } from "./language.ts";
import { formulaReferences, sreLocale } from "./math.ts";
import { streamSpeechScript } from "./script.ts";
import { synthesizeSpeech } from "./tts.ts";

export async function spokenScript(
	text: string, source: ReturnType<typeof speechSource>, language: string | undefined,
	signal: AbortSignal, streamScript = streamSpeechScript,
) {
	if (!source.needsScript) return { script: source.render([]), scriptModel: "source" };
	const refs = await formulaReferences(text, language ?? "en");
	// A foreign MathSpeak reference can bias a rewrite. Leave unsupported
	// locales to the model's own reading of TeX.
	if (language && sreLocale(language) !== language) {
		for (const ref of refs) ref.reading = "";
	}
	let script = "";
	for await (const delta of streamScript(text, refs, signal, language)) script += delta;
	if (await translated(language, script)) return { script: source.render(refs), scriptModel: "source" };
	return { script, scriptModel: `${SPEECH_SCRIPT_MODEL.provider}/${SPEECH_SCRIPT_MODEL.id}@${SPEECH_SCRIPT_MODEL.thinkingLevel}` };
}

/** Short prompts and corrections have no chat or transcript to cache under. */
export async function readAloud(text: string, signal: AbortSignal, synthesize = synthesizeSpeech) {
	if (typeof text !== "string" || !text.trim() || text.length > 8000) throw new Error("Cannot read this text aloud.");
	const timeout = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
	timeout.throwIfAborted();
	const { voice, instructions, speed } = effectiveSettings().speech;
	const source = speechSource(text);
	const language = await speechLanguage(source.prose);
	const delivery = deliveryInstructions(instructions, language);
	const { script } = await spokenScript(text, source, language, timeout);
	if (!script.trim()) throw new Error("No spoken text available.");
	const chunker = new SpeechChunker();
	const pieces = script.length <= 900 ? [script] : [...chunker.push(script), ...chunker.flush()];
	const chunks = [];
	for (const piece of pieces) {
		timeout.throwIfAborted();
		const mp3 = await synthesize(piece, voice, delivery, timeout);
		chunks.push({ type: "chunk", audio: mp3.toString("base64"), speed });
	}
	return chunks;
}
