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

async function answerWith(...steps: AssistantMessage[]) {
	const { id: chatId } = chatStore.createChat("Offline written check");
	chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveTree(chatId, { nodes: [{ id: "rates", title: "Rates" }], edges: [], version: 1 });
	chatStore.saveMessages(chatId, [
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "probe" })], { stopReason: "toolUse" }), id: "assessment" },
		{ id: "done", role: "toolResult", toolCallId: "probe", toolName: "probe_done", timestamp: 1, content: [], details: { ok: true }, isError: false },
		{ ...ask("first"), id: "pose" },
	]);
	const faux = createFauxCore({});
	const histories: string[] = [];
	faux.setResponses(steps.map(step => context => {
		histories.push(JSON.stringify(context.messages));
		return step;
	}));
	const answer = buildAnswer(questionDataFromCall("explain", "first", question), { text: "They cancel.", confidence: 50 });
	const input = { type: "answer", toolCallId: "first", answer };
	const response = await handleChatRequest(new Request("http://test/api/chat", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, input }),
	}), opts => createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, {
		...opts, toolToggles: { explain: true }, engine: { model: faux.getModel(), streamFn: faux.streamSimple },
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
