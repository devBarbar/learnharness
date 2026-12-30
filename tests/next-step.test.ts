import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, getCurrentSystemPrompt, type AssistantMessage } from "@earendil-works/pi-ai";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-next-step-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { PATHS } = await import("../config.ts");
assert.equal(PATHS.data, process.env.LH_DATA_DIR, "isolate fixtures from the real store");
const { stores } = await import("../src/server/stores.ts");
const { startNext } = await import("../src/server/next-step.ts");
const { todayHistory } = await import("../src/server/study.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { recallTurn } = await import("../src/server/retention.ts");
const { recallPrompt, gradeRecall } = await import("../src/agent/tools/retention.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { nextSteps } = await import("../src/core/next-step.ts");
const { lessonChecks } = await import("../src/core/retention.ts");
const { newAnswerResult, pendingQuestionOf, toLlmMessages } = await import("../src/core/native-messages.ts");
const { buildAnswer, dismissedAnswer, questionDataFromCall } = await import("../src/core/question-core.ts");
const { answerPages, owedQuestion, resumedQuestion } = await import("../src/core/set-aside.ts");
const { checkpointRequest, paceInstructions, progression, returningTopic, sessionProgress, studyPace, nextCheckpoint } = await import("../src/core/session-progress.ts");
const { mobileSession } = await import("../src/server/companion/mobile-session.ts");
type Check = import("../src/core/retention.ts").Check;
type LhMessage = import("../src/core/native-messages.ts").LhMessage;
type ChatRecord = import("../src/core/contracts/chat.ts").ChatRecord;
type SessionProgress = import("../src/core/session-progress.ts").SessionProgress;

const day = 86_400_000, minute = 60_000;
const pageId = "pg_abcdef12";
const now = Date.now();
const { chatStore, settingsStore, notebookStore } = stores;
settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } } });

const ask = (id: string, at: number, args: object) => ({ ...fauxAssistantMessage([
	fauxToolCall("explain", { type: "check", nodeId: "a", question: "Task " + id, correctAnswer: "Private solution", ...args }, { id }),
], { stopReason: "toolUse", timestamp: at }), id: "ask-" + id }) as LhMessage;
function answered(id: string, at: number, args: object, score: number, miss?: string): LhMessage[] {
	const input = { type: "check" as const, nodeId: "a", question: "Task " + id, correctAnswer: "Private solution", ...args };
	const result = newAnswerResult(id, "explain", buildAnswer(questionDataFromCall("explain", id, input), { text: "My answer" }));
	const grade = score === 100 ? "independent" : "partial";
	return [ask(id, at, args), { ...result, id: "answer-" + id, timestamp: at + minute } as LhMessage,
		{ ...fauxAssistantMessage([fauxToolCall("grade_recall", { grade, scorePercent: score }, { id: "grade-" + id })], { stopReason: "toolUse", timestamp: at + minute }), id: "call-" + id } as LhMessage,
		{ id: "verdict-" + id, role: "toolResult", toolCallId: "grade-" + id, toolName: "grade_recall", timestamp: at + minute, isError: false, content: [],
			details: { answerId: "answer-" + id, grade, scorePercent: score, ...(miss && { miss }) } } as LhMessage];
}
const probed: LhMessage[] = [
	{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "probe" })], { stopReason: "toolUse", timestamp: 1 }), id: "assessment" } as LhMessage,
	{ id: "done", role: "toolResult", toolCallId: "probe", toolName: "probe_done", timestamp: 1, content: [], details: { ok: true }, isError: false } as LhMessage,
];
const topics = [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }];
/** Topic a was applied three days ago, so its follow-up is due. */
const due = () => [...probed, ...answered("start", now - 5 * day, { checkpoint: "start" }, 60),
	...answered("coach", now - 5 * day + 10 * minute, {}, 60), ...answered("apply", now - 3 * day, { checkpoint: "apply" }, 50, "Forgot to cancel the seconds")];
function lesson(messages: LhMessage[], edges: { from: string; to: string }[] = []) {
	const { id } = chatStore.createChat("Units");
	chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveTree(id, { nodes: topics, edges, version: 1 });
	chatStore.saveMessages(id, messages);
	return id;
}
function tutor(...steps: AssistantMessage[]) { return tutorWith({ explain: true }, ...steps); }
function tutorWith(toolToggles: Record<string, boolean>, ...steps: AssistantMessage[]) {
	const faux = createFauxCore({}), prompts: string[] = [], histories: string[] = [];
	faux.setResponses(steps.map(step => context => {
		prompts.push(getCurrentSystemPrompt(context.messages) ?? "");
		histories.push(JSON.stringify(context.messages));
		return step;
	}));
	const run: typeof handleChatInput = async (id, input) => {
		const response = await handleChatInput(id, input, opts => createTeacherAgent({ chatId: id, chatStore, jobStore, spawn: () => {} }, {
			...opts, toolToggles, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
		const turn = runningTurn(id);
		if (turn) await new Response(turn.subscribe()).text();
		return response;
	};
	return { run, prompts, histories };
}
const pose = (id: string, args: object) => fauxAssistantMessage([fauxToolCall("explain", { type: "check", nodeId: "a", question: "A fresh case " + id, correctAnswer: "Private", ...args }, { id })], { stopReason: "toolUse" });

test("one ordered list with new learning always in it", () => {
	const base = { id: "one", title: "Units", updatedAt: "2026-01-01", topics: [] } as unknown as SessionProgress;
	const check = (id: string, over: object = {}) => ({ ...base, id, title: id, next: { stage: "followup", label: "Follow-up", title: "Rates", reason: "r", due: 5, ready: true, followUp: true }, ...over }) as SessionProgress;
	const review = { due: 1, fresh: 0, resume: false, token: "t" };
	const last = { id: "one", title: "Units", waiting: true };
	const kinds = (input: Partial<Parameters<typeof nextSteps>[0]>) => nextSteps({ sessions: [], last, now, ...input }).map(s => s.kind + (s.id ? ":" + s.id : ""));
	assert.deepEqual(kinds({}), ["lesson:one"]);
	assert.deepEqual(nextSteps({ sessions: [], now }).map(s => s.kind), ["start"]);
	assert.deepEqual(kinds({ sessions: [check("late", { next: { ...check("x").next, due: 1 } }), check("dated", { targetDate: "2027-01-01" }), check("sooner", { targetDate: "2026-12-30" })] }),
		["check:sooner", "lesson:one"]);
	assert.deepEqual(kinds({ sessions: [check("late")], review, cards: 9 }), ["check:late", "review", "lesson:one"]);
	assert.deepEqual(kinds({ sessions: [check("late")], review, reviewed: true, cards: 9 }), ["check:late", "cards", "lesson:one"]);
	// A backlog of cards, or five tests in a day, never pushes the lesson down.
	assert.deepEqual(kinds({ cards: 90, carded: true }), ["lesson:one", "cards"]);
	assert.deepEqual(kinds({ sessions: [check("late")], review, done: 5 }), ["lesson:one", "check:late", "review"]);
	// The starting task of an untouched topic is part of the lesson.
	assert.deepEqual(kinds({ sessions: [check("new", { next: { ...check("x").next, stage: "start" } })] }), ["lesson:one"]);
	// Feedback that failed comes before a new test in that lesson.
	assert.deepEqual(kinds({ sessions: [check("one", { open: "failed" })] }), ["lesson:one"]);
	assert.match(nextSteps({ sessions: [check("one", { open: "failed" })], last, now })[0]!.reason, /still waiting for feedback/);
	// In another lesson that would hide the check. The card leads there, and the feedback comes first.
	const [stuck] = nextSteps({ sessions: [check("old", { open: "failed", targetDate: "2026-12-30" }), base], last, now });
	assert.deepEqual([stuck!.kind, stuck!.id, stuck!.reason, stuck!.action], ["check", "old", "Your last answer is still waiting for feedback.", "Open the lesson"]);
	const returning = (open: string) => nextSteps({ sessions: [{ ...base, id: "old", open, returning: { title: "Speed", since: 1 } } as SessionProgress], last, now })[0]!.action;
	assert.deepEqual(["question", "check", "failed"].map(returning), ["Take the check", "Answer the check", "Open the lesson"]);
	assert.match(nextSteps({ sessions: [check("one", { open: "question" })], last, now })[0]!.note!, /set aside/);
	assert.equal(nextSteps({ sessions: [check("one", { open: "check" })], last, now })[0]!.action, "Answer the check");
	assert.match(nextSteps({ sessions: [{ ...base, pace: { left: 22, topics: 30, days: 35 } } as SessionProgress], last, now })[0]!.reason, /22 topics left to start\. 35 days until/);
});

test("practised topics come back a day later on request, and never inside a lesson", () => {
	const chat = { id: "x", kind: "teach", messages: [], tree: { version: 1, nodes: topics, edges: [{ from: "a", to: "b" }] } } as unknown as ChatRecord;
	const base: Check = { chatId: "x", nodeId: "b", title: "Speed", answerId: "p", posed: 1, at: 2, grade: "partial", scorePercent: 60 };
	const root: Check = { ...base, nodeId: "a", title: "Rates", answerId: "r", checkpoint: "start", posed: 3, at: 4 };
	assert.equal(returningTopic(chat, [base], day + 1), undefined);
	// Even though its prerequisite was never confirmed.
	assert.equal(returningTopic(chat, [base, root], day + 2)?.nodeId, "b");
	assert.equal(returningTopic(chat, [base, root], day + 2)?.stage, "start");
	assert.notEqual(nextCheckpoint(chat, [base, root], day + 2)?.nodeId, "b");
	assert.equal(returningTopic(chat, [base, { ...base, answerId: "s", checkpoint: "start", at: 5, posed: 5 }], 9 * day), undefined);
	assert.equal(returningTopic({ ...chat, targetDate: "2020-01-01" }, [base], now), undefined);
	// A first check nobody could score measured nothing. The topic stays, and once scored it moves on.
	for (const lost of [{ grade: "unscorable" as const, scorePercent: undefined }, { helped: true, grade: "assisted" as const }, { repeated: true, grade: "unscorable" as const }]) {
		const invalid = { ...base, answerId: "s", checkpoint: "start" as const, posed: day + 5, at: day + 6, ...lost };
		assert.equal(returningTopic(chat, [root, base, invalid], day + 7), undefined);
		assert.equal(returningTopic(chat, [root, base, invalid], 3 * day)?.nodeId, "b");
		const scored = { ...base, answerId: "t", checkpoint: "start" as const, posed: 3 * day, at: 3 * day + 1 };
		assert.equal(returningTopic(chat, [root, base, invalid, scored], 9 * day), undefined);
		assert.equal(progression([base, invalid, scored]).due, scored.at + day);
	}
	assert.equal(returningTopic(chat, [{ ...base, checkpoint: "start", grade: "unscorable" }], 9 * day), undefined, "never practised");
	// Dismissed, it is gone until the next day, and the answer given then counts.
	const skipped = { ...base, answerId: "k", checkpoint: "start" as const, posed: 4 * day, at: 4 * day + 1, skipped: true, grade: undefined, scorePercent: undefined };
	assert.equal(returningTopic(chat, [root, base, skipped], 4 * day + 20 * minute), undefined);
	assert.equal(returningTopic(chat, [root, base, skipped], 5 * day + 1)?.nodeId, "b");
	const next = { ...base, answerId: "n", checkpoint: "start" as const, posed: 5 * day + 1, at: 5 * day + 2 };
	assert.equal(progression([base, skipped, next]).stage, "apply");
	assert.equal(returningTopic(chat, [root, base, skipped, next], 9 * day), undefined);
	// Answered minutes after a skip it is outside the schedule. That must not strand the topic.
	const early = { ...next, posed: skipped.at + minute, at: skipped.at + 2 * minute };
	assert.equal(progression([base, skipped, early]).first, undefined);
	assert.equal(returningTopic(chat, [root, base, skipped, early], 9 * day)?.nodeId, "b");
	// An old answer without a grade doesn't hold the topic back. The newest one still can be graded.
	const ungraded = { ...base, answerId: "u", grade: undefined, scorePercent: undefined, needsGrade: true };
	assert.equal(returningTopic(chat, [ungraded, { ...base, at: 3 }], 9 * day)?.nodeId, "b");
	assert.equal(returningTopic(chat, [base, { ...ungraded, at: 3 }], 9 * day), undefined);
	const dated = { ...chat, targetDate: "2027-02-01", tree: { ...chat.tree!, nodes: [...topics, { id: "m", title: "Mock exam" }] } };
	const pace = studyPace(dated, [base], new Date("2027-01-02T15:00:00").getTime());
	assert.deepEqual(pace, { left: 1, topics: 2, days: 30 });
	assert.match(paceInstructions(pace), /1 of 2 topics are untouched and 30 days remain/);
	assert.equal(paceInstructions({ left: 0, topics: 2, days: 30 }), "");
});

test("a start solved alone opens its application after a day, and recorded histories keep their results", () => {
	const start: Check = { chatId: "x", nodeId: "a", title: "Rates", answerId: "s", checkpoint: "start", posed: 1, at: 2, grade: "independent", scorePercent: 100 };
	const coach: Check = { ...start, answerId: "c", checkpoint: undefined, posed: 10, at: 11 };
	const apply = (posed: number): Check => ({ ...start, answerId: "a" + posed, checkpoint: "apply", posed, at: posed + 1 });
	assert.equal(progression([start]).due, start.at + day);
	assert.equal(progression([start, coach]).due, coach.at);
	assert.equal(progression([start, apply(20)]).application, undefined);
	assert.ok(progression([start, apply(day + 2)]).application);
	assert.ok(progression([start, coach, apply(20)]).application);
	// A miss waits for coaching first, but not forever. A retry keeps its spacing.
	const partial = { ...start, grade: "partial" as const, scorePercent: 50 };
	assert.equal(progression([partial]).due, start.at + 3 * day);
	assert.equal(progression([partial, coach]).due, coach.at);
	// Practised before and missed now: forgotten, not untaught. It comes back the next day.
	assert.equal(progression([{ ...coach, posed: 0, at: 1 }, partial]).due, start.at + day);
	assert.equal(progression([partial, apply(day)]).application, undefined);
	const skipped = { ...apply(20), skipped: true };
	assert.equal(progression([start, coach, skipped, { ...coach, answerId: "d", posed: 30, at: 31 }]).due, skipped.at + 15 * minute);
});

test("one tap sets the open question aside, keeps unsent work with it and gives the tutor the promised check", async () => {
	const open = ask("open", now - minute, { nodeId: "b", question: "Why does speed double?" });
	const id = lesson([...due(), open]);
	const { changedPageAttachments } = await import("../src/core/contracts/notebook.ts");
	const save = (version?: number) => notebookStore.savePage(id, { pageId, kind: "ink", image: Buffer.from("picture"), ext: "png", hasContent: true, ...(version !== undefined && { baseVersion: version }) });
	const written = save();
	const report = await todayHistory();
	const [first] = report.next;
	assert.equal(first!.kind, "check");
	assert.equal(first!.title, "Rates");
	assert.match(first!.note!, /set aside/);
	assert.doesNotMatch(JSON.stringify(report), /cancel the seconds/, "the missing step gives the next check away");
	const before = JSON.stringify(chatStore.getChat(id)!.messages);
	assert.deepEqual(await startNext({ kind: "check", id, title: "Speed" }), { error: "This check changed in the meantime. Refresh and try again.", status: 409 });
	assert.equal(JSON.stringify(chatStore.getChat(id)!.messages), before);
	// Another device answered the question the card showed. This draft belongs to that one.
	for (const stale of [{ question: "earlier", draft: "For another question" }, { question: null }, { draft: "For which question?" }, { question: "open", label: "Final check" }])
		assert.equal("error" in await startNext({ kind: "check", id, title: "Rates", ...stale }, async () => assert.fail("must not start")), true, JSON.stringify(stale));
	assert.equal(JSON.stringify(chatStore.getChat(id)!.messages), before);

	const { run, prompts } = tutor(pose("check", { checkpoint: "followup" }));
	assert.deepEqual(await startNext({ kind: "check", id, title: "Rates", label: first!.label, question: first!.question, draft: " Because distance " }, run), { id });
	const chat = chatStore.getChat(id)!;
	assert.equal(pendingQuestionOf(chat.messages)?.toolCallId, "check");
	assert.match(prompts[0]!, /missed one step[\s\S]*cancel the seconds/);
	const aside = chat.messages.find(m => m.role === "toolResult" && m.toolCallId === "open") as { details: Record<string, unknown>; content: { text: string }[] };
	assert.equal(aside.details.setAside, true);
	assert.equal(aside.details.thinking, "Because distance");
	assert.match(aside.content[0]!.text, /"setAside":true.*"unfinished":"Because distance"/);
	// The page written for that question went with it. The check starts with none.
	assert.equal((aside.details.notebook as { pageId: string }[])[0]!.pageId, pageId);
	assert.deepEqual(changedPageAttachments(notebookStore.read(id)), []);
	save(written.version);
	assert.equal(changedPageAttachments(notebookStore.read(id)).length, 1);
	assert.ok(mobileSession(chat).items.some(i => i.role === "user" && i.text === "Set aside for a check\n\nBecause distance\n\n1 notebook page kept with this question"));
	// Nothing about it reaches the evidence: no skip and no mark on topic b.
	assert.ok(!lessonChecks(chat).some(c => c.nodeId === "b"));
	// A second tap, here or on another device, only opens the check.
	const saved = JSON.stringify(chat.messages);
	assert.deepEqual(await startNext({ kind: "check", id, title: "Rates" }, async () => assert.fail("must not start again")), { id });
	assert.equal(JSON.stringify(chatStore.getChat(id)!.messages), saved);

	const input = { type: "check" as const, nodeId: "a", question: "A fresh case check", correctAnswer: "Private", checkpoint: "followup" as const };
	const solved = [...chat.messages, newAnswerResult("check", "explain", buildAnswer(questionDataFromCall("explain", "check", input), { text: "Solved" }))];
	const turn = recallTurn({ ...chat, messages: solved });
	assert.equal((turn?.setAside?.input as { question?: string }).question, "Why does speed double?");
	assert.equal(turn?.checkpoint, undefined, "no second check before the lesson is back");
	assert.equal(first!.question, "open");
	assert.match(recallPrompt(turn, true), /put an open question aside[\s\S]*Call explain with exactly these arguments[\s\S]*"Why does speed double\?"/);
	// Owed through one round of coaching, settled once it was asked again.
	const coached = [...solved, ...answered("coaching", now + 5, {}, 60)];
	assert.ok(recallTurn({ ...chat, messages: coached.slice(0, -2) })?.setAside);
	const back = [...coached, ...answered("again", now + 9, { nodeId: "b", question: "Why does speed double?" }, 60)];
	assert.equal(recallTurn({ ...chat, messages: [...back, ...answered("later", now + 12, { nodeId: "b" }, 60).slice(0, 2)] })?.setAside, undefined);
});

test("Try again carries on after the feedback and still returns to the question put aside", async () => {
	const said = (id: string, message: string) => [{ ...fauxAssistantMessage([fauxToolCall("send_to_user", { message }, { id })], { stopReason: "toolUse", timestamp: now }), id: "say-" + id } as LhMessage,
		{ id: "said-" + id, role: "toolResult", toolCallId: id, toolName: "send_to_user", timestamp: now, isError: false, content: [], details: "ok" } as LhMessage];
	const broken = { ...fauxAssistantMessage([], { stopReason: "error", timestamp: now }), errorMessage: "Connection lost", id: "broken" } as LhMessage;
	const question = { nodeId: "b", question: "Why does speed double?" };
	const aside = [ask("open", now - 40 * minute, question), { ...newAnswerResult("open", "explain", { ...dismissedAnswer("explain", "?"), setAside: true, thinking: "Because" }), id: "put" } as LhMessage,
		{ id: "request", role: "user", content: checkpointRequest, timestamp: now } as LhMessage];
	const messages = [...due(), ...aside, ...answered("check", now - 30 * minute, { checkpoint: "followup" }, 50), ...said("note", "Half of it is right.")];
	const chat = { ...chatStore.getChat(lesson(messages))!, messages };
	// The grade is saved already. The reply still owes a next question, and later the one put aside.
	const again = recallTurn(chat, now, true);
	assert.equal(again?.interrupted, true);
	assert.equal((again?.setAside?.input as { question?: string }).question, "Why does speed double?");
	assert.equal(again?.checkpoint, undefined);
	assert.match(recallPrompt(again), /broke off[\s\S]*Do not repeat it[\s\S]*put an open question aside/);
	assert.equal(recallTurn(chat, now)?.interrupted, undefined);
	// A quiz is marked at once and needs no grade. The lesson goes back after it as well.
	const quiz = { type: "check" as const, nodeId: "a", question: "Which unit?", options: [{ label: "m/s", value: "a" }, { label: "s", value: "b" }], correctAnswer: "a" };
	const coached = [...messages, { ...fauxAssistantMessage([fauxToolCall("quiz", quiz, { id: "quiz" })], { stopReason: "toolUse", timestamp: now }), id: "ask-quiz" } as LhMessage,
		{ ...newAnswerResult("quiz", "quiz", buildAnswer(questionDataFromCall("quiz", "quiz", quiz), { values: ["a"] })), id: "picked" } as LhMessage];
	assert.ok(recallTurn({ ...chat, messages: coached })?.setAside);
	// A reply that ended on purpose is not continued.
	const paused = messages.map(m => m.id === "verdict-check" ? { ...m, details: { ...(m as { details: object }).details, pause: true } } as LhMessage : m);
	assert.equal(recallTurn({ ...chat, messages: paused }, now, true)?.interrupted, undefined);

	// A whole turn in multiple-choice mode, where explain is not among the tutor's tools. One empty reply is asked for once more.
	const id = lesson([...messages, broken]);
	const back = pose("back", question);
	const { run, histories } = tutorWith({ quiz: true, explain: false }, fauxAssistantMessage([]), back);
	assert.equal((await run(id, { type: "retry" })).status, 200);
	assert.equal(histories.length, 2);
	const after = chatStore.getChat(id)!;
	assert.equal(pendingQuestionOf(after.messages)?.toolCallId, "back");
	assert.equal(mobileSession(after).question?.draft, "Because");
});

test("the lesson gets back to the question put aside, and never waits for it forever", () => {
	const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: now }) as LhMessage;
	const put = (id: string, args: object) => [ask(id, now - 40 * minute, args), { ...newAnswerResult(id, "explain", { ...dismissedAnswer("explain", "Task " + id), setAside: true, thinking: "Half done" }), id: "put-" + id } as LhMessage, user("request-" + id, checkpointRequest)];
	const check = (id: string, score = 100) => answered(id, now - 30 * minute, { checkpoint: "followup" }, score);
	const owed = (messages: LhMessage[], ...solved: string[]) => owedQuestion(messages, new Set(solved.map(id => "answer-" + id)))?.toolCallId;
	const aside = put("b1", { nodeId: "b" });
	assert.equal(owed([...aside, ...check("c1", 50)]), "b1");
	// The same question, other words on its topic, or the end of the coaching.
	assert.equal(owed([...aside, ...check("c1", 50), ask("again", now, { nodeId: "b", question: "Task b1" })]), undefined);
	assert.equal(owed([...aside, ...check("c1", 50), ask("reworded", now, { nodeId: "b", question: "In other words" })]), undefined);
	assert.equal(owed([...aside, ...check("c1", 50), ...answered("coach1", now, {}, 60)]), "b1");
	assert.equal(owed([...aside, ...check("c1", 50), ...answered("coach1", now, {}, 60), ask("next", now, {})]), undefined);
	assert.equal(owed([...aside, ...check("c1"), ask("other", now, { nodeId: undefined, question: "Go on?" })], "c1"), undefined);
	// A second check, solved alone, says nothing about the first. Its coaching was put aside too and comes back first.
	const nested = [...aside, ...check("c1", 50), ...put("coach", {}), ...answered("c2", now - 20 * minute, { nodeId: "c", checkpoint: "followup" }, 100)];
	assert.equal(owed(nested, "c2"), "coach");
	assert.equal(owed([...nested, ...answered("coach-again", now, { question: "Task coach" }, 60)], "c2"), "b1");
	// The learner's own words end it. Asking for the next check does not.
	assert.equal(owed([...aside, ...check("c1"), user("u", "Skip that and go on")]), undefined);
	const second = [...aside, ...check("c1"), user("u", checkpointRequest), ...check("c2")];
	assert.equal(owed(second), "b1");
	// The newest comes back first, then the one before it.
	const two = [...second, ...put("b2", { nodeId: "c", question: "Another" }), ...check("c3")];
	assert.equal(owed(two), "b2");
	assert.equal(owed([...two, ask("again2", now, { nodeId: "c", question: "Another" })]), "b1");
	// While it is owed, nothing else is scheduled. A tap on a due check always works.
	const chat = { ...chatStore.getChat(lesson(due()))!, messages: [...due(), ...aside, ...check("c1", 50).slice(0, 2)] };
	assert.equal(recallTurn(chat)?.checkpoint, undefined);
	assert.ok(recallTurn({ ...chat, messages: [...due(), ...aside, user("u", checkpointRequest)] })?.requested);
});

test("an unfinished answer returns to the very question it was written for", () => {
	const put = (id: string, args: object) => [ask(id, now, args), { ...newAnswerResult(id, "explain", { ...dismissedAnswer("explain", "?"), setAside: true, thinking: "Half " + id }), id: "put-" + id } as LhMessage];
	const same = { nodeId: "b", question: "What follows?" };
	const history = [...put("first", { ...same, details: "A falling stone" }), ...put("second", { ...same, details: "A rolling ball" })];
	const resumed = (args: object) => resumedQuestion([...history, ask("again", now, args)])?.toolCallId;
	assert.equal(resumed({ ...same, details: "A falling stone" }), "first");
	assert.equal(resumed({ ...same, details: "A rolling ball" }), "second");
	assert.equal(resumed(same), undefined);
	assert.equal(resumed({ ...same, details: "A falling stone", checkpoint: "start" }), undefined);
	// A changed description or value is another question. The same options in another order are not.
	const options = [{ label: "Yes", description: "It falls" }, { label: "No", value: "n" }];
	const choice = put("choice", { ...same, options: JSON.stringify(options) });
	const chosen = (list: object[]) => resumedQuestion([...choice, ask("again", now, { ...same, options: list })])?.toolCallId;
	assert.equal(chosen([options[1]!, options[0]!]), "choice");
	assert.equal(chosen([{ ...options[0]!, description: "It flies" }, options[1]!]), undefined);
	assert.equal(chosen([options[0]!, { ...options[1]!, value: "no" }]), undefined);
	// Once answered it is over. The same words weeks later start empty.
	const falling = { ...same, details: "A falling stone" };
	const over = [...history, ...answered("back", now, falling, 60)];
	assert.equal(resumedQuestion([...over, ask("later", now, falling)]), undefined);
	const twice = [...over, ...put("later", falling), ask("last", now, falling)];
	assert.deepEqual([resumedQuestion(twice)?.toolCallId, resumedQuestion(twice)?.answer.thinking], ["later", "Half later"]);
	const chat = { ...chatStore.getChat(lesson([]))!, messages: [...history, ask("again", now, { ...same, details: "A rolling ball" })] };
	const { question } = mobileSession(chat);
	assert.deepEqual([question?.id, question?.resumes, question?.draft], ["again", "second", "Half second"]);
	assert.doesNotMatch(JSON.stringify(mobileSession(chat)), /Private solution/);
});

test("late ink stays with the question put aside, and its pages count again when it returns", () => {
	const at = (ms: number) => new Date(ms).toISOString();
	const page = (id: string, version: number, sentVersion: number, saved: number): NonNullable<ReturnType<typeof notebookStore.read>>["pages"][number] => ({ id, kind: "ink" as const, version, sentVersion, hasContent: true, ext: "png" as const, updatedAt: at(saved) });
	const file = { pageId, pageNumber: 1, kind: "ink" as const, version: 1, file: pageId + "-v1.png", mimeType: "image/png" as const };
	const open = { nodeId: "b", question: "Why?" };
	const messages = [ask("open", now - 10 * minute, open), { ...newAnswerResult("open", "explain", { ...dismissedAnswer("explain", "Why?"), setAside: true, notebook: [file] }), id: "put" } as LhMessage,
		{ id: "u", role: "user", content: checkpointRequest, timestamp: now } as LhMessage, { ...ask("check", now, { checkpoint: "followup" }), durationMs: 20_000 } as LhMessage];
	const pages = (list: ReturnType<typeof page>[], history = messages) => answerPages(history, { chatId: "x", pages: list }).map(a => a.pageId);
	const fresh = "pg_fresh0001";
	// Saved after the tap, before the tutor asked. Also when marking it sent failed.
	assert.deepEqual(pages([page(pageId, 2, 1, now + 800)]), []);
	assert.deepEqual(pages([page(pageId, 1, 0, now - minute)]), []);
	assert.deepEqual(pages([page(pageId, 2, 1, now + 800), page(fresh, 1, 0, now + minute)]), [fresh]);
	const checked = [...messages, ...answered("check", now, { checkpoint: "followup" }, 100).slice(1)];
	const again = [...checked, ask("again", now + 2 * minute, open)];
	assert.deepEqual(pages([page(pageId, 1, 1, now), page(fresh, 1, 1, now)], again), [pageId]);
	assert.deepEqual(pages([page(pageId, 2, 1, now), page(fresh, 1, 1, now)], again), [pageId]);
	// Begun while the tutor still worked, and saved after the check appeared. An older app doesn't say so.
	assert.deepEqual(pages([{ ...page(pageId, 2, 1, now + 9 * minute), question: "" }, { ...page(fresh, 1, 0, now + 9 * minute), question: "check" }]), [fresh]);
	assert.deepEqual(pages([{ ...page(pageId, 2, 1, now), question: "" }], again), [pageId]);
	// Written for the old question, but uploaded long after the check appeared.
	assert.deepEqual(pages([{ ...page(pageId, 2, 1, now + 9 * minute), question: "open" }, { ...page(fresh, 1, 0, now + 9 * minute), question: "check" }]), [fresh]);
	// It had not arrived at all when the question was put aside. It comes back with it, without a new stroke.
	const empty = messages.map(m => m.id === "put" ? { ...m, details: { ...dismissedAnswer("explain", "Why?"), setAside: true } } as LhMessage : m);
	const late = [{ ...page(pageId, 1, 0, now + 9 * minute), question: "open" }];
	assert.deepEqual(pages(late, empty), []);
	assert.deepEqual(pages(late, [...empty, ...checked.slice(messages.length), ask("again", now + 2 * minute, open)]), [pageId]);
	// Two questions wait. Each gets only its own late page.
	const other = { nodeId: "c", question: "How far?" };
	const two = [...empty, ...checked.slice(messages.length), ask("second", now + 2 * minute, other),
		{ ...newAnswerResult("second", "explain", { ...dismissedAnswer("explain", "How far?"), setAside: true }), id: "put-second" } as LhMessage,
		{ id: "u2", role: "user", content: checkpointRequest, timestamp: now } as LhMessage, ...answered("check2", now + 3 * minute, { checkpoint: "followup" }, 100)];
	const both = [...late, { ...page(fresh, 1, 0, now + 9 * minute), question: "second" }];
	assert.deepEqual(pages(both, [...two, ask("second-again", now + 4 * minute, other)]), [fresh]);
	assert.deepEqual(pages(both, [...two, ...answered("second-again", now + 4 * minute, other, 100), ask("again", now + 5 * minute, open)]), [pageId, fresh], "the other question is over, so nothing is held back");
	// Nothing was put aside: exactly what always went along.
	assert.deepEqual(pages([page(pageId, 2, 1, 0)], [ask("plain", now, open)]), [pageId]);
});

test("the picture of a saved answer survives a failed mark, more writing and deleting the page", async () => {
	const { settleSentPages } = await import("../src/server/notebook-sent.ts");
	const { changedPageAttachments } = await import("../src/core/contracts/notebook.ts");
	const { companionSavePage, companionDeletePage } = await import("../src/server/companion/api.ts");
	const id = lesson([ask("open", now, {})]);
	const png = (text: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text)]);
	notebookStore.savePage(id, { pageId, kind: "ink", image: png("first"), ext: "png", hasContent: true });
	const notebook = changedPageAttachments(notebookStore.read(id));
	// The answer was saved, then the app stopped before it could mark the page.
	chatStore.saveMessages(id, [ask("open", now, {}), newAnswerResult("open", "explain", { ...dismissedAnswer("explain", "Task open"), setAside: true, notebook })]);
	const url = "http://localhost/api/companion/page";
	const saved = await companionSavePage(new Request(url, { method: "PUT", body: JSON.stringify({ chatId: id, pageId, kind: "ink", hasContent: true, image: png("second").toString("base64"), question: "open", baseVersion: 1 }) }));
	assert.equal(saved.status, 200);
	assert.deepEqual(notebookStore.readImage(id, notebook[0]!.file), png("first"));
	assert.equal(changedPageAttachments(notebookStore.read(id)).length, 1, "the new writing still waits");
	settleSentPages(id);
	assert.equal(changedPageAttachments(notebookStore.read(id)).length, 1);
	assert.equal((await companionDeletePage(new Request(`${url}?chatId=${id}&pageId=${pageId}`, { method: "DELETE" }))).status, 200);
	assert.deepEqual(notebookStore.readImage(id, notebook[0]!.file), png("first"));
});

test("a check in an old lesson does not count as studying it, so rotation order stays until the learner studies it", async () => {
	const { nextReport } = await import("../src/server/next-step.ts");
	const current = lesson([...probed, ...answered("today", now - 60 * minute, {}, 60)]);
	const old = lesson([...due(), ...answered("just-now", now - minute, { checkpoint: "followup" }, 100)]);
	const checks = [current, old].flatMap(id => lessonChecks(chatStore.getChat(id)!));
	const sessions = [current, old].map(id => sessionProgress(chatStore.getChat(id)!, checks.filter(c => c.chatId === id), now));
	// `old` was studied 5 days ago (the just-now check doesn't advance studiedAt), so `old` comes first in rotation, followed by `current`.
	assert.deepEqual(nextReport(sessions, checks, {}).filter(s => s.kind === "lesson").map(s => s.id), [old, current]);
	// Nor does a first check on something practised long ago advance studiedAt.
	const practised = lesson([...probed, ...answered("then", now - 9 * day, {}, 60), ...answered("measured", now - minute, { checkpoint: "start" }, 60)]);
	const more = [...checks, ...lessonChecks(chatStore.getChat(practised)!)];
	const all = [...sessions, sessionProgress(chatStore.getChat(practised)!, more.filter(c => c.chatId === practised), now)];
	assert.deepEqual(nextReport(all, more, {}).filter(s => s.kind === "lesson").map(s => s.id), [practised, old, current]);
});

test("through a whole check in an older lesson, rotation keeps it first until the learner continues studying there", async () => {
	const { nextReport } = await import("../src/server/next-step.ts");
	const open = { nodeId: "b", question: "Why does speed double?" };
	const current = lesson([...probed, ...answered("today", now - 60 * minute, {}, 60)]);
	const before = [...due(), ...answered("then", now - 2 * day, { nodeId: "b" }, 60), ask("open", now - 2 * day, open)];
	const old = lesson(before);
	const next = (messages: LhMessage[]) => {
		// Every save makes the older lesson the one changed last.
		chatStore.saveMessages(old, messages);
		const records = [current, old].map(id => chatStore.getChat(id)!), checks = records.flatMap(chat => lessonChecks(chat));
		return nextReport(records.map((chat, i) => sessionProgress(chat, checks.filter(c => c.chatId === [current, old][i]), now)), checks, {}).find(s => s.kind === "lesson")?.id;
	};
	const put = { ...newAnswerResult("open", "explain", { ...dismissedAnswer("explain", open.question), setAside: true, thinking: "Half" }), id: "put", timestamp: now - 9 * minute } as LhMessage;
	const started = [...before, put, { id: "u", role: "user", content: checkpointRequest, timestamp: now - 9 * minute } as LhMessage];
	const check = answered("check", now - 8 * minute, { checkpoint: "followup" }, 100);
	const back = [...started, ...check, ask("again", now - 6 * minute, open)];
	// Until the learner actually studies `old`, `old` remains least-recently-studied (2d ago < 60m ago).
	for (const [step, messages] of Object.entries({ before, generating: started, waiting: [...started, check[0]!], answered: [...started, ...check.slice(0, 2)], graded: [...started, ...check], back }))
		assert.equal(next(messages), old, step);
	// Once the learner answers a lesson question or writes in `old`, `old` moves to the back and `current` rotates to the front.
	assert.equal(next([...back, ...answered("again", now - 5 * minute, open, 60).slice(1)]), current);
	assert.equal(next([...started, ...check, { id: "own", role: "user", content: "Why is that?", timestamp: now - minute } as LhMessage]), current);
});

test("a summary never hides an answer that still waits for its feedback", async () => {
	const { unansweredInput } = await import("../src/core/input-events.ts");
	const { newCompactionMarker } = await import("../src/core/compaction.ts");
	const { awaitsRetry, SIDE_CONTEXT_BUDGET_ERROR } = await import("../src/server/side-context-budget.ts");
	const history = [...due(), ...answered("last", now - minute, { nodeId: "b" }, 60).slice(0, 2)];
	const marker = newCompactionMarker("Summary", { firstKeptMessageId: history[0]!.id, tokensBefore: 9, at: new Date(now).toISOString() });
	assert.deepEqual(unansweredInput([...history, marker]), { type: "continue" });
	const id = lesson([...history, marker]);
	assert.deepEqual(await startNext({ kind: "check", id }, async () => assert.fail("the answer would lose its grade")), { id });
	// After a failed reply the summary waits. It would rule out Try again.
	const failed = (errorMessage: string) => ({ ...fauxAssistantMessage([], { stopReason: "error", errorMessage }), id: "failed" }) as LhMessage;
	assert.equal(awaitsRetry([...history, failed("fetch failed")]), true);
	assert.equal(awaitsRetry([...history, failed(SIDE_CONTEXT_BUDGET_ERROR)]), false);
	assert.equal(awaitsRetry(history), false);
});

test("nothing is promised on or after the target date", () => {
	const at = new Date("2027-03-08T10:00:00").getTime();
	const chat = { id: "x", kind: "teach", messages: [], targetDate: "2027-03-09", tree: { version: 1, nodes: [topics[0]], edges: [] } } as unknown as ChatRecord;
	const start: Check = { chatId: "x", nodeId: "a", title: "Rates", answerId: "s", checkpoint: "start", posed: at - 2, at: at - 1, grade: "independent", scorePercent: 100 };
	assert.equal(nextCheckpoint(chat, [start], at), undefined);
	assert.equal(nextCheckpoint({ ...chat, targetDate: "2027-03-10" }, [{ ...start, grade: "missed", scorePercent: 0 }], at), undefined);
	const coach: Check = { ...start, checkpoint: undefined, answerId: "c", posed: at, at: at + 1 };
	assert.equal(nextCheckpoint(chat, [start, coach], at + minute)?.stage, "apply");
});

test("a check that cannot start leaves the lesson exactly as it was", async () => {
	const id = lesson([...due(), ask("open", now - minute, { nodeId: "b" })]);
	const before = JSON.stringify(chatStore.getChat(id));
	const result = await startNext({ kind: "check", id }, async () => Response.json({ error: "No model" }, { status: 503 }));
	assert.equal("error" in result && result.status, 503);
	assert.equal(JSON.stringify(chatStore.getChat(id)), before);
	chatStore.saveSettings(id, { model: { provider: "missing", id: "missing" } });
	const refused = JSON.stringify(chatStore.getChat(id)!.messages);
	assert.ok("error" in await startNext({ kind: "check", id }));
	assert.equal(JSON.stringify(chatStore.getChat(id)!.messages), refused);
});

test("only opens a lesson that needs the learner first", async () => {
	const never: typeof handleChatInput = async () => assert.fail("must not start a turn");
	const failed = { ...fauxAssistantMessage([fauxText("")], { stopReason: "error", errorMessage: "offline" }), id: "failed" } as LhMessage;
	const second = { ...ask("one", now - minute, { nodeId: "b" }) } as { content: unknown[] };
	const both = { ...second, content: [...second.content, ...(ask("two", now - minute, { nodeId: "b" }) as { content: unknown[] }).content] } as unknown as LhMessage;
	// Saved, but the app stopped before the tutor replied. Its grade comes first.
	const unanswered = answered("lost", now - minute, { nodeId: "b" }, 0).slice(0, 2);
	assert.equal(sessionProgress({ ...chatStore.getChat(lesson(due()))!, messages: [...due(), ...unanswered] }, [], now).open, "failed");
	// Two at once, and only the first is answered. Its feedback comes with the second.
	const half = [both, { ...answered("one", now - minute, { nodeId: "b" }, 0)[1]! }];
	assert.equal(sessionProgress({ ...chatStore.getChat(lesson(due()))!, messages: [...due(), ...half] }, [], now).open, "question");
	for (const tail of [[ask("start-b", now - minute, { nodeId: "b", checkpoint: "start" })], [failed], [both], half, unanswered]) {
		const id = lesson([...due(), ...tail]);
		const before = JSON.stringify(chatStore.getChat(id)!.messages);
		assert.deepEqual(await startNext({ kind: "check", id }, never), { id });
		assert.equal(JSON.stringify(chatStore.getChat(id)!.messages), before);
	}
	assert.equal(((await startNext({ kind: "check", id: "chat_missing" }, never)) as { status: number }).status, 404);
	assert.equal(((await startNext({ kind: "cards", id: lesson(due()) }, never)) as { status: number }).status, 404);
});

test("a practised topic gets its own request, so the tutor poses exactly that one", async () => {
	const id = lesson([...due(), ...answered("ordinary", now - 2 * day, { nodeId: "b" }, 60)], [{ from: "a", to: "b" }]);
	const { run, prompts } = tutor(pose("back", { nodeId: "b", checkpoint: "start" }));
	assert.deepEqual(await startNext({ kind: "return", id, title: "Speed" }, run), { id });
	const chat = chatStore.getChat(id)!;
	assert.equal((pendingQuestionOf(chat.messages)?.input as { nodeId?: string }).nodeId, "b");
	assert.match(prompts[0]!, /nodeId="b", checkpoint="start"/);
	assert.match(prompts[0]!, /already has practice/);
	assert.equal(sessionProgress(chat, lessonChecks(chat), now).open, "check");
});

test("a smaller task follows the second low answer once, and the miss stays with the tutor", async () => {
	const turn = (messages: LhMessage[]) => recallTurn({ ...chatStore.getChat(lesson(messages))! });
	const ungraded = (id: string, args = {}) => answered(id, now - minute, args, 0).slice(0, 2);
	assert.equal(turn([...probed, ...answered("one", now - 9 * minute, {}, 40), ...ungraded("two")])?.struggling, true);
	assert.equal(turn([...probed, ...answered("one", now - 9 * minute, {}, 60), ...ungraded("two")])?.struggling, undefined);
	assert.equal(turn([...probed, ...answered("one", now - 9 * minute, {}, 40), ...answered("two", now - 5 * minute, {}, 30), ...ungraded("three")])?.struggling, undefined);
	assert.equal(turn([...probed, ...answered("one", now - 9 * minute, { checkpoint: "start" }, 30), ...ungraded("two")])?.struggling, undefined);
	// “I don’t know” is 0% without a grade. The turn itself asks for the smaller task, by the same two rules.
	const unknown = (id: string, at: number, args = {}): LhMessage[] => [ask(id, at, args),
		{ ...newAnswerResult(id, "explain", buildAnswer(questionDataFromCall("explain", id, { type: "check", question: "Task " + id, correctAnswer: "x", ...args } as never), { dontKnow: true })), id: "answer-" + id, timestamp: at + minute } as LhMessage];
	const start = { checkpoint: "start" }, asks = (messages: LhMessage[]) => /smaller next task/.test(recallPrompt(turn([...probed, ...messages])));
	assert.equal(asks(unknown("one", now - 2 * minute, start)), true);
	assert.equal(asks([...answered("one", now - 9 * minute, {}, 40), ...unknown("two", now - 2 * minute)]), true);
	assert.equal(asks([...unknown("one", now - 9 * minute), ...unknown("two", now - 2 * minute)]), true);
	assert.equal(asks([...unknown("one", now - 9 * minute), ...unknown("two", now - 6 * minute), ...unknown("three", now - 2 * minute)]), false, "once");
	assert.equal(asks(unknown("one", now - 2 * minute)), false, "one gap is no pattern");
	assert.equal(turn([...probed, ...unknown("one", now - 9 * minute, start), ...ungraded("two")])?.struggling, undefined, "the start already had it");
	const check: Check = { chatId: "x", nodeId: "a", title: "Rates", answerId: "s", posed: 1, at: 2 };
	const grade = async (args: object, ...rest: [Check, undefined?, boolean?]) => gradeRecall(...rest).execute("g", { grade: "partial", scorePercent: 30, ...args } as never);
	assert.match(JSON.stringify((await grade({ miss: " Units " }, check, undefined, true)).content), /smaller next task/);
	assert.deepEqual((await grade({ miss: " Units " }, check)).details, { grade: "partial", scorePercent: 30, answerId: "s", miss: "Units" });
	assert.match(JSON.stringify((await grade({}, { ...check, checkpoint: "start" })).content), /smaller next task/);
	assert.doesNotMatch(JSON.stringify((await grade({ pause: true }, check, undefined, true)).content), /smaller next task/);
	assert.doesNotMatch(JSON.stringify((await grade({ scorePercent: 50 }, check, undefined, true)).content), /smaller next task/);
});

test("the unsent page travels with the question that is set aside", () => {
	const attachment = { pageId, pageNumber: 1, kind: "ink" as const, version: 1, file: pageId + "-v1.png", mimeType: "image/png" as const };
	const result = newAnswerResult("open", "explain", { kind: "explain", questionText: "Why?", dontKnow: false, answers: [], dismissed: true, setAside: true,
		notebook: [attachment], answeredAt: new Date(now).toISOString() } as never);
	const wire = toLlmMessages([ask("open", now, {}), result] as never, { vision: true, image: () => ({ data: "x", mimeType: "image/png" }) as never });
	assert.match(JSON.stringify(wire), /"type":"image"/);
});

test("multi-session rotation prioritizes deadlines then least-recently-studied, and pausing mutes everything cleanly", async () => {
	const base = { id: "a", title: "OS", updatedAt: "2026-01-01", topics: [] } as unknown as SessionProgress;
	const sess = (id: string, title: string, studied: number, over: object = {}) => ({ ...base, id, title, studied, ...over }) as SessionProgress;
	const sessions = [
		sess("os", "Operating Systems", now - minute),
		sess("dm", "Discrete Math", now - 4 * day),
		sess("afd", "AfD", now - 2 * day),
		sess("exam", "Exam Prep", now - 10 * minute, { targetDate: "2027-01-15" }),
	];
	const lessons = sessions.map(s => ({ id: s.id, title: s.title, waiting: false, studied: s.studied }));
	// Deadline first, then least-recently-studied (dm 4d ago, then afd 2d ago); 3 slots total.
	assert.deepEqual(
		nextSteps({ sessions, lessons, now }).map(s => `${s.kind}:${s.id}`),
		["lesson:exam", "lesson:dm", "lesson:afd"],
	);
	// Pausing `exam` and `dm` drops both from rotation and checks, surfacing `afd` then `os`.
	const paused = sessions.map(s => s.id === "exam" || s.id === "dm" ? { ...s, paused: true, next: { stage: "followup" as const, label: "Follow-up", title: "T", reason: "r", due: 1, ready: true, followUp: true } } : s);
	assert.deepEqual(
		nextSteps({ sessions: paused, lessons, now }).map(s => `${s.kind}:${s.id}`),
		["lesson:afd", "lesson:os"],
	);
	// Pausing all sessions falls back to the paused-library prompt without losing data.
	const allPaused = sessions.map(s => ({ ...s, paused: true }));
	const fallback = nextSteps({ sessions: allPaused, lessons, now });
	assert.equal(fallback.length, 1);
	assert.equal(fallback[0]!.kind, "start");
	assert.match(fallback[0]!.label, /paused/i);
	// Mixed practice is surfaced when offered, suppressed once practised today or when its lesson is paused.
	const practice = { id: "dm", title: "Discrete Math", concepts: 4 };
	assert.deepEqual(
		nextSteps({ sessions, lessons, practice, now }).map(s => `${s.kind}:${s.id}`),
		["practice:dm", "lesson:exam", "lesson:dm"],
	);
	assert.deepEqual(
		nextSteps({ sessions, lessons, practice, practised: true, now }).map(s => `${s.kind}:${s.id}`),
		["lesson:exam", "lesson:dm", "lesson:afd"],
	);
	assert.deepEqual(
		nextSteps({ sessions: paused, lessons, practice, now }).map(s => `${s.kind}:${s.id}`),
		["lesson:afd", "lesson:os"],
	);
});

test("pausing a lesson via sessionReport preserves updatedAt, mutes Next and spaced reasoning, and resumes cleanly", async () => {
	const { sessionReport } = await import("../src/server/session-target.ts");
	const { reasoningLibrary } = await import("../src/server/spaced-reasoning.ts");
	const id = lesson([...due()]);
	const beforeUpdatedAt = chatStore.getChat(id)!.updatedAt;
	// Add a live reasoning chain from this lesson to verify spaced reasoning is muted while paused.
	const { graphStore } = stores;
	graphStore.appendNode({ id: "n_p1", name: "P1", statement: "Premise 1", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: id, messageId: "answer-start" }] });
	graphStore.appendNode({ id: "n_c1", name: "C1", statement: "Conclusion 1", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: id, messageId: "answer-apply" }] });
	graphStore.appendChain({ id: "ch_1", premises: ["n_p1"], conclusion: "n_c1", createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: id, messageId: "answer-apply" }] });

	const bad = await sessionReport(id, { action: "set-paused", paused: "yes" });
	assert.equal(bad.status, 400);
	const pausedRes = await sessionReport(id, { action: "set-paused", paused: true });
	assert.equal(pausedRes.status, 200);
	assert.equal((await pausedRes.json()).paused, true);
	assert.equal(chatStore.getChat(id)!.updatedAt, beforeUpdatedAt, "pausing does not alter updatedAt");
	assert.equal(chatStore.listChats().find(c => c.id === id)?.paused, true);
	// Paused lesson does not appear in Next or spaced reasoning, and startNext refuses it.
	const whilePaused = await todayHistory();
	assert.ok(!whilePaused.next.some(s => s.id === id), "paused lesson is excluded from Next");
	assert.equal(reasoningLibrary().first?.chain.conclusion === "n_c1", false, "paused lesson chain is muted from spaced reasoning");
	const refused = await startNext({ kind: "check", id });
	assert.equal("error" in refused && refused.status, 409);

	// Resuming restores checks and spaced reasoning immediately.
	const resumedRes = await sessionReport(id, { action: "set-paused", paused: false });
	assert.equal(resumedRes.status, 200);
	assert.equal((await resumedRes.json()).paused, undefined);
	assert.equal(chatStore.getChat(id)!.paused, undefined);
	const afterResume = await todayHistory();
	assert.ok(afterResume.next.some(s => s.id === id), "resumed lesson returns to Next");
});

test("within-subject Mixed Practice appears after 2+ saved concepts, starts once, resumes same day, and caps at 1/day", async () => {
	const { graphStore } = stores;
	const { nextUp } = await import("../src/server/study.ts");
	// Create a clean lesson with no due checks (already solved recently) and 2 saved concepts.
	const dm = lesson([...probed, ...answered("ok", now - 2 * minute, {}, 100)]);
	chatStore.renameChat(dm, "Discrete Math");
	for (const idx of [1, 2]) {
		graphStore.appendNode({
			id: `n_dm_${idx}`, name: `Idea ${idx}`, statement: `Statement ${idx}`, aliases: [],
			createdAt: new Date(now - day).toISOString(), provenance: [{ chatId: dm, messageId: "answer-ok" }],
		});
	}
	// Pause any earlier lessons from prior tests so `dm` is the sole active candidate here.
	for (const c of chatStore.listChats()) {
		if (c.kind === "teach" && c.id !== dm && !c.paused) chatStore.savePaused(c.id, true);
	}
	const firstOffer = (await nextUp()).next.find(s => s.kind === "practice");
	assert.ok(firstOffer, "offers within-subject mixed practice");
	assert.equal(firstOffer!.id, dm);
	assert.equal(firstOffer!.action, "Start practice");

	// Tapping Start practice creates one practice chat and poses a problem.
	let runs = 0;
	const poseProblem: typeof handleChatInput = async (chatId, input) => {
		runs++;
		assert.equal(input.type, "text");
		const existing = chatStore.getChat(chatId)!;
		const posed = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Solve cold", mode: "recall", target: ["n_dm_1", "n_dm_2"], modelSolution: "Solution" }, { id: "prob_1" })], { stopReason: "toolUse", timestamp: now }), id: "msg_prob_1" } as LhMessage;
		const res = { id: "res_prob_1", role: "toolResult", toolCallId: "prob_1", toolName: "problem", timestamp: now, isError: false, content: [], details: {} } as LhMessage;
		chatStore.saveMessages(chatId, [...existing.messages, { id: "u_1", role: "user", content: input.text, timestamp: now } as LhMessage, posed, res]);
		return new Response("ok", { status: 200 });
	};
	const started = await startNext({ kind: "practice", id: dm }, poseProblem);
	assert.ok("id" in started, JSON.stringify(started));
	assert.equal(runs, 1);
	const practiceChat = chatStore.getChat(started.id)!;
	assert.equal(practiceChat.kind, "practice");
	assert.match(practiceChat.title, /Mixed practice · Discrete Math/);

	// While unfinished today, Next switches to "Continue practice" and tapping reopens the same chat without a second run.
	const resumeOffer = (await nextUp()).next.find(s => s.kind === "practice");
	assert.equal(resumeOffer?.action, "Continue practice");
	const resumed = await startNext({ kind: "practice", id: dm }, poseProblem);
	assert.deepEqual(resumed, { id: started.id });
	assert.equal(runs, 1, "resuming does not start a second turn or duplicate chat");

	// Concluding a problem satisfies today's 1/day mixed practice cap.
	const concluded = [
		...practiceChat.messages,
		{ ...fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", verdict: "Great", rung: null, missClass: null, retest: false }, { id: "c_1" })], { stopReason: "toolUse", timestamp: now + 1000 }), id: "msg_c_1" } as LhMessage,
		{ id: "res_c_1", role: "toolResult", toolCallId: "c_1", toolName: "conclude", timestamp: now + 1000, isError: false, content: [], details: { outcome: "solved" } } as LhMessage,
	];
	chatStore.saveMessages(started.id, concluded);
	const afterDone = (await nextUp()).next.find(s => s.kind === "practice");
	assert.equal(afterDone, undefined, "capped at one mixed practice per day once concluded");
	// Stale replay on a second device after completion is refused with 409 and makes no model call.
	const staleReplay = await startNext({ kind: "practice", id: dm }, poseProblem);
	assert.equal("error" in staleReplay && staleReplay.status, 409);
	assert.equal(runs, 1);
});

test("Mixed Practice enforces global daily cap across lessons, overnight endings, multi-target cooldowns, folder filing, error handling, and dailyTests separation", async () => {
	const { graphStore, sourceOrganizationStore } = stores;
	const { nextUp } = await import("../src/server/study.ts");
	const { newGraphContextMessage, newThinkingMessage } = await import("../src/core/native-messages.ts");
	const { placementOf } = await import("../src/core/source-organization.ts");
	const { sourceDirectory } = await import("../src/server/source-organization.ts");
	const { reviewDay } = await import("../src/core/spaced-reasoning.ts");

	// Pause all existing lessons so this test controls its exact multi-lesson universe.
	for (const c of chatStore.listChats()) {
		if (c.kind === "teach" && !c.paused) chatStore.savePaused(c.id, true);
		if (c.kind === "practice") chatStore.deleteChat(c.id);
	}
	const makeLesson = (title: string, prefix: string, studiedAtMs: number) => {
		const id = lesson([...probed, ...answered("ok", studiedAtMs, {}, 100)]);
		chatStore.renameChat(id, title);
		for (const i of [1, 2]) {
			graphStore.appendNode({
				id: `${prefix}_${i}`, name: `${title} ${i}`, statement: `Claim ${prefix}_${i}`, aliases: [],
				createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: id, messageId: "answer-ok" }],
			});
		}
		return id;
	};
	const dm = makeLesson("Discrete Math II", "n_m2_dm", now - 2 * day);
	const os = makeLesson("Operating Systems II", "n_m2_os", now - day);
	const { createdFolderId } = sourceDirectory.change({ action: "create-folder", name: "CS", parentId: null });
	sourceDirectory.change({ action: "move", kind: "source", id: dm, parentId: createdFolderId! });

	// 1. Multi-target ordinary practice (<48h) on DM triggers DM's 2-day cooldown, so OS is offered instead.
	const ordinary = chatStore.createChat("Manual practice", "practice");
	const multiAt = now - 12 * 3_600_000;
	const multiPose = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Combine both", mode: "composition", target: ["n_m2_dm_1", "n_m2_dm_2"], modelSolution: "Sol" }, { id: "mp_1" })], { stopReason: "toolUse", timestamp: multiAt }), id: "msg_mp_1" } as LhMessage;
	const multiPoseRes = { id: "res_mp_1", role: "toolResult", toolCallId: "mp_1", toolName: "problem", timestamp: multiAt, isError: false, content: [], details: {} } as LhMessage;
	const multiThink = { ...newThinkingMessage("mp_1", "My full answer"), timestamp: multiAt + minute } as LhMessage;
	const multiConclude = { ...fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", verdict: "Correct", rung: null, missClass: null, retest: false }, { id: "mc_1" })], { stopReason: "toolUse", timestamp: multiAt + 2 * minute }), id: "msg_mc_1" } as LhMessage;
	const multiConcludeRes = { id: "res_mc_1", role: "toolResult", toolCallId: "mc_1", toolName: "conclude", timestamp: multiAt + 2 * minute, isError: false, content: [], details: { outcome: "solved" } } as LhMessage;
	chatStore.saveMessages(ordinary.id, [multiPose, multiPoseRes, multiThink, multiConclude, multiConcludeRes]);

	const whileDmCooling = (await nextUp()).next.find(s => s.kind === "practice");
	assert.equal(whileDmCooling?.id, os, "multi-target practice puts DM in 2-day cooldown, offering OS");
	// Server also refuses a stale direct start for DM during its 2-day cooldown.
	const dmRefused = await startNext({ kind: "practice", id: dm }, async () => assert.fail("must not call model during cooldown"));
	assert.equal("error" in dmRefused && dmRefused.status, 409);

	// Moving that multi-target practice past 48h makes DM eligible again (pause OS briefly to verify DM is offered).
	const oldAt = now - 3 * day;
	chatStore.saveMessages(ordinary.id, [
		{ ...multiPose, timestamp: oldAt }, { ...multiPoseRes, timestamp: oldAt },
		{ ...multiThink, timestamp: oldAt + minute },
		{ ...multiConclude, timestamp: oldAt + 2 * minute }, { ...multiConcludeRes, timestamp: oldAt + 2 * minute },
	]);
	chatStore.savePaused(os, true);
	assert.equal((await nextUp()).next.find(s => s.kind === "practice")?.id, dm, "DM eligible again after 48h cooldown");
	chatStore.savePaused(os, false);

	// 2. Fresh start inherits DM's folder and stamps Strong model; throwing runner returns clean 500 without leaving empty shell.
	const throwing: typeof handleChatInput = async () => { throw new Error("provider boom"); };
	const beforeCount = chatStore.listChats().length;
	const boom = await startNext({ kind: "practice", id: dm }, throwing);
	assert.equal("error" in boom && boom.status, 500);
	assert.equal(chatStore.listChats().length, beforeCount, "failed start cleans up empty practice chat");

	const okStart = await startNext({ kind: "practice", id: dm }, async (chatId, input) => {
		const rec = chatStore.getChat(chatId)!;
		const p = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Solve", mode: "recall", target: ["n_m2_dm_1", "n_m2_dm_2"], modelSolution: "S" }, { id: "p_dm" })], { stopReason: "toolUse", timestamp: now }), id: "m_p_dm" } as LhMessage;
		const pr = { id: "r_p_dm", role: "toolResult", toolCallId: "p_dm", toolName: "problem", timestamp: now, isError: false, content: [], details: {} } as LhMessage;
		chatStore.saveMessages(chatId, [...rec.messages, { id: "u_dm", role: "user", content: input.type === "text" ? input.text : "", timestamp: now } as LhMessage, p, pr]);
		return new Response("ok", { status: 200 });
	});
	assert.ok("id" in okStart);
	const created = chatStore.getChat(okStart.id)!;
	assert.equal(created.settings?.model?.id, "z-ai/glm-5.3-flash", "stamps strong model");
	assert.equal(placementOf(sourceOrganizationStore.read(), created.id)?.folderId, createdFolderId, "filed in source lesson folder");

	// Throwing during resume of an empty-shell mixed practice also returns clean 500 (never unhandled rejection).
	chatStore.saveMessages(created.id, [created.messages[0]!]);
	const resumeBoom = await startNext({ kind: "practice", id: dm }, throwing);
	assert.equal("error" in resumeBoom && resumeBoom.status, 500);

	// 3. Overnight dismissal (started yesterday, dismissed today): consumes daily cap across BOTH lessons,
	//    blocks stale start for OS, and does NOT increment dailyTests.
	const todayStart = reviewDay(now);
	const yesterday = todayStart - 2 * 3_600_000;
	const marker = newGraphContextMessage([{ id: "n_m2_dm_1", name: "DM 1", statement: "S" }], []);
	marker.timestamp = yesterday;
	marker.details = { ...(marker.details as object), mixedPractice: { lessonId: dm } };
	chatStore.saveMessages(created.id, [
		marker,
		{ id: "d_1", role: "custom", customType: "problem-dismissed", content: "Dismissed", display: false, timestamp: todayStart + 60_000, details: { problemCallId: "p_dm" } } as LhMessage,
	]);
	assert.equal((await nextUp()).next.find(s => s.kind === "practice"), undefined, "overnight dismissal suppresses OS too");
	const osBlocked = await startNext({ kind: "practice", id: os }, async () => assert.fail("daily cap must block OS"));
	assert.equal("error" in osBlocked && osBlocked.status, 409);

	// With 4 finished tests + 1 overnight dismissal, a due check STILL beats the lesson (dismissal != finished test).
	const dueLesson = lesson([...due()]);
	// Add 4 finished review checks today (on other nodes/checks) to sit at done === 4.
	const fourToday: Check[] = [1, 2, 3, 4].map(i => ({ chatId: dueLesson, nodeId: "a", title: "Rates", answerId: `t_${i}`, checkpoint: "followup", posed: todayStart + i * 1000, at: todayStart + i * 1000 + 100, grade: "independent", scorePercent: 100 }));
	const { nextReport } = await import("../src/server/next-step.ts");
	const dueProg = sessionProgress(chatStore.getChat(dueLesson)!, lessonChecks(chatStore.getChat(dueLesson)!), now);
	const dmProg = sessionProgress(chatStore.getChat(dm)!, lessonChecks(chatStore.getChat(dm)!), now);
	const osProg = sessionProgress(chatStore.getChat(os)!, lessonChecks(chatStore.getChat(os)!), now);
	const dismissedCtx = { concepts: [], mixed: [{ chatId: created.id, lessonId: dm, startedAt: yesterday, dismissedAt: todayStart + 60_000 }], practiceTouches: new Map<string, number>() };
	assert.equal(nextReport([dueProg, dmProg, osProg], fourToday, {}, 0, false, dismissedCtx)[0]?.kind, "check", "dismissal does not push lesson ahead of due check at 4 tests");
	// An actual overnight conclusion DOES count as the 5th finished test and promotes the top rotated lesson to slot 0.
	const concludedCtx = { concepts: [], mixed: [{ chatId: created.id, lessonId: dm, startedAt: yesterday, concludedAt: todayStart + 60_000 }], practiceTouches: new Map<string, number>() };
	const promoted = nextReport([dueProg, dmProg, osProg], fourToday, {}, 0, false, concludedCtx);
	assert.equal(promoted[0]?.kind, "lesson", "concluded mixed practice counts as 5th test and promotes rotated lesson");
});

test("synthetic dismissal conclusions never count as finished tests, and unfinished chats cannot bypass the global daily cap", async () => {
	const { graphStore } = stores;
	const { nextUp } = await import("../src/server/study.ts");
	const { nextReport } = await import("../src/server/next-step.ts");
	const { concludedByDismissalPair, newGraphContextMessage, newProblemDismissedMarker } = await import("../src/core/native-messages.ts");
	const { mixedPracticeAttempt, reviewDay } = await import("../src/core/spaced-reasoning.ts");

	for (const c of chatStore.listChats()) {
		if (c.kind === "teach" && !c.paused) chatStore.savePaused(c.id, true);
		if (c.kind === "practice") chatStore.deleteChat(c.id);
	}
	const makeLesson = (title: string, prefix: string, studiedAtMs: number) => {
		const id = lesson([...probed, ...answered("ok", studiedAtMs, {}, 100)]);
		chatStore.renameChat(id, title);
		for (const i of [1, 2]) {
			graphStore.appendNode({
				id: `${prefix}_${i}`, name: `${title} ${i}`, statement: `Claim ${prefix}_${i}`, aliases: [],
				createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: id, messageId: "answer-ok" }],
			});
		}
		return id;
	};
	const a = makeLesson("Lesson A", "n_s3_a", now - 3 * day);
	const b = makeLesson("Lesson B", "n_s3_b", now - 2 * day);
	const todayStart = reviewDay(now);
	const yesterday = todayStart - 3 * 3_600_000;

	// 1. Yesterday's dismissal acknowledged today via concludedByDismissalPair must keep concludedAt undefined
	//    and keep dismissedAt on yesterday (so it does NOT consume today's allowance, 48h cooldown, or dailyTests).
	const markerY = newGraphContextMessage([{ id: "n_s3_a_1", name: "A1", statement: "S" }], []);
	markerY.timestamp = yesterday;
	markerY.details = { ...(markerY.details as object), mixedPractice: { lessonId: a } };
	const dismissedY = { ...newProblemDismissedMarker("prob_y"), timestamp: yesterday + minute } as LhMessage;
	const [ackCall, ackRes] = concludedByDismissalPair("prob_y");
	const ackedToday = [markerY, dismissedY, { ...ackCall, timestamp: todayStart + minute } as LhMessage, { ...ackRes, timestamp: todayStart + minute } as LhMessage];
	const parsedY = mixedPracticeAttempt("chat_y", ackedToday)!;
	assert.equal(parsedY.concludedAt, undefined, "synthetic dismissal conclusion is never a finished test");
	assert.equal(parsedY.dismissedAt, yesterday + minute, "preserves original dismissal timestamp");

	const chatY = chatStore.createChat("Mixed practice · Lesson A", "practice");
	chatStore.saveMessages(chatY.id, ackedToday);
	assert.equal((await nextUp()).next.find(s => s.kind === "practice")?.id, a, "yesterday's dismissal acknowledged today does not trigger cooldown or consume today");

	// Same-day dismissal + synthetic conclusion consumes today's offer without incrementing dailyTests.
	const markerToday = newGraphContextMessage([{ id: "n_s3_b_1", name: "B1", statement: "S" }], []);
	markerToday.timestamp = todayStart + 1000;
	markerToday.details = { ...(markerToday.details as object), mixedPractice: { lessonId: b } };
	const dismissedToday = { ...newProblemDismissedMarker("prob_b"), timestamp: todayStart + 2000 } as LhMessage;
	const [ackCallB, ackResB] = concludedByDismissalPair("prob_b");
	const chatB = chatStore.createChat("Mixed practice · Lesson B", "practice");
	chatStore.saveMessages(chatB.id, [markerToday, dismissedToday, { ...ackCallB, timestamp: todayStart + 3000 } as LhMessage, { ...ackResB, timestamp: todayStart + 3000 } as LhMessage]);
	const parsedB = mixedPracticeAttempt(chatB.id, chatStore.getChat(chatB.id)!.messages)!;
	assert.equal(parsedB.concludedAt, undefined);
	assert.equal(parsedB.dismissedAt, todayStart + 2000);
	const dueLesson = lesson([...due()]);
	const fourToday: Check[] = [1, 2, 3, 4].map(i => ({ chatId: dueLesson, nodeId: "a", title: "Rates", answerId: `d_${i}`, checkpoint: "followup", posed: todayStart + i * 1000, at: todayStart + i * 1000 + 100, grade: "independent", scorePercent: 100 }));
	const dueProg = sessionProgress(chatStore.getChat(dueLesson)!, lessonChecks(chatStore.getChat(dueLesson)!), now);
	const aProg = sessionProgress(chatStore.getChat(a)!, lessonChecks(chatStore.getChat(a)!), now);
	assert.equal(nextReport([dueProg, aProg], fourToday, {}, 0, false, { concepts: [], mixed: [parsedB], practiceTouches: new Map() })[0]?.kind, "check");

	// 2. Unfinished chat for A (both active-problem and marker-only) cannot bypass the global daily limit once B consumed today.
	const openA = chatStore.createChat("Mixed practice · Lesson A", "practice");
	const markerA = newGraphContextMessage([{ id: "n_s3_a_1", name: "A1", statement: "S" }], []);
	markerA.timestamp = todayStart + 500;
	markerA.details = { ...(markerA.details as object), mixedPractice: { lessonId: a } };
	// Marker-only variant
	chatStore.saveMessages(openA.id, [markerA]);
	const blockedMarker = await startNext({ kind: "practice", id: a }, async () => assert.fail("must not invoke model when daily cap already consumed"));
	assert.equal("error" in blockedMarker && blockedMarker.status, 409);
	// Active-problem variant
	const activeProb = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Solve", mode: "recall", target: ["n_s3_a_1", "n_s3_a_2"], modelSolution: "S" }, { id: "p_a" })], { stopReason: "toolUse", timestamp: todayStart + 600 }), id: "m_pa" } as LhMessage;
	const activeRes = { id: "r_pa", role: "toolResult", toolCallId: "p_a", toolName: "problem", timestamp: todayStart + 600, isError: false, content: [], details: {} } as LhMessage;
	chatStore.saveMessages(openA.id, [markerA, activeProb, activeRes]);
	const blockedActive = await startNext({ kind: "practice", id: a }, async () => assert.fail("must not reopen unfinished A when B already consumed daily cap"));
	assert.equal("error" in blockedActive && blockedActive.status, 409);
});

test("Mixed Practice cooldown resolves proposition names and normalized IDs, and only finished reviews/checks count toward dailyTests", async () => {
	const { graphStore } = stores;
	const { nextUp } = await import("../src/server/study.ts");
	const { nextReport } = await import("../src/server/next-step.ts");
	const { newThinkingMessage } = await import("../src/core/native-messages.ts");
	const { reasoningMarker, reviewDay } = await import("../src/core/spaced-reasoning.ts");

	for (const c of chatStore.listChats()) {
		if (c.kind === "teach" && !c.paused) chatStore.savePaused(c.id, true);
		if (c.kind === "practice") chatStore.deleteChat(c.id);
	}
	const lName = lesson([...probed, ...answered("ok", now - 2 * day, {}, 100)]);
	chatStore.renameChat(lName, "Induction Lesson");
	graphStore.appendNode({ id: "n_f1_a", name: "Strong Induction", statement: "Base + strong step", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lName, messageId: "answer-ok" }] });
	graphStore.appendNode({ id: "n_f1_b", name: "Well-Ordering", statement: "Nonempty subset has min", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lName, messageId: "answer-ok" }] });

	const lDebris = lesson([...probed, ...answered("ok", now - 2 * day, {}, 100)]);
	chatStore.renameChat(lDebris, "Graph Theory Lesson");
	graphStore.appendNode({ id: "n_f1_c", name: "Euler Tour", statement: "Even degrees", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lDebris, messageId: "answer-ok" }] });
	graphStore.appendNode({ id: "n_f1_d", name: "Hamilton Path", statement: "Visits all vertices", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lDebris, messageId: "answer-ok" }] });

	// 1. Practice problem targeting proposition NAME ("Strong Induction") and debris-wrapped ID (":n_f1_c") suppresses both lessons for 48h.
	const pChat = chatStore.createChat("Practice", "practice");
	const recentAt = now - 6 * 3_600_000;
	const p1 = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Prove", mode: "recall", target: ["Strong Induction", ":n_f1_c"], modelSolution: "Sol" }, { id: "p_name" })], { stopReason: "toolUse", timestamp: recentAt }), id: "mp_name" } as LhMessage;
	const pr1 = { id: "rp_name", role: "toolResult", toolCallId: "p_name", toolName: "problem", timestamp: recentAt, isError: false, content: [], details: {} } as LhMessage;
	const t1 = { ...newThinkingMessage("p_name", "My proof"), timestamp: recentAt + minute } as LhMessage;
	const c1 = { ...fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", verdict: "Correct", rung: null, missClass: null, retest: false }, { id: "c_name" })], { stopReason: "toolUse", timestamp: recentAt + 2 * minute }), id: "mc_name" } as LhMessage;
	const cr1 = { id: "rc_name", role: "toolResult", toolCallId: "c_name", toolName: "conclude", timestamp: recentAt + 2 * minute, isError: false, content: [], details: { outcome: "solved" } } as LhMessage;
	chatStore.saveMessages(pChat.id, [p1, pr1, t1, c1, cr1]);

	assert.equal((await nextUp()).next.find(s => s.kind === "practice"), undefined, "name and debris-wrapped target IDs both trigger 48h cooldown");
	for (const id of [lName, lDebris]) {
		const refused = await startNext({ kind: "practice", id }, async () => assert.fail("must not start during cooldown"));
		assert.equal("error" in refused && refused.status, 409);
	}

	// 2. An unfinished reasoning review (submitted: true, no conclude result) and an ungraded check (needsGrade: true)
	//    must NOT count toward dailyTests; once the review concludes today, done reaches 5 and promotes the lesson.
	const todayStart = reviewDay(now);
	const dueId = lesson([...due()]);
	graphStore.appendNode({ id: "n_f2_p", name: "Premise F2", statement: "P", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: dueId, messageId: "answer-start" }] });
	graphStore.appendNode({ id: "n_f2_c", name: "Conclusion F2", statement: "C", aliases: [], createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: dueId, messageId: "answer-apply" }] });
	graphStore.appendChain({ id: "ch_f2", premises: ["n_f2_p"], conclusion: "n_f2_c", createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: dueId, messageId: "answer-apply" }] });
	const nodesMap = new Map(graphStore.readNodes().map(n => [n.id, n]));
	const rMarker = reasoningMarker({ id: "ch_f2", premises: ["n_f2_p"], conclusion: "n_f2_c", createdAt: new Date(now - 3 * day).toISOString(), provenance: [] }, nodesMap, []);
	rMarker.timestamp = todayStart + 1000;
	const rPose = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Apply chain", mode: "composition", target: ["n_f2_p", "n_f2_c"], modelSolution: "Sol" }, { id: "rp_f2" })], { stopReason: "toolUse", timestamp: todayStart + 2000 }), id: "mrp_f2" } as LhMessage;
	const rPoseRes = { id: "rrp_f2", role: "toolResult", toolCallId: "rp_f2", toolName: "problem", timestamp: todayStart + 2000, isError: false, content: [], details: {} } as LhMessage;
	const rThink = { ...newThinkingMessage("rp_f2", "Working on it..."), timestamp: todayStart + 3000 } as LhMessage;
	const rChat = chatStore.createChat("Spaced reasoning · #1", "practice");
	chatStore.saveMessages(rChat.id, [rMarker, rPose, rPoseRes, rThink]);

	const threeGradedOneUngraded: Check[] = [
		...[1, 2, 3].map(i => ({ chatId: dueId, nodeId: "a", title: "Rates", answerId: `g_${i}`, checkpoint: "followup" as const, posed: todayStart + i * 1000, at: todayStart + i * 1000 + 100, grade: "independent" as const, scorePercent: 100 })),
		{ chatId: dueId, nodeId: "a", title: "Rates", answerId: "g_ungraded", checkpoint: "followup" as const, posed: todayStart + 4000, at: todayStart + 4100, needsGrade: true },
	];
	const dueProg = sessionProgress(chatStore.getChat(dueId)!, lessonChecks(chatStore.getChat(dueId)!), now);
	const nameProg = sessionProgress(chatStore.getChat(lName)!, lessonChecks(chatStore.getChat(lName)!), now);
	const mixedDoneCtx = { concepts: [], mixed: [{ chatId: "m_1", lessonId: lName, startedAt: todayStart + 500, concludedAt: todayStart + 600 }], practiceTouches: new Map<string, number>() };
	// 3 graded checks + 1 concluded mixed practice = 4 finished tests; unfinished review + ungraded check do not push to 5, and review stays resumable.
	const whileOpen = nextReport([dueProg, nameProg], threeGradedOneUngraded, {}, 0, false, mixedDoneCtx);
	assert.equal(whileOpen[0]?.kind, "check", "unfinished review and ungraded check do not promote lesson at 4 finished tests");
	assert.equal(whileOpen[1]?.kind, "review", "unfinished review stays resumable on Next");

	// Concluding the reasoning review brings finished tests to 5 and promotes the top rotated lesson to slot 0.
	const rConclude = { ...fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", verdict: "Great", rung: null, missClass: null, retest: false }, { id: "rc_f2" })], { stopReason: "toolUse", timestamp: todayStart + 5000 }), id: "mrc_f2" } as LhMessage;
	const rConcludeRes = { id: "rrc_f2", role: "toolResult", toolCallId: "rc_f2", toolName: "conclude", timestamp: todayStart + 5000, isError: false, content: [], details: { outcome: "solved" } } as LhMessage;
	chatStore.saveMessages(rChat.id, [rMarker, rPose, rPoseRes, rThink, rConclude, rConcludeRes]);
	const afterFinish = nextReport([dueProg, nameProg], threeGradedOneUngraded, {}, 0, false, mixedDoneCtx);
	assert.equal(afterFinish[0]?.kind, "lesson", "completing the 5th finished test promotes the rotated lesson");

	// 3. Calendar-day wording: 21:40 yesterday checked at 08:30 today reads "yesterday", not "earlier today".
	const evening = new Date(2026, 11, 29, 21, 40, 0).getTime();
	const morning = new Date(2026, 11, 30, 8, 30, 0).getTime();
	const s1 = { id: "l1", title: "OS", updatedAt: "2026-12-29", topics: [], studied: evening } as unknown as SessionProgress;
	const s2 = { id: "l2", title: "Math", updatedAt: "2026-12-30", topics: [], studied: morning - minute } as unknown as SessionProgress;
	const cal = nextSteps({ sessions: [s1, s2], lessons: [{ id: "l1", title: "OS", waiting: false, studied: evening }, { id: "l2", title: "Math", waiting: false, studied: morning - minute }], now: morning });
	assert.match(cal[0]!.reason, /Last studied yesterday\./);
});

test("clean movedOn skip suppresses today without counting as a finished test or triggering cooldown, while assisted movedOn counts", async () => {
	const { graphStore } = stores;
	const { nextUp } = await import("../src/server/study.ts");
	const { nextReport } = await import("../src/server/next-step.ts");
	const { newGraphContextMessage, newThinkingMessage } = await import("../src/core/native-messages.ts");
	const { mixedPracticeAttempt, reviewDay } = await import("../src/core/spaced-reasoning.ts");

	for (const c of chatStore.listChats()) {
		if (c.kind === "teach" && !c.paused) chatStore.savePaused(c.id, true);
		if (c.kind === "practice") chatStore.deleteChat(c.id);
	}
	const lSkip = lesson([...probed, ...answered("ok", now - 2 * day, {}, 100)]);
	chatStore.renameChat(lSkip, "Combinatorics");
	for (const i of [1, 2, 3, 4]) {
		graphStore.appendNode({
			id: `n_mv_${i}`, name: `Comb ${i}`, statement: `Rule ${i}`, aliases: [],
			createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lSkip, messageId: "answer-ok" }],
		});
	}
	const todayStart = reviewDay(now);
	const makeMixed = (chatTitle: string, startMs: number, endMs: number, args: Record<string, unknown>, withWork = false) => {
		const m = newGraphContextMessage([{ id: "n_mv_1", name: "Comb 1", statement: "Rule 1" }], []);
		m.timestamp = startMs;
		m.details = { ...(m.details as object), mixedPractice: { lessonId: lSkip } };
		const p = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Count", mode: "recall", target: ["n_mv_1", "n_mv_2"], modelSolution: "Sol" }, { id: "pmv" })], { stopReason: "toolUse", timestamp: startMs + 100 }), id: "m_pmv" } as LhMessage;
		const pr = { id: "r_pmv", role: "toolResult", toolCallId: "pmv", toolName: "problem", timestamp: startMs + 100, isError: false, content: [], details: {} } as LhMessage;
		const work = withWork ? [
			{ ...newThinkingMessage("pmv", "Stuck"), timestamp: startMs + 200 } as LhMessage,
			{ ...fauxAssistantMessage([fauxText("Try counting complements.")], { timestamp: startMs + 300 }), id: "m_hint" } as LhMessage,
		] : [];
		const c = { ...fauxAssistantMessage([fauxToolCall("conclude", { outcome: "movedOn", verdict: "Moved on", rung: null, missClass: null, retest: false, ...args }, { id: "cmv" })], { stopReason: "toolUse", timestamp: endMs }), id: "m_cmv" } as LhMessage;
		const cr = { id: "r_cmv", role: "toolResult", toolCallId: "cmv", toolName: "conclude", timestamp: endMs, isError: false, content: [], details: { outcome: "movedOn" } } as LhMessage;
		const chat = chatStore.createChat(chatTitle, "practice");
		chatStore.saveMessages(chat.id, [m, p, pr, ...work, c, cr]);
		return chat.id;
	};

	// 1. Clean unassisted movedOn skip today: dismissedAt set, concludedAt undefined -> suppresses today, does NOT promote at 4 checks.
	const cleanId = makeMixed("Mixed practice · Combinatorics", todayStart + 1000, todayStart + 2000, {});
	const parsedClean = mixedPracticeAttempt(cleanId, chatStore.getChat(cleanId)!.messages)!;
	assert.equal(parsedClean.concludedAt, undefined, "clean movedOn skip is not a finished test");
	assert.equal(parsedClean.dismissedAt, todayStart + 2000);
	assert.equal((await nextUp()).next.find(s => s.kind === "practice"), undefined, "clean movedOn skip still suppresses today's offer");

	const dueId = lesson([...due()]);
	const fourToday: Check[] = [1, 2, 3, 4].map(i => ({ chatId: dueId, nodeId: "a", title: "Rates", answerId: `mv_${i}`, checkpoint: "followup", posed: todayStart + i * 1000, at: todayStart + i * 1000 + 100, grade: "independent", scorePercent: 100 }));
	const dueProg = sessionProgress(chatStore.getChat(dueId)!, lessonChecks(chatStore.getChat(dueId)!), now);
	const skipProg = sessionProgress(chatStore.getChat(lSkip)!, lessonChecks(chatStore.getChat(lSkip)!), now);
	assert.equal(nextReport([dueProg, skipProg], fourToday, {}, 0, false, { concepts: [], mixed: [parsedClean], practiceTouches: new Map() })[0]?.kind, "check", "clean movedOn skip does not advance dailyTests");

	// Moving that clean movedOn skip to yesterday leaves Combinatorics eligible today (no 48h cooldown).
	chatStore.deleteChat(cleanId);
	const yesterday = todayStart - 4 * 3_600_000;
	const cleanYId = makeMixed("Mixed practice · Combinatorics", yesterday, yesterday + 1000, {});
	assert.equal((await nextUp()).next.find(s => s.kind === "practice")?.id, lSkip, "yesterday's clean movedOn skip does not trigger 48h cooldown");
	chatStore.deleteChat(cleanYId);

	// 2. Assisted movedOn (with submitted work + hint or missClass) DOES count as a finished test and promotes lesson at 5.
	const assistedId = makeMixed("Mixed practice · Combinatorics", todayStart + 1000, todayStart + 3000, { missClass: "cue" }, true);
	const parsedAssisted = mixedPracticeAttempt(assistedId, chatStore.getChat(assistedId)!.messages)!;
	assert.equal(parsedAssisted.concludedAt, todayStart + 3000, "assisted movedOn counts as concluded");
	assert.equal(nextReport([dueProg, skipProg], fourToday, {}, 0, false, { concepts: [], mixed: [parsedAssisted], practiceTouches: new Map() })[0]?.kind, "lesson", "assisted movedOn counts as 5th test");
	chatStore.deleteChat(assistedId);

	// 3. Advertised Mixed Practice concept count matches pickLessonMix when re-entry concepts were seen today.
	const reMsg = { id: "re_1", role: "toolResult", toolCallId: "rc_1", toolName: "reentry_record", timestamp: todayStart + 500, isError: false, content: [], details: { chainId: "ch_re_1", outcome: "held" } } as LhMessage;
	const reMsg2 = { id: "re_2", role: "toolResult", toolCallId: "rc_2", toolName: "reentry_record", timestamp: todayStart + 600, isError: false, content: [], details: { chainId: "ch_re_2", outcome: "held" } } as LhMessage;
	graphStore.appendChain({ id: "ch_re_1", premises: ["n_mv_2"], conclusion: "n_mv_1", createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lSkip, messageId: "answer-ok" }] });
	graphStore.appendChain({ id: "ch_re_2", premises: ["n_mv_3"], conclusion: "n_mv_2", createdAt: new Date(now - 3 * day).toISOString(), provenance: [{ chatId: lSkip, messageId: "answer-ok" }] });
	chatStore.saveMessages(lSkip, [...chatStore.getChat(lSkip)!.messages, reMsg, reMsg2]);
	chatStore.savePaused(dueId, true);
	const offer = (await nextUp()).next.find(s => s.kind === "practice");
	assert.ok(offer);
	assert.match(offer!.reason, /Mix 2 saved ideas/, "advertises exact selected count after excluding 2 re-entry concepts seen today");
});
