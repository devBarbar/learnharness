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

test("a check in an old lesson does not become the lesson to continue", async () => {
	const { nextReport } = await import("../src/server/next-step.ts");
	const current = lesson([...probed, ...answered("today", now - 60 * minute, {}, 60)]);
	const old = lesson([...due(), ...answered("just-now", now - minute, { checkpoint: "followup" }, 100)]);
	const checks = [current, old].flatMap(id => lessonChecks(chatStore.getChat(id)!));
	const sessions = [current, old].map(id => sessionProgress(chatStore.getChat(id)!, checks.filter(c => c.chatId === id), now));
	assert.equal(nextReport(sessions, checks, {}).find(s => s.kind === "lesson")?.id, current);
	// Nor does a first check on something practised there long ago.
	const practised = lesson([...probed, ...answered("then", now - 9 * day, {}, 60), ...answered("measured", now - minute, { checkpoint: "start" }, 60)]);
	const more = [...checks, ...lessonChecks(chatStore.getChat(practised)!)];
	const all = [...sessions, sessionProgress(chatStore.getChat(practised)!, more.filter(c => c.chatId === practised), now)];
	assert.equal(nextReport(all, more, {}).find(s => s.kind === "lesson")?.id, current);
});

test("through a whole check in an older lesson, the lesson to continue stays the same until the learner goes on there", async () => {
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
	for (const [step, messages] of Object.entries({ before, generating: started, waiting: [...started, check[0]!], answered: [...started, ...check.slice(0, 2)], graded: [...started, ...check], back }))
		assert.equal(next(messages), current, step);
	assert.equal(next([...back, ...answered("again", now - 5 * minute, open, 60).slice(1)]), old);
	assert.equal(next([...started, ...check, { id: "own", role: "user", content: "Why is that?", timestamp: now - minute } as LhMessage]), old);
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
