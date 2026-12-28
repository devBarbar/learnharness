import assert from "node:assert/strict";
import test from "node:test";
import { gradeRecall, recallPrompt } from "../src/agent/tools/retention.ts";
import { lessonChecks, nextReview, recallAt, retentionReport, type Check } from "../src/core/retention.ts";
import { derivePlanStatusesLh } from "../src/core/contracts/plan.ts";
import { buildAnswer, explainInputObject, questionDataFromCall, questionNeedsReveal, quizInputObject } from "../src/core/question-core.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";
import { studyObservations } from "../src/core/study.ts";

const min = 60_000;
const start: Check = { chatId: "lesson", nodeId: "a", title: "Rates", answerId: "a", at: min, posed: min, grade: "independent", confidence: 70 };
const other: Check = { ...start, nodeId: "b", title: "Units", answerId: "b", at: 11 * min };
const review: Check = { ...start, task: "why", answerId: "r", posed: 16 * min, at: 18 * min, confidence: 90 };

test("both check tools tell the tutor to omit unsupported concept attribution", () => {
	for (const tool of [quizInputObject, explainInputObject]) {
		assert.match(JSON.stringify(tool.properties.testedStatement), /including after a proposal.*every necessary condition.*Never copy from a learner message.*multi-part questions/);
		assert.match(JSON.stringify(tool.properties.nodeId), /ungraded off-map clarification.*opening proposal.*first node/);
		const required: readonly string[] = tool.required ?? [];
		assert.ok(!required.includes("testedStatement"));
	}
});

test("interleave A while studying B and keep practice in the current lesson", () => {
	const local = [start, other];
	const report = retentionReport([{ ...start, chatId: "elsewhere" }, ...local]);
	assert.equal(report.personal, 15 * min);
	assert.equal(nextReview(report, local, 15 * min), undefined);
	const due = nextReview(report, local, 16 * min);
	assert.equal(due?.nodeId, "a");
	assert.equal(due?.chatId, "lesson");
	const instructions = recallPrompt({ due });
	assert.match(instructions, /review="why"/);
	assert.match(instructions, /open proposal.*defer the review until after that check is answered/);
	assert.doesNotMatch(instructions, /prediction/);
	assert.match(instructions, /preceding explanation supplied the answer.*without cues/);
	assert.match(instructions, /When giving the review, ask no other question/);
	assert.match(instructions, /no deferral reason remains, give the due review now/);
	assert.equal(nextReview(retentionReport([start]), [start], 16 * min), undefined);
	assert.equal(recallAt(15 * min, 15 * min), 0.8);
});

test("a single requested check ends after feedback even on a miss with a review due", () => {
	const local = [start, other];
	const due = nextReview(retentionReport(local), local, 16 * min);
	const instructions = recallPrompt({ answer: { ...other, grade: undefined, needsGrade: true }, due }, true);
	assert.match(instructions, /just one check, set pause=true on grade_recall even for a wrong answer/);
	assert.match(instructions, /Give feedback once and stop/);
	assert.match(instructions, /When continuing a lesson, give feedback and call the appropriate question tool/);
	assert.match(instructions, /just one check also defers any further review/);
});

test("a blocked review leaves later eligible targets available with their own credit", () => {
	const local: Check[] = [
		{ ...start, grade: "misconception" },
		{ ...other, task: undefined, posed: 2 * min, at: 3 * min },
		{ ...start, nodeId: "c", title: "Current", answerId: "c", posed: 18 * min, at: 19 * min },
	];
	const report = retentionReport([...local, { ...other, chatId: "foreign" }]);
	const due = nextReview(report, local, 20 * min);
	assert.equal(due?.nodeId, "a");
	assert.deepEqual(due?.alternatives?.map(t => t.nodeId), ["b"]);
	assert.match(recallPrompt({ due }), /first uncued alternative[\s\S]*\["b","Units","why",null\]/);
	const after = [...local, { ...review, nodeId: "b", title: "Units", posed: 20 * min, at: 21 * min }];
	const later = retentionReport(after);
	assert.equal(later.topics.find(t => t.nodeId === "a")?.attempts.length, 0);
	assert.equal(later.topics.find(t => t.nodeId === "b")?.attempts.length, 1);
	assert.equal(nextReview(later, after, 22 * min), undefined);
	assert.equal(nextReview(later, after, 36 * min)?.reason, "misconception");
});

test("a due misconception keeps its target when the preceding explanation gives away the reasoning", () => {
	const local: Check[] = [{ ...start, grade: "misconception" }, other];
	const report = retentionReport(local);
	const due = nextReview(report, local, 12 * min);
	assert.equal(due?.reason, "misconception");
	const prompt = recallPrompt({ due });
	assert.match(prompt, /nodeId="a", review="why"/);
	assert.match(prompt, /Test the same misconception with a changed premise/);
	assert.match(prompt, /Defer if you cannot identify the earlier false assumption/);
	assert.match(prompt, /reasoning being tested, defer until the same target can be tested without cues/);
	assert.match(prompt, /Never substitute another aspect of the topic/);
	assert.doesNotMatch(prompt, /test another taught aspect/);

	// Continuing the current topic without a review gives the earlier one no credit.
	const continued = [...local, { ...other, answerId: "next", posed: 12 * min, at: 13 * min }];
	const later = retentionReport(continued);
	assert.equal(later.stats.count, 0);
	assert.deepEqual(nextReview(later, continued, 14 * min), due);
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
	// Not rating an answer says nothing either way.
	assert.equal(a(model({ ...review, confidence: undefined })).interval, a(model({ ...review, confidence: 50 })).interval);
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

test("an open proposal stays ungraded and only the subsequent check contributes evidence", () => {
	const chat = structuredClone(cuedCheck);
	const template = chat.messages.find(m => m.role === "assistant")!;
	assert.ok(template.role === "assistant");
	chat.tree = { version: 1, nodes: [{ id: "a", title: "Spread" }], edges: [] };
	const proposal = { question: "How would you measure consistency?" };
	const ask = questionDataFromCall("ask", "invent", proposal);
	assert.equal(ask.mode, "text");
	assert.equal(questionNeedsReveal("ask_user_question", proposal, "teach"), false);
	const response = buildAnswer(ask, { text: "Compare the ranges." });
	assert.equal(response.correct, undefined);
	chat.messages = [{ ...template, id: "p1", timestamp: 14 * min, stopReason: "toolUse",
		content: [{ type: "toolCall", id: ask.id, name: "ask_user_question", arguments: proposal }] },
		{ ...newAnswerResult(ask.id, "ask_user_question", response), timestamp: 15 * min }];
	assert.deepEqual(lessonChecks(chat), []);
	assert.deepEqual(studyObservations(chat, new Map()), []);

	// Another topic becomes due while the learner is proposing a rule.
	// The proposal must neither consume the review nor postpone its due time.
	const prior = [{ ...start, chatId: chat.id, nodeId: "prior" }, { ...other, chatId: chat.id }];
	const pending = () => {
		const local = [...prior, ...lessonChecks(chat)];
		return nextReview(retentionReport(local), local, 16 * min);
	};
	assert.equal(pending()?.nodeId, "prior");

	const input = { nodeId: "a", type: "check" as const, question: "Why do these samples have the same range?",
		correctAnswer: "They share both extremes." };
	assert.equal(questionNeedsReveal("explain", input, "teach"), true);
	const check = questionDataFromCall("explain", "verify", input);
	chat.messages.push({ ...template, id: "p2", timestamp: 15 * min, stopReason: "toolUse",
		content: [{ type: "toolCall", id: check.id, name: "explain", arguments: input }] },
		{ ...newAnswerResult(check.id, "explain", buildAnswer(check, { text: input.correctAnswer })), timestamp: 16 * min });
	assert.deepEqual(lessonChecks(chat).map(c => c.nodeId), ["a"]);
	assert.equal(pending()?.nodeId, "prior");
	const claim = "The range is the maximum minus the minimum.";
	const anchors = new Map([[claim, ["spread"]]]);
	assert.deepEqual(studyObservations(chat, anchors).map(o => [o.detail, o.concepts]), [[input.correctAnswer, []]]);
	const tagged = structuredClone(chat);
	const pose = tagged.messages[2]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	pose.content[0].arguments = { ...input, testedStatement: claim };
	assert.deepEqual(studyObservations(tagged, anchors).map(o => o.concepts), [["spread"]]);
	anchors.set(claim, ["spread", "another"]);
	assert.deepEqual(studyObservations(tagged, anchors).map(o => o.concepts), [[]]);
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
	await assert.rejects(grade.execute("bad", { grade: "independent", scorePercent: 0 }), /zero points/);
	await gradeRecall(check).execute("ambiguous", { grade: "unscorable", scorePercent: null });
	const result = await grade.execute("g", { grade: "independent", scorePercent: 100 });
	await assert.rejects(grade.execute("again", { grade: "missed", scorePercent: 0 }));
	chat.messages.push({ ...template, id: "grader", timestamp: 19 * min, stopReason: "toolUse",
		content: [{ type: "toolCall", id: "g", name: grade.name, arguments: { grade: "independent" } }] },
		{ role: "toolResult", id: "graded", timestamp: 19 * min, toolCallId: "g", toolName: grade.name,
			details: result.details, content: [], isError: false });
	assert.equal(derivePlanStatusesLh(chat.tree, chat.messages).current, "b");
	assert.equal(studyObservations(chat, new Map()).at(-1)?.correct, true);
	const invalid = structuredClone(chat);
	const old = invalid.messages.at(-1)!;
	assert.ok(old.role === "toolResult");
	old.details = { answerId: check.answerId, grade: "independent", scorePercent: 0 };
	assert.equal(lessonChecks(invalid).at(-1)?.grade, "unscorable");
	assert.equal(retentionReport(lessonChecks(invalid)).stats.count, 0);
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
