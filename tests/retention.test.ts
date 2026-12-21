import assert from "node:assert/strict";
import test from "node:test";
import { gradeRecall, recallPrompt } from "../src/agent/tools/retention.ts";
import { lessonChecks, nextReview, recallAt, retentionReport, type Check } from "../src/core/retention.ts";
import { derivePlanStatusesLh } from "../src/core/contracts/plan.ts";
import { buildAnswer, questionDataFromCall } from "../src/core/question-core.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";
import { studyObservations } from "../src/core/study.ts";

const min = 60_000;
const start: Check = { chatId: "lesson", nodeId: "a", title: "Rates", answerId: "a", at: min, posed: min, grade: "independent" };
const other: Check = { ...start, nodeId: "b", title: "Units", answerId: "b", at: 11 * min };
const review: Check = { ...start, task: "why", answerId: "r", posed: 16 * min, at: 18 * min, confidence: 90 };

test("interleave A while studying B and keep practice in the current lesson", () => {
	const local = [start, other];
	const report = retentionReport([{ ...start, chatId: "elsewhere" }, ...local]);
	assert.equal(report.personal, 15 * min);
	assert.equal(nextReview(report, local, 15 * min), undefined);
	const due = nextReview(report, local, 16 * min);
	assert.equal(due?.nodeId, "a");
	assert.equal(due?.chatId, "lesson");
	assert.match(recallPrompt({ due }), /review="why"/);
	assert.equal(nextReview(retentionReport([start]), [start], 16 * min), undefined);
	assert.equal(recallAt(15 * min, 15 * min), 0.8);
});

test("shared prediction moves a little and independent topic strength grows with confidence", () => {
	const model = (c: Check) => retentionReport([start, other, c]);
	const good = model(review);
	const weak = model({ ...review, confidence: 30 });
	const assisted = model({ ...review, grade: "assisted", confidence: 100 });
	const a = (r: typeof good) => r.topics.find(t => t.nodeId === "a")!;
	assert.ok(good.personal > 15 * min);
	assert.ok(assisted.personal < 15 * min);
	assert.ok(a(good).interval > a(weak).interval);
	assert.ok(a(assisted).interval < 15 * min);
	assert.equal(a(good).next, "apply");
	assert.equal(a(assisted).next, "why");
	assert.equal(a(good).attempts[0]?.gap, 15 * min);
	assert.equal(good.stats.held, 1);
	assert.equal(assisted.stats.held, 0);
	assert.equal(good.topics.find(t => t.nodeId === "b")?.interval, good.personal);
	const again = retentionReport([start, review, { ...review, task: "apply", posed: 68 * min, at: 70 * min, grade: "partial" }]);
	assert.equal(again.first.count, 1);
	assert.equal(again.repeated.count, 1);
	assert.equal(again.repeated.bands[0]?.held, 0);
});

test("skip, unanswered, unscorable and immediate retries do not train the curve", () => {
	for (const c of [{ ...review, skipped: true }, { ...review, grade: undefined },
		{ ...review, grade: "unscorable" as const }, { ...review, posed: min + 1 }]) {
		const r = retentionReport([start, c]);
		assert.equal(r.stats.count, 0);
		assert.equal(r.personal, 15 * min);
	}
	const local = [start, other, review];
	assert.equal(nextReview(retentionReport(local), local, 29 * min), undefined);
});

test("written confidence and one tutor grade survive replay without moving the plan", async () => {
	const chat = structuredClone(cuedCheck);
	const template = chat.messages.find(m => m.role === "assistant")!;
	assert.ok(template.role === "assistant");
	chat.tree = { version: 1, nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Units" }], edges: [] };
	chat.messages = [];
	for (const [i, nodeId] of ["a", "b", "a"].entries()) {
		const input = { nodeId, type: "check" as const, question: "Why?", correctAnswer: "The units cancel.",
			...(i === 2 ? { review: "why" as const } : {}) };
		const timestamp = [min, 11 * min, 17 * min][i]!;
		const q = questionDataFromCall("explain", "call" + i, input);
		const ad = buildAnswer(q, { text: "Equal factors cancel.", confidence: 90 });
		assert.equal(buildAnswer(q, { dontKnow: true, confidence: 90 }).confidence, undefined);
		chat.messages.push({ ...template, id: "pose" + i, timestamp, stopReason: "toolUse",
			content: [{ type: "toolCall", id: q.id, name: "explain", arguments: input }] },
			{ ...newAnswerResult(q.id, "explain", ad), timestamp: timestamp + min });
	}
	const check = lessonChecks(chat).at(-1)!;
	assert.equal(check.confidence, 90);
	assert.ok(check.needsGrade);
	assert.equal(retentionReport(lessonChecks(chat)).stats.count, 0);
	const grade = gradeRecall(check);
	for (const scorePercent of [-1, 101, 45.5, null])
		await assert.rejects(grade.execute("bad", { grade: "partial", scorePercent }));
	await assert.rejects(grade.execute("bad", { grade: "unscorable", scorePercent: 0 }));
	await gradeRecall(check).execute("ambiguous", { grade: "unscorable", scorePercent: null });
	const result = await grade.execute("g", { grade: "independent", scorePercent: 100 });
	await assert.rejects(grade.execute("again", { grade: "missed", scorePercent: 0 }));
	chat.messages.push({ ...template, id: "grader", timestamp: 19 * min, stopReason: "toolUse",
		content: [{ type: "toolCall", id: "g", name: grade.name, arguments: { grade: "independent" } }] },
		{ role: "toolResult", id: "graded", timestamp: 19 * min, toolCallId: "g", toolName: grade.name,
			details: result.details, content: [], isError: false });
	assert.equal(derivePlanStatusesLh(chat.tree, chat.messages).current, "b");
	assert.equal(studyObservations(chat, new Map()).at(-1)?.correct, true);
	const report = retentionReport(lessonChecks(chat));
	assert.equal(report.stats.count, 1);
	assert.equal(report.stats.held, 1);
	assert.deepEqual(report, retentionReport(lessonChecks(structuredClone(chat))));
	assert.deepEqual(lessonChecks({ ...chat, kind: "practice" }), []);
});

test("linked written misconceptions override older success while uncertain evidence stays unranked", async () => {
	const { studyReport } = await import("../src/core/study.ts");
	const chat = structuredClone(cuedCheck);
	const template = chat.messages.find(m => m.role === "assistant")!;
	assert.ok(template.role === "assistant");
	chat.tree = { version: 1, nodes: [{ id: "a", title: "Rates" }], edges: [] };
	const statement = "Equal factors cancel.";
	const input = { nodeId: "a", type: "check" as const, question: "Why?", correctAnswer: statement, testedStatement: statement };
	const q = questionDataFromCall("explain", "written", input);
	const ad = buildAnswer(q, { text: "All factors cancel.", confidence: 95 });
	chat.messages = [{ ...template, id: "pose", timestamp: min, stopReason: "toolUse",
		content: [{ type: "toolCall", id: q.id, name: "explain", arguments: input }] },
		{ ...newAnswerResult(q.id, "explain", ad), timestamp: 2 * min }];
	const answerId = lessonChecks(chat)[0]!.answerId;
	const grade = { answerId, grade: "misconception" };
	chat.messages.push({ role: "toolResult", id: "graded", timestamp: 3 * min, toolCallId: "g", toolName: "grade_recall",
		details: grade, content: [], isError: false });
	const node = { id: "n", name: "Rates", statement, aliases: [], createdAt: chat.createdAt, provenance: [{ chatId: chat.id, messageId: "pose" }] };
	function report(ids = ["n"]) {
		return studyReport([node], [], [{ at: 1, chatId: chat.id, label: "Correct", detail: "", concepts: ["n"], focus: "apply", correct: true },
			...studyObservations(chat, new Map([[statement, ids]]))], new Set([chat.id])).concepts[0]!;
	}
	assert.equal(report().priority, 3);
	assert.match(report().next, /counterexample/);
	assert.equal(report(["n", "another"]).priority, 1);
	grade.grade = "missed";
	assert.match(report().next, /Reconstruct/);
	grade.grade = "unscorable";
	assert.equal(report().priority, 1);
});
