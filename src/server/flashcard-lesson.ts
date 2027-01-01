import { titleFromPrompt } from "../core/contracts/graph.ts";
import { handleChatInput } from "./chat-handler.ts";
import { stores } from "./stores.ts";
import { studySelection } from "./study.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export interface FlashcardLesson {
	name: string;
	statement?: string;
	question: string;
	answer: string;
	propositionId?: string;
	lessonId?: string;
	remember(id: string): void;
}

/** A regular Teach session. The core plugin supplies the revealed cue and owns
 * the durable link from its Again receipt. Neither client supplies lesson text. */
export async function startFlashcardLesson(card: FlashcardLesson, run = handleChatInput) {
	const { chatStore, settingsStore } = stores;
	const previous = card.lessonId ? chatStore.getChat(card.lessonId) : undefined;
	if (card.lessonId && !previous) return { error: "This lesson was deleted. Continue your review." };
	if (previous && (isTurnRunning(previous.id) || previous.messages.some(m => m.role === "user" || m.role === "assistant"))) {
		return { id: previous.id };
	}
	const strong = settingsStore.readSettings()?.models?.strong;
	if (!strong?.model) return { error: "Set up your tutor model on the desktop, then try again." };
	const context = !previous && card.propositionId ? studySelection([card.propositionId]) : undefined;
	const chat = previous ?? chatStore.createChat(titleFromPrompt(card.name), undefined, undefined, undefined, undefined, ["name", "folder"]);
	try {
		chatStore.saveSettings(chat.id, { model: strong.model, thinkingLevel: strong.thinkingLevel });
		if (context) chatStore.saveMessages(chat.id, [context]);
		// Record the destination before starting a billable turn. A lost response
		// or a failed admission can then be retried in precisely this session.
		if (!previous) card.remember(chat.id);
	} catch (error) {
		if (!previous) chatStore.deleteChat(chat.id);
		throw error;
	}
	const text = [
		`I drew a blank on “${card.name}”. Please help me understand the concept again, starting with the basics if needed, so I can explain it in my own words.`,
		`Flashcard question\n${card.question}`,
		`Reference answer\n${card.answer}`,
		...(card.statement && !card.propositionId && card.statement.trim() !== card.answer.trim()
			? [`Source fact\n${card.statement}`] : []),
	].join("\n\n");
	const response = await run(chat.id, { type: "text", text });
	await response.body?.cancel().catch(() => {});
	if (!response.ok && !isTurnRunning(chat.id) && !chatStore.getChat(chat.id)?.messages.some(m => m.role === "user")) {
		return { error: "Couldn’t start the lesson. Check your tutor model and try again." };
	}
	return { id: chat.id };
}
