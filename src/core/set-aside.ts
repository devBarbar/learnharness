import type { NotebookAttachment, NotebookRecord } from "./contracts/notebook.ts";
import { changedPageAttachments } from "./contracts/notebook.ts";
import type { LhMessage } from "./native-messages.ts";
import { questionCallsOf } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { parseOptionsIfString, type QuestionAnswerData } from "./question-core.ts";

export const checkpointRequest = "Give me my next session checkpoint without hints.";
export const returnRequest = "Check me on a topic I practised earlier, without hints.";
export const setAsideNote = "The question you left open is set aside. Your tutor comes back to it afterwards.";

type Asked = { question?: unknown; details?: unknown; options?: unknown; nodeId?: unknown; checkpoint?: unknown };

/** A question the learner put aside to take a check. `toolCallId` is the call
 * it was first asked with, however often it was put aside. Drafts belong to it.
 * `calls` are all of them. */
export interface SetAside { toolCallId: string; calls: string[]; tool: string; input: Asked; answer: QuestionAnswerData }

// Everything the learner sees of a question. Quiz options are shuffled for
// each call, so their order says nothing.
function shown({ question, details, options }: Asked) {
	const text = (value: unknown) => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
	const list = parseOptionsIfString(options as string | object[] | undefined);
	return JSON.stringify([text(question), text(details), (Array.isArray(list) ? list : []).map(o => {
		const { label, value, description } = (typeof o === "string" ? { label: o } : o ?? {}) as Record<string, unknown>;
		return JSON.stringify([text(label), text(value) || text(label), text(description)]);
	}).sort()]);
}

function questions(messages: readonly LhMessage[]) {
	const calls = new Map<string, { tool: string; input: Asked; at: number }>();
	/** What is still unanswered, by what the learner sees. */
	const waiting = new Map<string, SetAside>();
	const steps: ({ asked: string } | { put: SetAside } | { answered: string; id: string } | { said: string })[] = [];
	for (const m of messages) {
		if (m.role === "user") {
			const text = typeof m.content === "string" ? m.content : m.content.find(p => p.type === "text")?.text;
			steps.push({ said: text?.trim() ?? "" });
		}
		if (m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted") for (const block of m.content) {
			if (block.type !== "toolCall" || !(QUESTION_TOOLS as readonly string[]).includes(block.name)) continue;
			calls.set(block.id, { tool: block.name, input: block.arguments as Asked, at: m.timestamp });
			steps.push({ asked: block.id });
		}
		const call = m.role === "toolResult" && !m.isError ? calls.get(m.toolCallId) : undefined;
		if (m.role !== "toolResult" || !call) continue;
		const answer = m.details as QuestionAnswerData | undefined;
		const key = shown(call.input), before = waiting.get(key);
		if (answer?.setAside) {
			const put = { toolCallId: before?.toolCallId ?? m.toolCallId, calls: [...before?.calls ?? [], m.toolCallId], tool: call.tool, input: call.input, answer };
			waiting.set(key, put);
			steps.push({ put });
		} else {
			// Answered at last. The same words later are a new question.
			if (!call.input.checkpoint) waiting.delete(key);
			steps.push({ answered: m.toolCallId, id: m.id });
		}
	}
	return { calls, steps, waiting };
}

/** The question the lesson still has to go back to. The newest comes first.
 * It is settled by asking it again, by any other question on its topic, or
 * once the coaching after a weak check is over. The learner's own words end
 * it as well. A tutor who never returns must not hold up the lesson.
 * `solved` holds the answers to checks that need no coaching. */
export const owedQuestion = (messages: readonly LhMessage[], solved?: ReadonlySet<string>): SetAside | undefined => owedQuestions(messages, solved).at(-1);

function owedQuestions(messages: readonly LhMessage[], solved: ReadonlySet<string> = new Set()) {
	const { calls, steps } = questions(messages);
	let owed: SetAside[] = [], checked: unknown, others = 0, coaching = 1;
	for (const step of steps) {
		if ("said" in step && step.said !== checkpointRequest && step.said !== returnRequest) owed = [];
		if ("put" in step) owed.push(step.put);
		if ("answered" in step) {
			const { checkpoint, nodeId } = calls.get(step.answered)!.input;
			if (checkpoint) [checked, others, coaching] = [nodeId, 0, solved.has(step.id) ? 0 : 1];
		}
		if (!("asked" in step) || !owed.length) continue;
		const { input } = calls.get(step.asked)!, last = owed.at(-1)!;
		if (input.checkpoint) continue;
		const own = input.nodeId !== undefined && input.nodeId === last.input.nodeId && input.nodeId !== checked;
		if (own || shown(input) === shown(last.input) || ++others > coaching) {
			owed.pop();
			others = 0;
		}
	}
	return owed;
}

/** The interruption the open question continues. Matching everything the
 * learner sees keeps a second question with the same wording apart. The link
 * ends once the question was answered. */
export function resumedQuestion(messages: readonly LhMessage[]): SetAside | undefined {
	const open = questionCallsOf(messages).find(call => call.status === "answerable");
	if (!open || (open.input as Asked).checkpoint) return;
	return questions(messages).waiting.get(shown(open.input as Asked));
}

/** When the learner could first see it. A page is saved a moment after its
 * last stroke. Older records and some connections don't say how long the tutor took. */
export function askedAt(messages: readonly LhMessage[], messageId: string) {
	const pose = messages.find(m => m.id === messageId);
	return (pose?.timestamp ?? 0) + (pose?.role === "assistant" && pose.durationMs || 3000);
}

/** The notebook pages an answer to the open question carries. Ink that
 * reaches the server late belongs to the question put aside, never to the
 * check. When that question returns, its pages count again, also those that
 * only arrived after it was put aside. */
export function answerPages(messages: readonly LhMessage[], notebook: NotebookRecord | null): NotebookAttachment[] {
	if (!notebook) return [];
	const open = questionCallsOf(messages).find(call => call.status === "answerable");
	const resumed = resumedQuestion(messages);
	const kept = new Set(resumed?.answer.notebook?.map(a => a.pageId));
	const pages = notebook.pages.map(p => !kept.has(p.id) ? p : { ...p, sentVersion: 0,
		...(p.pictures && { pictures: p.pictures.map(picture => ({ ...picture, sentVersion: 0 })) }) });
	const changed = changedPageAttachments({ ...notebook, pages });
	const at = messages.findIndex(m => m.role === "assistant" && m.content.some(b => b.type === "toolCall" && b.id === open?.toolCallId));
	// Nothing else was still put aside when this question was asked.
	if (!open || owedQuestions(messages.slice(0, at)).every(o => o.toolCallId === resumed?.toolCallId)) return changed;
	// The app says which question was open while the learner wrote. Without that, the time has to do.
	const asked = askedAt(messages, open.messageId), mine = [open.toolCallId, ...resumed?.calls ?? []];
	const own = new Set(pages.filter(p => kept.has(p.id) || (p.question ? mine.includes(p.question)
		: !!resumed || (p.question === undefined && Date.parse(p.updatedAt) >= asked))).map(p => p.id));
	return changed.filter(a => own.has(a.pageId));
}
