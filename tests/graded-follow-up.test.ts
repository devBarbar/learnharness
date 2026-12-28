import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graded-follow-up-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { pendingQuestionOf } = await import("../src/core/native-messages.ts");
const { buildAnswer, questionDataFromCall } = await import("../src/core/question-core.ts");
const { projectView } = await import("../src/core/view.ts");
const { mobileSession } = await import("../src/server/companion/mobile-session.ts");

const question = { type: "check" as const, nodeId: "rates", question: "Why cancel?", correctAnswer: "The units match." };
const ask = (id: string) => fauxAssistantMessage([fauxToolCall("explain", question, { id })], { stopReason: "toolUse" });
const grade = (pause = false) => fauxAssistantMessage([fauxToolCall("grade_recall", {
	grade: "partial", scorePercent: 65, ...(pause ? { pause: true } : {}),
}, { id: "grade" })], { stopReason: "toolUse" });
const feedback = () => fauxAssistantMessage([fauxText("Only matching units cancel. Try a new example.")]);

function answerWith(...steps: AssistantMessage[]) {
	return runAnswer(false, ...steps);
}

function runAnswer(delivery: boolean, ...steps: AssistantMessage[]) {
	return runLesson(delivery, undefined, ...steps);
}

async function runLesson(delivery: boolean, method: "compare" | "guided" | undefined, ...steps: AssistantMessage[]) {
	const { id: chatId } = chatStore.createChat("Offline written check");
	if (method) chatStore.saveTeaching(chatId, { mode: method, revision: 1 });
	const inputQuestion = method ? { ...question, checkpoint: "start" as const } : question;
	chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveTree(chatId, { nodes: [{ id: "rates", title: "Rates" }], edges: [], version: 1 });
	chatStore.saveMessages(chatId, [
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "probe" })], { stopReason: "toolUse" }), id: "assessment" },
		{ id: "done", role: "toolResult", toolCallId: "probe", toolName: "probe_done", timestamp: 1, content: [], details: { ok: true }, isError: false },
		{ ...fauxAssistantMessage([fauxToolCall("explain", inputQuestion, { id: "first" })], { stopReason: "toolUse" }), id: "pose" },
	]);
	const faux = createFauxCore({});
	const histories: string[] = [];
	faux.setResponses(steps.map(step => context => {
		histories.push(JSON.stringify(context.messages));
		return step;
	}));
	const answer = buildAnswer(questionDataFromCall("explain", "first", inputQuestion), { text: "They cancel.", confidence: 50 });
	const input = { type: "answer", toolCallId: "first", answer };
	const response = await handleChatRequest(new Request("http://test/api/chat", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, input }),
	}), opts => createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, {
		...opts, toolToggles: { explain: true }, engine: { model: delivery ? { ...faux.getModel(), id: "claude-test" } : faux.getModel(), streamFn: faux.streamSimple },
	}));
	assert.equal(response.status, 200);
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	return { histories, chat: chatStore.getChat(chatId)! };
}

test("text after grading gets the next question without a learner nudge or a second grade", async () => {
	const { histories, chat } = await answerWith(grade(), feedback(), ask("next"));
	assert.ok(chat.messages.some(m => m.role === "toolResult" && m.toolName === "grade_recall" && !m.isError));
	assert.equal(pendingQuestionOf(chat.messages)?.toolCallId, "next");
	assert.equal(histories.length, 3);
	assert.match(histories[2]!, /Only matching units cancel/);
	assert.match(histories[2]!, /already delivered/);
	assert.doesNotMatch(JSON.stringify(chat.messages), /already delivered/);
	assert.equal(chat.messages.filter(m => m.role === "user").length, 0);
	assert.equal(chat.messages.filter(m => m.role === "toolResult" && m.toolName === "grade_recall").length, 1);
});

test("recovery is bounded and respects normal questions, intentional pauses and failures", async () => {
	for (const [steps, count] of [
		[[grade(), feedback(), feedback(), ask("unexpected")], 3],
		[[grade(), ask("next"), feedback()], 2],
		[[grade(true), feedback(), ask("unexpected")], 2],
		[[grade(), { ...feedback(), stopReason: "error" }, ask("unexpected")], 2],
		[[grade(), { ...feedback(), stopReason: "length" }, ask("unexpected")], 2],
		[[grade(), { ...feedback(), stopReason: "aborted" }, ask("unexpected")], 2],
	] as const) {
		const { histories, chat } = await answerWith(...steps);
		assert.equal(histories.length, count);
		assert.notEqual(pendingQuestionOf(chat.messages)?.toolCallId, "unexpected");
	}
});

test("paused written feedback ends after successful delivery, while ordinary feedback continues", async () => {
	const send = (id: string, message: string) => fauxAssistantMessage([
		fauxToolCall("send_to_user", { message }, { id }),
	], { stopReason: "toolUse" });
	const delivered = () => send("delivery", "Only matching units cancel.");
	const paused = await runAnswer(true, grade(true), delivered(), ask("unexpected"));
	assert.equal(paused.histories.length, 2);
	assert.equal(pendingQuestionOf(paused.chat.messages), null);
	assert.equal(mobileSession(paused.chat).items.filter(i => i.role === "assistant" && i.text === "Only matching units cancel.").length, 1);

	const retry = await runAnswer(true, grade(true), send("empty", ""), delivered(), ask("unexpected"));
	assert.equal(retry.histories.length, 3);
	assert.equal(pendingQuestionOf(retry.chat.messages), null);

	const ordinary = await runAnswer(true, grade(), delivered(), ask("next"));
	assert.equal(pendingQuestionOf(ordinary.chat.messages)?.toolCallId, "next");
});

test("a preamble before a paused grade does not replace the feedback", async () => {
	const note = "Only matching units cancel.";
	const preamble = fauxText("Let me assess that.");
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const first = batch(preamble, ...grade(true).content);
	const later = await answerWith(first, fauxAssistantMessage(note), ask("unexpected"));
	assert.equal(later.histories.length, 2);
	const together = await answerWith(batch(preamble, ...grade(true).content, fauxText(note)), ask("unexpected"));
	assert.equal(together.histories.length, 1);
	for (const { chat } of [later, together]) {
		assert.equal(pendingQuestionOf(chat.messages), null);
		assert.equal(mobileSession(chat).items.filter(i => i.role === "assistant" && i.text === note).length, 1);
	}
});

test("a paused grade blocks extra questions even within the same tool batch", async () => {
	const send = fauxToolCall("send_to_user", { message: "Only matching units cancel." }, { id: "delivery" });
	const early = fauxToolCall("send_to_user", { message: "Let me assess that." }, { id: "early" });
	const duplicate = fauxToolCall("send_to_user", { message: "Another reply." }, { id: "duplicate" });
	const extra = fauxToolCall("ask_user_question", { question: "Another exercise?" }, { id: "extra" });
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	for (const steps of [
		[grade(true), batch(send, extra)],
		[batch(...grade(true).content, extra, send)],
		[batch(extra, ...grade(true).content, send)],
		[batch(early, ...grade(true).content, extra), batch(send)],
		[batch(...grade(true).content, send, duplicate, extra)],
		[grade(true), batch(send, duplicate, extra)],
		[batch(early, ...grade(true).content, send, duplicate, extra)],
	]) {
		const { chat, histories } = await runAnswer(true, ...steps, ask("unexpected"));
		assert.equal(histories.length, steps.length);
		const deliveries = chat.messages.filter(m => m.role === "toolResult" && m.toolName === "send_to_user" && !m.isError);
		assert.deepEqual(deliveries.map(m => m.role === "toolResult" && m.toolCallId), ["delivery"]);
		assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), ["Only matching units cancel."]);
		const parts = projectView(chat.messages).flatMap(m => m.parts);
		assert.ok(!parts.some(p => p.type === "tool-send_to_user"));
		assert.deepEqual(parts.filter(p => p.type === "text").map(p => p.text), ["Only matching units cancel."]);
		assert.ok(chat.messages.some(m => m.role === "toolResult" && m.toolName === "grade_recall" && !m.isError));
		assert.equal(pendingQuestionOf(chat.messages), null);
		assert.equal(mobileSession(chat).question, undefined);
		assert.ok(!projectView(chat.messages).some(m => m.parts.some(p => p.toolCallId === "extra")));
	}
	const prose = await runAnswer(false, grade(true), batch(fauxText("Only matching units cancel."), extra), ask("unexpected"));
	assert.equal(prose.histories.length, 2);
	assert.equal(pendingQuestionOf(prose.chat.messages), null);
	const invalidGrade = fauxToolCall("grade_recall", { grade: "unscorable", scorePercent: 65, pause: true }, { id: "invalid" });
	const retry = await runAnswer(true, batch(invalidGrade, extra), grade(), ask("next"));
	assert.equal(pendingQuestionOf(retry.chat.messages)?.toolCallId, "next");
	const resumed = await runAnswer(true, batch(early, ...grade().content, extra), batch(send, ...ask("retry").content));
	assert.equal(pendingQuestionOf(resumed.chat.messages)?.toolCallId, "retry");
	assert.deepEqual(mobileSession(resumed.chat).items.filter(i => i.role === "assistant").map(i => i.text), ["Only matching units cancel."]);
	const ordinary = await runAnswer(true, batch(...grade().content, send, extra));
	assert.equal(pendingQuestionOf(ordinary.chat.messages)?.toolCallId, "extra");
});

test("plain feedback after grading releases a question even when an early delivery was blocked", async () => {
	const early = fauxToolCall("send_to_user", { message: "Too early." }, { id: "early" });
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const scored = batch(early, ...grade().content);
	for (const steps of [
		[scored, feedback(), ask("next")],
		[scored, batch(...feedback().content, ...ask("next").content)],
		[batch(...scored.content, ...feedback().content, ...ask("next").content)],
	]) {
		const { chat, histories } = await runAnswer(true, ...steps, ask("unexpected"));
		assert.equal(histories.length, steps.length);
		assert.equal(pendingQuestionOf(chat.messages)?.toolCallId, "next");
		assert.equal(mobileSession(chat).question?.id, "next");
		const expected = ["Only matching units cancel. Try a new example."];
		assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), expected);
		assert.deepEqual(projectView(chat.messages).flatMap(m => m.parts).filter(p => p.type === "text").map(p => p.text), expected);
	}
});

test("visible plain feedback closes a paused Claude turn even with a blocked question", async () => {
	const note = "Only matching units cancel.";
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const duplicate = batch(fauxToolCall("send_to_user", { message: note }, { id: "duplicate" }));
	const extra = ask("extra").content;
	for (const steps of [
		[batch(...grade(true).content, fauxText(note), ...extra)],
		[grade(true), batch(fauxText(note), ...extra)],
	]) {
		const { chat, histories } = await runAnswer(true, ...steps, duplicate);
		assert.equal(histories.length, steps.length);
		assert.equal(pendingQuestionOf(chat.messages), null);
		assert.equal(mobileSession(chat).question, undefined);
		assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), [note]);
		assert.deepEqual(projectView(chat.messages).flatMap(m => m.parts).filter(p => p.type === "text").map(p => p.text), [note]);
	}
});

test("a paused summary can use lookup results after a progress note without reopening questions", async () => {
	const note = "Let me check your earlier work.";
	const summary = "You matched units today.";
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const lookup = fauxToolCall("query_sessions", { sql: "SELECT title FROM sessions LIMIT 1" }, { id: "history" });
	const send = (message: string, id: string) => fauxToolCall("send_to_user", { message }, { id });
	for (const delivery of [false, true]) {
		const finish = delivery ? batch(send(summary, "summary")) : fauxAssistantMessage(summary);
		for (const steps of [
			[grade(true), batch(fauxText(note), lookup)],
			[batch(...grade(true).content, fauxText(note), lookup, ...ask("extra").content)],
			...(delivery ? [[grade(true), batch(send(note, "note"), lookup)]] : []),
		]) {
			const { chat, histories } = await runAnswer(delivery, ...steps, finish, ask("unexpected"));
			assert.ok(chat.messages.some(m => m.role === "toolResult" && m.toolCallId === "history" && !m.isError));
			assert.equal(histories.length, steps.length + 1);
			assert.match(histories.at(-1)!, /Offline written check/);
			assert.equal(pendingQuestionOf(chat.messages), null);
			assert.equal(mobileSession(chat).question, undefined);
			assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), [note, summary]);
		}
	}
});

test("a refused question or repeat grade cannot cause a paused plain reply to be delivered twice", async () => {
	const note = "Only matching units cancel.";
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const resend = fauxToolCall("send_to_user", { message: note }, { id: "echo" });
	const repeat = fauxToolCall("grade_recall", { grade: "partial", scorePercent: 65, pause: true }, { id: "again" });
	for (const steps of [
		[batch(...grade(true).content, fauxText(note), ...ask("extra").content, resend)],
		[grade(true), batch(fauxText(note), ...ask("extra").content, resend)],
		[batch(...grade(true).content, fauxText(note), repeat)],
		[grade(true), batch(fauxText(note), repeat)],
	]) {
		const { chat, histories } = await runAnswer(true, ...steps, batch(resend));
		assert.equal(histories.length, steps.length);
		assert.equal(pendingQuestionOf(chat.messages), null);
		assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), [note]);
		assert.deepEqual(projectView(chat.messages).flatMap(m => m.parts).filter(p => p.type === "text").map(p => p.text), [note]);
	}
});

test("a continuing question keeps feedback sent later in the same batch", async () => {
	const note = "Only matching units cancel.";
	const send = fauxToolCall("send_to_user", { message: note }, { id: "feedback" });
	const intro = fauxToolCall("send_to_user", { message: "Check the units." }, { id: "intro" });
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const next = ask("next").content;
	for (const { steps, expected } of [
		{ steps: [batch(...grade().content, ...next, send)], expected: [note] },
		{ steps: [grade(), batch(...next, send)], expected: [note] },
		{ steps: [grade(), batch(intro, ...next, send, ...ask("another").content)], expected: ["Check the units.", note] },
	]) {
		const { chat, histories } = await runAnswer(true, ...steps, ask("unexpected"));
		assert.equal(histories.length, steps.length);
		assert.equal(pendingQuestionOf(chat.messages)?.toolCallId, "next");
		assert.equal(mobileSession(chat).question?.id, "next");
		assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), expected);
		const parts = projectView(chat.messages).flatMap(m => m.parts);
		assert.deepEqual(parts.filter(p => p.type === "text").map(p => p.text), expected);
		assert.deepEqual(parts.filter(p => p.type === "tool-explain" && p.state === "input-available").map(p => p.toolCallId), ["next"]);
	}
});

test("the first accepted question after grading survives blocked calls in the batch", async () => {
	const early = fauxToolCall("ask_user_question", { question: "Before grading?" }, { id: "early" });
	const send = fauxToolCall("send_to_user", { message: "Only matching units cancel." }, { id: "delivery" });
	for (const tail of [[], ask("another").content]) {
		const batch = fauxAssistantMessage([early, ...grade().content, send, ...ask("valid").content, ...tail], { stopReason: "toolUse" });
		const { chat, histories } = await runAnswer(true, batch, ask("replacement"));
		assert.equal(histories.length, 1);
		assert.equal(pendingQuestionOf(chat.messages)?.toolCallId, "valid");
		assert.equal(mobileSession(chat).question?.id, "valid");
		const questions = projectView(chat.messages).flatMap(m => m.parts).filter(p => p.type === "tool-explain" && p.state === "input-available");
		assert.deepEqual(questions.map(p => p.toolCallId), ["valid"]);
	}
});

test("the tutor score follows its written answer on desktop and mobile, independently of confidence", async () => {
	const { chat } = await answerWith(grade(), ask("next"));
	const saved = chat.messages.find(m => m.role === "toolResult" && m.toolName === "grade_recall");
	assert.ok(saved?.role === "toolResult");
	const cards = () => projectView(chat.messages).flatMap(m => m.parts).filter(p => p.type === "tool-explain");
	const scores = () => mobileSession(chat).items.filter(i => i.role === "feedback" && i.text.startsWith("Tutor score"));
	assert.equal(cards()[0]?.scorePercent, 65);
	assert.equal(cards()[1]?.scorePercent, undefined);
	assert.deepEqual(scores(), [{ role: "feedback", text: "Tutor score 65%" }]);
	const details = saved.details as { scorePercent?: number };
	details.scorePercent = 0;
	assert.equal(scores()[0]?.text, "Tutor score 0%");
	saved.isError = true;
	assert.deepEqual(scores(), []);
	saved.isError = false;
	delete details.scorePercent;
	assert.equal(cards()[0]?.scorePercent, undefined);
	assert.deepEqual(scores(), [], "historical categories never become invented percentages");
});

test("paused lookups retain distinct feedback and ignore repeated deliveries across generations", async () => {
	const note = "Only matching units cancel.";
	const summary = "Last time you cancelled unlike units.";
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const send = (message: string, id: string) => fauxToolCall("send_to_user", { message }, { id });
	const lookup = fauxToolCall("query_sessions", { sql: "SELECT title FROM sessions LIMIT 1" }, { id: "history" });
	for (const first of [send(note, "first-note"), fauxText(note)]) {
		for (const extra of [[], [send(summary, "final")]]) {
			const { chat, histories } = await runAnswer(true, batch(...grade(true).content, lookup, first),
				batch(send(note, "echo"), ...extra), batch(send(summary, "after-echo")), ask("unexpected"));
			assert.equal(histories.length, extra.length ? 2 : 3);
			assert.equal(pendingQuestionOf(chat.messages), null);
			const expected = [note, summary];
			assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), expected);
			assert.deepEqual(projectView(chat.messages).flatMap(m => m.parts).filter(p => p.type === "text").map(p => p.text), expected);
		}
	}
});

test("repeatedly refusing to grade or respect a pause ends in a visible error", async () => {
	for (const start of [[], [grade(true)]]) {
		const { chat, histories } = await runAnswer(true, ...start, ...Array.from({ length: 10 }, (_, i) => ask("extra-" + i)));
		assert.equal(histories.length, start.length + 3);
		assert.equal(pendingQuestionOf(chat.messages), null);
		const last = chat.messages.at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "error");
		assert.match(last.errorMessage ?? "", /could not finish feedback/i);
	}
});

test("Retry after refused questions still grades the original answer", async () => {
	for (const steps of [
		[ask("a"), ask("b"), ask("c")],
		[ask("a"), { ...feedback(), content: [], stopReason: "error" as const, errorMessage: "Offline" }],
	]) {
		const { chat } = await runAnswer(true, ...steps);
		const chatId = chat.id;
		const original = chat.messages.find(m => m.role === "toolResult" && m.toolCallId === "first");
		assert.ok(original);
		const faux = createFauxCore({});
		faux.setResponses([grade(), ask("next")]);
		const response = await handleChatRequest(new Request("http://test/api/chat", {
			method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, input: { type: "retry" } }),
		}), opts => createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, {
			...opts, toolToggles: { explain: true }, engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		}));
		assert.equal(response.status, 200);
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
		const saved = chatStore.getChat(chatId)!;
		const grades = saved.messages.filter(m => m.role === "toolResult" && m.toolName === "grade_recall" && !m.isError);
		assert.deepEqual(grades.map(m => m.role === "toolResult" && (m.details as { answerId: string }).answerId), [original.id]);
		assert.equal(pendingQuestionOf(saved.messages)?.toolCallId, "next");
	}
});

test("rejected grade followed by prose can recover, while repeated rejection has a limit", async () => {
	const invalid = (id: string) => fauxAssistantMessage([
		fauxToolCall("grade_recall", { grade: "unscorable", scorePercent: 65 }, { id }),
	], { stopReason: "toolUse" });
	const fixed = await answerWith(invalid("bad"), feedback(), grade(), ask("next"));
	assert.equal(pendingQuestionOf(fixed.chat.messages)?.toolCallId, "next");
	assert.equal(fixed.chat.messages.filter(m => m.role === "toolResult" && m.toolName === "grade_recall" && !m.isError).length, 1);
	const failed = await answerWith(invalid("one"), invalid("two"), invalid("three"), ask("unexpected"));
	assert.equal(failed.histories.length, 3);
	const last = failed.chat.messages.at(-1);
	assert.ok(last?.role === "assistant" && last.stopReason === "error");
});

test("a successful grade on the last retry still gets its feedback", async () => {
	const early = fauxToolCall("send_to_user", { message: "Too early" }, { id: "early" });
	const recovered = fauxAssistantMessage([early, ...grade(true).content], { stopReason: "toolUse" });
	const { chat } = await runAnswer(true, ask("a"), ask("b"), recovered, feedback());
	assert.equal(mobileSession(chat).items.filter(i => i.role === "assistant" && i.text.startsWith("Only matching")).length, 1);
});

test("an empty closing turn after a lookup echo still owes a paused summary", async () => {
	const note = "I’ll check the earlier session.";
	const summary = "Last time the units did not match.";
	const batch = (...content: AssistantMessage["content"]) => fauxAssistantMessage(content, { stopReason: "toolUse" });
	const send = (message: string, id: string) => fauxToolCall("send_to_user", { message }, { id });
	const lookup = fauxToolCall("query_sessions", { sql: "SELECT title FROM sessions LIMIT 1" }, { id: "history" });
	const { chat, histories } = await runAnswer(true, batch(...grade(true).content, send(note, "note"), lookup),
		batch(send(note, "echo")), fauxAssistantMessage([]), batch(send(summary, "final")), ask("unexpected"));
	assert.equal(histories.length, 4);
	assert.equal(pendingQuestionOf(chat.messages), null);
	assert.deepEqual(mobileSession(chat).items.filter(i => i.role === "assistant").map(i => i.text), [note, summary]);
});

test("approved lesson → starting point → coaching → fresh application → delayed return, across devices", async () => {
	const { mobileInput } = await import("../src/server/companion/mobile-session.ts");
	const { studyHistory } = await import("../src/server/study.ts");
	const { recallTurn } = await import("../src/server/retention.ts");
	const { checkpointRequest } = await import("../src/core/session-progress.ts");
	const { id: chatId } = chatStore.createChat("Calculate delivery rates");
	chatStore.saveTeaching(chatId, { mode: "compare", revision: 1 });
	const read = () => chatStore.getChat(chatId)!;
	const progress = () => studyHistory().sessions.find(s => s.id === chatId)!;
	chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveTree(chatId, { nodes: [{ id: "rates", title: "Rates" }], edges: [], version: 1 });
	chatStore.saveMessages(chatId, [
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "probe" })], { stopReason: "toolUse" }), id: "assessment" },
		{ id: "done", role: "toolResult", toolCallId: "probe", toolName: "probe_done", timestamp: 1, content: [], details: { ok: true }, isError: false },
	]);
	const turn = async (input: unknown, ...steps: AssistantMessage[]) => {
		const faux = createFauxCore({});
		faux.setResponses(steps.map(step => () => ({ ...step, timestamp: Date.now() })));
		const response = await handleChatRequest(new Request("http://test/api/chat", {
			method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, input }),
		}), opts => createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, {
			...opts, toolToggles: { explain: true },
			engine: { model: opts.recall?.requested ? { ...faux.getModel(), id: "claude-test" } : faux.getModel(), streamFn: faux.streamSimple },
		}));
		assert.equal(response.status, 200);
		const handle = runningTurn(chatId);
		assert.ok(handle);
		return new Response(handle.subscribe()).text();
	};
	const pose = (checkpoint: string, text: string) => fauxAssistantMessage([
		{ type: "thinking", thinking: "Exam solution", thinkingSignature: Buffer.from("narration").toString("base64") },
		fauxToolCall("explain", { ...question, checkpoint, question: text, correctAnswer: "Private key. Reasoning 60, result 40." }, { id: checkpoint }),
	], { stopReason: "toolUse" });
	function respond(target: string) {
		const { revision, question: q } = mobileSession(read());
		assert.equal(q?.id, target);
		assert.doesNotMatch(JSON.stringify(q), /Private key/);
		if (target !== "guided") assert.match(q?.context ?? "", /without hints/);
		return mobileInput(read(), { revision, target, action: "answer", text: "Attempt", confidence: 80 });
	}
	const mark = (id: string, scorePercent: number, pause = false) => fauxAssistantMessage([
		fauxToolCall("grade_recall", { grade: scorePercent === 0 ? "missed" : "independent", scorePercent, pause }, { id }),
	], { stopReason: "toolUse" });
	const mixed = (stage: string, prose: string, text = question.question) => fauxAssistantMessage([
		{ type: "thinking", thinking: "Draft solution" }, fauxText(prose),
		fauxToolCall("explain", { ...question, question: text, checkpoint: stage }, { id: "mixed-" + stage }),
	], { stopReason: "toolUse" });
	const rejected = (stage: string) => read().messages.some(m =>
		m.role === "toolResult" && m.toolCallId === "mixed-" + stage && m.isError);
	const delivery = fauxAssistantMessage([
		fauxToolCall("send_to_user", { message: "Here's the next exercise." }, { id: "delivery" }),
		fauxToolCall("explain", { ...question, checkpoint: "start" }, { id: "mixed-delivery" }),
	], { stopReason: "toolUse" });
	const frames = await turn({ type: "text", text: checkpointRequest }, delivery, mixed("start", "Here is your checkpoint.", "Map miles to hours."), pose("start", "Map miles to hours."));
	assert.match(frames, /Map miles to hours/);
	assert.doesNotMatch(frames, /Draft solution|Exam solution/);
	const transcript = () => JSON.stringify(projectView(read().messages));
	assert.match(JSON.stringify(read().messages), /Exam solution/);
	assert.doesNotMatch(transcript(), /Draft solution|Exam solution/);
	assert.ok(rejected("delivery"));
	assert.ok(rejected("start"));
	const coach = fauxAssistantMessage([{ type: "thinking", thinking: "Coaching trace" }, ...feedback().content]);
	const ordinary = await turn(respond("start"), mark("g1", 0), coach, ask("guided"));
	const grade = read().messages.find(m => m.role === "toolResult" && m.toolName === "grade_recall");
	assert.match(JSON.stringify(grade?.content), /fully worked/);
	assert.equal(progress().teaching.trials[0]?.method, "example");
	const { planTools } = await import("../src/agent/tools/plan.ts");
	const rewrite = await planTools({ chatId, chatStore }).plan_init!.execute("rewrite", { mermaid: "graph TD\n  speed[Speed]" });
	assert.match(JSON.stringify(rewrite.details), /Keep assessed topics.*rates/);
	assert.equal(read().tree?.nodes[0]?.id, "rates");
	assert.match(ordinary, /Coaching trace/);
	assert.match(transcript(), /Draft solution/);
	assert.match(transcript(), /Exam solution/);
	assert.equal(progress().next?.ready, false);
	await turn(respond("guided"), mark("g2", 100), mixed("apply", "Right, the units cancel."), pose("apply", "Plan a train journey."));
	assert.ok(rejected("apply"));
	assert.equal(progress().topics[0]?.checks, 1);
	const prior = read();
	chatStore.saveTree(chatId, { nodes: [{ id: "rates", title: "Rates" }, { id: "speed", title: "Speed" }],
		edges: [{ from: "rates", to: "speed" }], version: 2 });
	const nextStart = fauxAssistantMessage([fauxToolCall("explain", {
		...question, checkpoint: "start", question: "Compare two boats.", nodeId: "speed",
	}, { id: "start-next" })], { stopReason: "toolUse" });
	await turn(respond("apply"), mark("new-topic", 100), feedback(), nextStart);
	assert.equal(mobileSession(read()).question?.id, "start-next");
	assert.equal(progress().next?.title, "Speed");
	const interrupted = read();
	const expandedTree = interrupted.tree!;
	interrupted.messages.pop(); // retry after grading and feedback, before the next pose
	assert.equal(recallTurn(interrupted)?.checkpoint?.nodeId, "speed");
	const guide = fauxAssistantMessage([fauxToolCall("explain", {
		...question, question: "What do the two speeds have in common?", nodeId: "speed",
	}, { id: "guide-speed" })], { stopReason: "toolUse" });
	await turn(respond("start-next"), mark("speed-grade", 0), feedback(), guide);
	const nextGrade = read().messages.find(m => m.role === "toolResult" && m.toolCallId === "speed-grade");
	assert.match(JSON.stringify(nextGrade?.content), /guiding question/);
	assert.deepEqual(progress().teaching.trials.map(t => [t.id, t.method]), [["rates", "example"], ["speed", "guided"]]);
	assert.doesNotMatch(JSON.stringify(progress().teaching), /Private key|Exam solution|correctAnswer/);
	chatStore.saveMessages(chatId, prior.messages);
	await turn(respond("apply"), mark("miss", 0), nextStart, ask("repair"));
	assert.equal(mobileSession(read()).question?.id, "repair");
	chatStore.saveMessages(chatId, prior.messages);
	chatStore.saveTree(chatId, prior.tree!);
	const { weakestRequest } = await import("../src/core/plan-readiness.ts");
	const { sessionReport } = await import("../src/server/session-target.ts");
	await turn(respond("apply"), mark("weak", 0, true), feedback());
	const plan = await sessionReport(chatId, undefined, "readiness").json();
	assert.equal(plan.weakest, "rates");
	assert.equal(plan.topics[0].score, 0);
	assert.doesNotMatch(JSON.stringify(plan), /Private key|Exam solution|correctAnswer/);
	const weak = read();
	weak.messages.push({ id: "pick", role: "user", timestamp: Date.now(), content: weakestRequest });
	assert.equal(recallTurn(weak)?.coach?.id, "rates");
	assert.equal(recallTurn(weak)?.checkpoint, undefined);
	const revisit = recallTurn(weak, Date.now() + 2 * 86_400_000);
	assert.equal(revisit?.checkpoint?.nodeId, "rates");
	assert.equal(revisit?.requested, true);

	// Interrupt Speed for a practice question on Rates. The grading turn
	// also needs the return instruction, even when no checkpoint is due.
	const { newAnswerResult } = await import("../src/core/native-messages.ts");
	const { recallPrompt } = await import("../src/agent/tools/retention.ts");
	weak.tree = expandedTree;
	const pick = weak.messages.pop()!;
	const speed = { ...question, checkpoint: "start" as const, question: "Compare two boats.", nodeId: "speed" };
	const first = questionDataFromCall("explain", "start-next", speed);
	const start = newAnswerResult(first.id, "explain", buildAnswer(first, { text: "Attempt" }));
	const at = Date.now();
	weak.messages.push({ ...nextStart, id: "speed-pose", timestamp: at }, { ...start, timestamp: at + 1 },
		{ role: "toolResult", id: "speed-mark", toolCallId: "g", toolName: "grade_recall", isError: false,
			timestamp: at + 2, content: [], details: { answerId: start.id, grade: "independent", scorePercent: 100 } },
		{ ...pick, timestamp: at + 3 });
	assert.equal(recallTurn(weak, at + 3)?.resume, "Speed");
	const drill = questionDataFromCall("explain", "drill", question);
	weak.messages.push({ ...ask("drill"), id: "drill-pose", timestamp: at + 4 },
		{ ...newAnswerResult(drill.id, "explain", buildAnswer(drill, { text: "Attempt" })), timestamp: at + 5 });
	const grading = recallTurn(weak, at + 5);
	assert.equal(grading?.answer?.nodeId, "rates");
	assert.equal(grading?.checkpoint, undefined);
	assert.match(recallPrompt(grading, true), /resume the interrupted topic.*"Speed"/);

	chatStore.saveMessages(chatId, prior.messages);
	await turn(respond("apply"), mark("g3", 100, true), feedback());
	const report = progress();
	assert.equal(report.next?.label, "Follow-up check", JSON.stringify(report));
	assert.equal(report.next.ready, false);
	assert.equal(report.topics[0]?.attempts[0]?.change, 100);
	assert.equal(report.delayed, 0);
	assert.doesNotMatch(JSON.stringify(report), /Private key/);
	const resumed = read();
	resumed.messages.push({ id: "return", role: "user", timestamp: report.next.due, content: "Continue." });
	assert.equal(recallTurn(resumed, report.next.due)?.checkpoint?.stage, "followup");
	resumed.messages.pop();
	const shift = 8 * 86_400_000;
	chatStore.saveMessages(chatId, resumed.messages.map(m => ({ ...m, timestamp: m.timestamp - shift })));
	assert.equal(progress().next?.ready, true);
	await turn({ type: "text", text: checkpointRequest }, ask("wrong"), pose("followup", "Estimate a factory output."));
	// At a topic boundary, the overdue check takes priority. Success on
	// that check must still allow a new starting sample before instruction.
	const beforeWeek = read();
	chatStore.saveTree(chatId, expandedTree);
	await turn(respond("followup"), mark("advance", 100), feedback(), nextStart);
	assert.equal(mobileSession(read()).question?.id, "start-next");
	assert.equal(progress().next?.title, "Speed");
	chatStore.saveMessages(chatId, beforeWeek.messages);
	await turn(respond("followup"), mark("stay", 0), nextStart, ask("repair-week"));
	assert.equal(mobileSession(read()).question?.id, "repair-week");
	chatStore.saveMessages(chatId, beforeWeek.messages);
	chatStore.saveTree(chatId, prior.tree!);
	await turn(respond("followup"), mark("g4", 100, true), feedback());
	assert.equal(progress().teaching.rows[0]?.solved, 1);
	assert.equal(progress().efficiency.gain, 100);
	assert.deepEqual(progress().teaching.rows[0]?.efficiency, progress().efficiency);
	assert.deepEqual(studyHistory().efficiency, progress().efficiency);
	assert.equal(progress().delayed, 1);
	assert.equal(progress().independent, 1);
	assert.equal(progress().next?.label, "Follow-up check");
});

test("opening instructions reach the tutor before a batched question or delivery can end coaching", async () => {
	for (const mode of ["compare", "guided"] as const) for (const deliver of [false, true]) {
		const early = fauxToolCall("send_to_user", { message: "Too early." }, { id: "early" });
		const batch = fauxAssistantMessage([...grade().content, ...(deliver ? [early] : []), ...ask("premature").content], { stopReason: "toolUse" });
		const next = fauxAssistantMessage([fauxText("Coaching after the assignment."), ...ask("correct").content], { stopReason: "toolUse" });
		const { chat, histories } = await runLesson(deliver, mode, batch, next);
		assert.equal(histories.length, 2);
		assert.match(histories[1]!, mode === "compare" ? /fully worked analogous example/ : /focused guiding question/);
		assert.equal(mobileSession(chat).question?.id, "correct");
		assert.doesNotMatch(JSON.stringify(projectView(chat.messages)), /Too early\.|premature/);
		const marks = chat.messages.filter(m => m.role === "toolResult" && m.toolName === "grade_recall" && !m.isError);
		assert.equal(marks.length, 1);
		const mark = marks[0]!;
		assert.ok(mark.role === "toolResult");
		assert.equal((mark.details as { trial?: string }).trial, mode === "compare" ? "example" : undefined);
	}
});
