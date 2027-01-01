import { titleFromPrompt, type ProvenancePoint } from "../core/contracts/graph.ts";
import { teacherProseBlocks } from "../core/coverage.ts";
import { handleChatInput } from "./chat-handler.ts";
import { speechLanguage, speechSource } from "./speech/language.ts";
import { stores } from "./stores.ts";
import { studySelection } from "./study.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export interface FlashcardLesson {
	name: string;
	statement?: string;
	question: string;
	answer: string;
	source?: ProvenancePoint | { sample: string };
	propositionId?: string;
	lessonId?: string;
	remember(id: string): void;
}

async function detect(text?: string) {
	if (!text) return;
	// Ignore Markdown syntax, code and maths just as read-aloud does.
	const prose = speechSource(text.slice(0, 4096)).prose.trim();
	// A lone term like "Overfitting" can score as reliable Norwegian. Wait
	// for a sentence in the definition instead. Other scripts may not use spaces.
	const words = prose.match(/\p{L}+/gu) ?? [];
	if (words.length < 3 && words.every(w => /^\p{Script=Latin}/u.test(w))) return;
	return speechLanguage(prose);
}

/** Match the teaching that produced the card, even when generation translated
 * the cue. Only a language code leaves this function, never the source prose. */
async function lessonLanguage({ source, question, statement, answer }: FlashcardLesson) {
	const point = source && "chatId" in source ? source : undefined;
	const lecture = point && stores.chatStore.getChat(point.chatId);
	if (lecture) {
		const passage = lecture.messages.find(m => m.id === point.messageId);
		const language = (passage && await detect(teacherProseBlocks([passage]).join("\n")))
			?? await detect(teacherProseBlocks(lecture.messages).join("\n"));
		if (language) return language;
	}
	const notes = source && "sample" in source ? source.sample : undefined;
	return await detect(notes) ?? await detect(question) ?? await detect(statement) ?? await detect(answer)
		?? lecture?.spokenLanguage ?? stores.settingsStore.readSettings()?.spokenLanguage;
}

async function openingMessage(card: FlashcardLesson) {
	// Detection is a hint. Even a damaged source or an unavailable detector
	// should still let the tutor see the original card.
	const language = await lessonLanguage(card).catch(() => undefined);
	const german = language === "de";
	const target = language ? "in " + new Intl.DisplayNames(["en"], { type: "language" }).of(language)
		: "in the language of the flashcard question";
	const fact = card.statement && !card.propositionId && card.statement.trim() !== card.answer.trim() ? card.statement : undefined;
	return [
		german
			? `Bitte erkläre mir „${card.name}“ auf Deutsch und stelle mir auch deine Rückfragen auf Deutsch. Mir ist die Antwort nicht eingefallen. Fang bei Bedarf mit den Grundlagen an, damit ich das Konzept in eigenen Worten erklären kann.`
			: `Please teach me ${target}, including all follow-up questions. I drew a blank on “${card.name}”. Start with the basics if needed so I can explain the concept in my own words.`,
		(german ? "Frage" : "Flashcard question") + "\n" + card.question,
		(german ? "Antwort auf der Karte" : "Reference answer") + "\n" + card.answer,
		...(fact ? [(german ? "Aussage aus der Quelle" : "Source fact") + "\n" + fact] : []),
	].join("\n\n");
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
	const text = await openingMessage(card);
	const response = await run(chat.id, { type: "text", text });
	await response.body?.cancel().catch(() => {});
	if (!response.ok && !isTurnRunning(chat.id) && !chatStore.getChat(chat.id)?.messages.some(m => m.role === "user")) {
		return { error: "Couldn’t start the lesson. Check your tutor model and try again." };
	}
	return { id: chat.id };
}
