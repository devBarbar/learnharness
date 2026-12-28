import { QUESTION_TOOLS, resumedQuestion, type LhMessage, type QuestionAnswerData } from "@/src/core";

/** What is typed into an open question, kept in this browser until its
 * answer is saved. Options go by value: a quiz shuffles them for each call. */
export interface StoredDraft {
	values: string[];
	otherSelected: boolean;
	dontKnow: boolean;
	thinking: string;
	other: string;
	text: string;
	confidence?: number;
}

interface Entry { chat: string; call: string; draft: StoredDraft }

const key = "lh.questionDrafts";

// Storage can be full, blocked or edited by hand. Answering must work anyway.
function read(): Entry[] {
	try {
		const entries: unknown = JSON.parse(globalThis.localStorage.getItem(key) ?? "[]");
		return Array.isArray(entries) ? entries.filter(valid) : [];
	} catch { return []; }
}

function valid(entry: unknown): entry is Entry {
	const { chat, call, draft } = (entry ?? {}) as Partial<Entry>;
	return typeof chat === "string" && typeof call === "string" && !!draft && Array.isArray(draft.values) &&
		[draft.thinking, draft.other, draft.text].every(text => typeof text === "string");
}

function write(entries: Entry[]) {
	try { globalThis.localStorage.setItem(key, JSON.stringify(entries)); } catch { /* see read */ }
}

const is = (chat: string, call: string) => (e: Entry) => e.chat === chat && e.call === call;

export function saveDraft(chat: string, call: string, draft: StoredDraft) {
	const same = is(chat, call);
	write([...read().filter(e => !same(e)), { chat, call, draft }]);
}

/** The draft kept for a call, or for the first of several. */
export function loadDraft(chat: string, ...calls: string[]): StoredDraft | undefined {
	const entries = read();
	return calls.map(call => entries.find(is(chat, call))).find(Boolean)?.draft;
}

/** Drops what was answered or skipped, here or on another device. A question
 * put aside comes back as a new call, so its draft waits for that answer. */
export function forgetAnswered(chat: string, messages: readonly LhMessage[]) {
	const entries = read(), own = entries.filter(e => e.chat === chat);
	if (!own.length) return;
	const done = new Set<string>();
	const put = (m: LhMessage) => m.role === "toolResult" && !!(m.details as QuestionAnswerData | undefined)?.setAside;
	const waits = messages.some(m => put(m) && m.role === "toolResult" && own.some(e => e.call === m.toolCallId));
	messages.forEach((m, i) => {
		if (m.role !== "toolResult" || m.isError || put(m)) return;
		done.add(m.toolCallId);
		const first = waits && (QUESTION_TOOLS as readonly string[]).includes(m.toolName) && resumedQuestion(messages.slice(0, i))?.toolCallId;
		if (first) done.add(first);
	});
	const left = entries.filter(e => e.chat !== chat || !done.has(e.call));
	if (left.length < entries.length) write(left);
}

/** The typed text of a question that is about to be put aside. The server
 * takes 40,000 bytes; anything longer still stays complete in this browser. */
export function unsentText(chat: string, call: string | undefined): string | undefined {
	const draft = call && read().find(is(chat, call))?.draft;
	if (!draft) return;
	let text = [draft.text, draft.other, draft.thinking].map(t => t.trim()).filter(Boolean).join("\n\n").slice(0, 32_000);
	while (new TextEncoder().encode(JSON.stringify(text)).length > 38_000) text = text.slice(0, -500);
	return text || undefined;
}
