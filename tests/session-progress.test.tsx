import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LearningEfficiency } from "../components/learning-efficiency.tsx";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionTarget, targetInstructions, targetWindow, validTarget } from "../src/core/session-target.ts";
import { cardProgress, nextCheckpoint, sessionProgress } from "../src/core/session-progress.ts";
import { lessonChecks, recallAt, retentionReport, type Check } from "../src/core/retention.ts";
import { openingMethod } from "../src/core/teaching-method.ts";
import { gradeRecall } from "../src/agent/tools/retention.ts";
import { efficiency } from "../src/core/learning-efficiency.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { buildAnswer, questionDataFromCall, questionNeedsReveal } from "../src/core/question-core.ts";
import { SessionEvidenceButton } from "../components/session-progress.tsx";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const day = 86_400_000;
const chat = { ...cuedCheck, tree: { version: 1, nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }], edges: [] } };
const cold: Check = { chatId: chat.id, nodeId: "a", title: "Rates", answerId: "cold", posed: 1, at: 2,
	checkpoint: "start", scorePercent: 0, grade: "missed", confidence: 90 };
const guided: Check = { ...cold, answerId: "guided", posed: 3, at: 4, checkpoint: undefined };
const apply: Check = { ...cold, answerId: "apply", posed: 5, at: 6, checkpoint: "apply", grade: "partial", scorePercent: 50 };
const week: Check = { ...apply, checkpoint: "week", answerId: "week", posed: 7 * day + 6, at: 7 * day + 7, grade: "independent", scorePercent: 100 };

test("legacy check eligibility is preserved while future checks use adaptive intervals", () => {
	assert.equal(nextCheckpoint(chat, [], 1)?.stage, "start");
	assert.equal(nextCheckpoint({ ...chat, kind: "practice" }, [], 1), undefined);
	assert.equal(nextCheckpoint(chat, [guided], 5)?.stage, "start");
	// Coaching opens the application. Without any it opens by itself later.
	assert.equal(nextCheckpoint(chat, [cold], 5)?.due, cold.at + 3 * day);
	assert.equal(nextCheckpoint(chat, [cold, guided], 5)?.stage, "apply");
	const single = { ...chat, tree: { ...chat.tree, nodes: chat.tree.nodes.slice(0, 1) } };
	const progress = (extra: Check[]) => sessionProgress(single, [cold, guided, apply, ...extra], 31 * day);
	assert.equal(progress([]).next?.due, apply.at + day);
	assert.equal(progress([{ ...week, posed: week.posed - 1 }]).delayed, 0);
	for (const attempt of [{ ...week, skipped: true }, { ...week, repeated: true }, { ...week, helped: true },
		{ ...week, scorePercent: undefined }, { ...week, grade: "assisted" as const }]) {
		const report = progress([attempt]);
		assert.equal(report.delayed, 0);
		assert.equal(report.next?.due, week.at + day);
		assert.equal(report.topics[0]?.attempts[0]?.change, undefined);
	}
	const late = { ...week, posed: 30 * day, at: 30 * day + 1 };
	const report = progress([late, late]);
	assert.ok(report.next && report.next.due > late.at + day);
	assert.equal(report.delayed, 1);
	assert.equal(report.independent, 1);
	assert.equal(report.confidence, 90);
	assert.equal(report.score, 50);
	assert.equal(report.topics[0]?.attempts[1]?.change, 100);
	const done = progress([week, { ...week, checkpoint: "month", posed: 30 * day + 6, at: 30 * day + 7, grade: "missed", scorePercent: 0 }]);
	assert.equal(done.next?.due, 31 * day + 7);
	assert.equal(done.independent, 1);
	assert.equal(done.delayed, 2);
	assert.equal(done.topics[0]?.attempts[0]?.gap, 23 * 1440 - 1);
	assert.equal(done.topics[0]?.attempts[0]?.elapsed, 30);
	assert.equal(nextCheckpoint(chat, [cold, guided, apply, { ...guided, nodeId: "b", at: day }], 8 * day)?.stage, "followup");
});

test("the curve includes dated delayed attempts, isolates sessions and releases a held gap on a miss", () => {
	const follow = { ...week, checkpoint: "followup" as const, posed: 5 * day + apply.at, at: 5 * day + apply.at + 1 };
	const final = { ...follow, answerId: "final", checkpoint: "final" as const, posed: follow.at + 10 * day, at: follow.at + 10 * day + 1 };
	const history = [cold, guided, apply, follow, final];
	const report = retentionReport([...history, final, { ...final, chatId: "other" }]);
	assert.equal(report.stats.count, 2);
	assert.equal(report.stats.count, sessionProgress(chat, history, final.at).delayed);
	const topic = report.topics.find(t => t.chatId === chat.id)!;
	assert.deepEqual(topic.attempts.map(a => a.gap), [5 * day, 10 * day]);
	assert.ok(recallAt(day, topic.interval) > 0.9);
	const practice = { ...guided, posed: follow.at + 60_000, at: follow.at + 180_000, grade: "partial" as const, scorePercent: 60 };
	const afterPractice = retentionReport([cold, guided, apply, follow, practice]).topics[0]!;
	assert.equal(afterPractice.stats.count, 1);
	assert.equal(afterPractice.heldGap, 0);
	assert.equal(afterPractice.interval, 5 * day * 0.65);
	assert.ok(recallAt(day, afterPractice.interval) > 0.9);
	const adaptive = { ...follow, checkpoint: undefined, task: "why" as const };
	assert.ok(retentionReport([cold, guided, apply, adaptive]).topics[0]!.interval >= 5 * day);
	const loss = { ...final, grade: "missed" as const, scorePercent: 0 };
	const after = retentionReport([...history.slice(0, -1), loss]).topics[0]!;
	assert.equal(after.streak, 0);
	assert.ok(after.interval < 5 * day);
	for (const c of [{ ...follow, helped: true }, { ...follow, skipped: true }, { ...follow, repeated: true },
		{ ...follow, posed: apply.at + day - 1 }]) {
		assert.equal(retentionReport([cold, guided, apply, c]).stats.count, 0);
	}
});

test("failed prerequisites block descendants, allow unrelated study and reopen after a successful retry", () => {
	const tree = { ...chat.tree, nodes: [...chat.tree.nodes, { id: "c", title: "Distance" }],
		edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] };
	const assisted = [cold, guided, { ...apply, grade: "assisted" as const }];
	assert.equal(nextCheckpoint({ ...chat, tree }, assisted, 9)?.nodeId, "a");
	assert.equal(nextCheckpoint({ ...chat, tree }, [...assisted, { ...week, checkpoint: "apply" }], week.at)?.nodeId, "b");
	for (const grade of ["missed", "partial"] as const) {
		const history = [cold, guided, { ...apply, grade }];
		assert.equal(nextCheckpoint({ ...chat, tree }, history, 9)?.nodeId, "a");
		assert.equal(nextCheckpoint({ ...chat, tree: { ...tree, edges: tree.edges.slice(0, 1) } }, history, 9)?.nodeId, "c");
		const detour = { ...guided, at: 10, posed: 9, nodeId: "b" };
		assert.equal(nextCheckpoint({ ...chat, tree }, [...history, detour], 11)?.nodeId, "a");
		assert.equal(nextCheckpoint({ ...chat, tree }, [...history, detour, week], week.at)?.nodeId, "b");
	}
});

test("teaching assignments survive a mode change, only the first eligible return counts", async () => {
	const compare = { mode: "compare" as const, revision: 1 };
	const first = { ...cold, trial: "example" as const };
	const other = { ...cold, nodeId: "b", answerId: "second" };
	assert.equal(openingMethod(undefined, [cold], cold), undefined);
	assert.equal(openingMethod(compare, [cold], cold)?.method, "example");
	assert.equal(openingMethod(compare, [first, other], other)?.method, "guided");
	assert.equal(openingMethod(compare, [guided, cold], cold), undefined);
	const fixed = openingMethod({ ...compare, mode: "guided" }, [cold], cold);
	const grade = { grade: "missed" as const, scorePercent: 0 };
	const response = await gradeRecall(cold, fixed).execute("fixed", grade);
	assert.match(JSON.stringify(response.content), /guiding question/);
	assert.deepEqual(response.details, { ...grade, answerId: cold.answerId, coachingAssigned: true });
	const pause = await gradeRecall(cold, openingMethod(compare, [cold], cold)).execute("pause", { ...grade, pause: true });
	assert.doesNotMatch(JSON.stringify(pause), /trial|fully worked/);
	const sample = { ...week, checkpoint: "followup" as const, ...grade };
	const retry = { ...week, checkpoint: "final" as const, answerId: "again", posed: week.at + day, at: week.at + day + 1 };
	const history = [first, guided, apply, sample, retry];
	const report = sessionProgress(chat, history, retry.at).teaching;
	assert.equal(report.mode, "usual");
	assert.equal(report.rows[0]?.solved, 0);
	assert.equal(report.rows[0]?.scored, 1);
	assert.equal(report.trials[0]?.result?.score, 0);
	assert.deepEqual(sessionProgress({ ...chat, teaching: compare }, history, retry.at).teaching.trials, report.trials);
	assert.equal(sessionProgress(chat, [guided, ...history], retry.at).teaching.trials.length, 0);
	for (const c of [{ ...sample, helped: true }, { ...sample, repeated: true }, { ...sample, posed: apply.at + day - 1 }]) {
		assert.equal(sessionProgress(chat, [first, guided, apply, c], retry.at).teaching.rows[0]?.scored, 0);
	}
});

test("efficiency pools paired gains, counts effort through the first delayed check and shows timing coverage", () => {
	const minute = 60_000;
	const timed = [
		{ ...cold, trial: "example" as const, scorePercent: 20, grade: "partial" as const, posed: 0, at: 2 * minute },
		{ ...guided, posed: 2 * minute, at: 4 * minute },
		{ ...guided, skipped: true, answerId: "skip", posed: 4 * minute, at: 4 * minute },
		{ ...apply, posed: 4 * minute, at: 6 * minute },
		{ ...week, checkpoint: "followup" as const, scorePercent: 80, posed: day + 6 * minute, at: day + 8 * minute },
		{ ...week, checkpoint: "final" as const, answerId: "retry", posed: 2 * day + 8 * minute, at: 2 * day + 9 * minute },
	];
	const report = (checks: Check[]) => sessionProgress(chat, checks, 3 * day);
	const solo = report(timed).efficiency;
	assert.deepEqual(solo, { topics: 1, answers: 4, gain: 60, timedAnswers: 4, timedTopics: 1,
		timedGain: 60, timedMs: 8 * minute, perTen: 150, perHour: 450 });
	assert.equal(report(timed.slice(0, 4)).efficiency.perTen, undefined);
	assert.equal(report([guided, ...timed]).efficiency.topics, 0);
	assert.equal(report([cold, guided, apply, week]).efficiency.perHour, undefined);
	const other = timed.map((c, i): Check => ({ ...c, nodeId: "b", answerId: "b-" + i,
		...(i === 0 && { trial: "guided" }),
		...(i === 4 && { grade: "missed", scorePercent: 0, at: c.posed + 10 * minute + 1 }),
	}));
	const mixed = report([...timed, ...other]);
	const incomplete = report(other).efficiency;
	assert.equal(incomplete.perTen, -50);
	assert.equal(incomplete.perHour, undefined);
	assert.deepEqual(mixed.efficiency, efficiency([solo, incomplete]));
	assert.equal(mixed.efficiency.perTen, 50);
	assert.equal(mixed.efficiency.perHour, 450);
	assert.equal(mixed.efficiency.timedAnswers, 7);
	assert.equal(mixed.efficiency.timedTopics, 1);
	const markup = renderToStaticMarkup(<LearningEfficiency value={mixed.efficiency} />);
	assert.match(markup, /\+50 points.*per 10 answered checks/);
	assert.match(markup, /\+450 points.*per estimated answering hour/);
	assert.match(markup, /7\/8 answers timed · 1\/2 topics fully timed/);
	assert.deepEqual(mixed.teaching.rows.map(row => row.efficiency), [solo, incomplete]);
	other[4]!.at--;
	assert.equal(report(other).efficiency.perHour, -75);
	other[4]!.at = other[4]!.posed;
	assert.equal(report(other).efficiency.perHour, undefined);
	const noChange = report(timed.map(c => ({ ...c, trial: undefined, scorePercent: 20 })));
	assert.equal(noChange.efficiency.perHour, 0);
	assert.equal(noChange.efficiency.perTen, 0);
	assert.equal(noChange.teaching.trials.length, 0);
});

test("a submitted starting check stays pending until the tutor grades it", () => {
	const report = sessionProgress(chat, [{ ...cold, needsGrade: true, grade: undefined, scorePercent: undefined }], 3);
	assert.equal(report.next, undefined);
	const attempt = report.topics[0]?.attempts[0];
	assert.equal(attempt?.kind, "Starting point");
	assert.equal(attempt?.result, "Awaiting grade");
});

const february = { ...chat, targetDate: "2027-02-01", tree: { ...chat.tree, nodes: chat.tree.nodes.slice(0, 1) } };
const on = (date: string) => new Date(date).getTime();
const jan10 = on("2027-01-10T09:00:00");
const jan31 = on("2027-01-31T09:00:00");
const exam = on("2027-02-01T00:00:00");
const started = [cold, guided, { ...apply, grade: "independent" as const, scorePercent: 100 }]
	.map(c => ({ ...c, posed: jan10 + c.posed - 6, at: jan10 + c.at - 6 }));

test("an exam deadline adjusts spacing, keeps dates stable and replaces an overdue queue with a final check", () => {
	const plan = sessionProgress(february, started, jan10);
	assert.equal(plan.targetDate, "2027-02-01");
	assert.equal(plan.next?.label, "Follow-up check");
	assert.equal(plan.finalWindow, jan31);
	assert.match(plan.next?.reason ?? "", /independently/);
	assert.ok(plan.next && plan.next.due < jan31 && plan.next.due > jan10);
	assert.equal(sessionProgress(february, started, jan10 + 3_600_000).next?.due, plan.next.due);
	const weak = [...started.slice(0,2), { ...started[2]!, grade: "missed" as const, scorePercent: 0 }];
	assert.ok(sessionProgress(february, weak, jan10).next!.due < plan.next.due);
	const nearer = { ...february, targetDate: "2027-01-14" };
	assert.ok(sessionProgress(nearer, started, jan10).next!.due < plan.next.due);
	const final = sessionProgress(february, started, jan31);
	assert.equal(final.next?.label, "Final check");
	assert.equal(final.next?.ready, true);
	assert.equal(final.next?.due, jan31);
	assert.equal(final.delayed, 0);
	assert.equal(sessionProgress(february, started, exam).next, undefined);
	assert.equal(sessionProgress(february, started, exam).targetReached, true);
	const completed = [...started, { ...started[2]!, answerId: "last", checkpoint: "final" as const, posed: jan31, at: jan31 + 1 }];
	const finished = sessionProgress(february, completed, jan31 + 2);
	assert.equal(finished.next, undefined);
	assert.equal(finished.independent, 1);
	for (const targetDate of ["2027-01-12", "2027-02-28", "2027-03-31", null]) {
		const edited = sessionProgress({ ...february, targetDate }, completed, jan31 + 2);
		assert.deepEqual(edited.topics, finished.topics);
		assert.equal(edited.delayed, 1);
		// After success at a 21-day gap, the next 42-day interval fits
		// before a March exam. A February exam needs the final check sooner.
		if (targetDate === "2027-01-12") assert.equal(edited.next, undefined);
		else if (targetDate === "2027-02-28") {
			assert.equal(edited.next?.label, "Final check");
			assert.equal(edited.next.due, on("2027-02-27T09:00:00"));
		} else {
			assert.equal(edited.next?.label, "Follow-up check");
			assert.equal(edited.next.due, jan31 + 1 + 42 * day);
		}
	}
});

test("successes expand without a last-minute pileup before February 1", () => {
	for (const firstTry of ["independent", "missed"] as const) {
		const history: Check[] = [...started.slice(0, 2), { ...started[2]!, grade: firstTry }];
		const slots = [];
		let now = jan10;
		for (let i = 0; i < 12; i++) {
			const next = nextCheckpoint(february, history, now);
			if (!next) break;
			assert.ok(next.due > now && next.due < exam);
			const hour = new Date(next.due).getHours();
			assert.ok(hour >= 9 && hour < 21);
			slots.push(next);
			now = next.due + 60_000;
			history.push({ ...started[2]!, checkpoint: next.stage, posed: next.due, at: now, answerId: String(i) });
		}
		assert.equal(slots.at(-1)?.stage, "final");
		assert.equal(slots.at(-1)?.due, jan31);
		assert.ok(slots.length >= 2 && slots.length <= 6);
	}
});

test("short study windows never manufacture delayed credit or schedule after an exam", () => {
	const late = started.map(c => ({...c, at: c.at + jan31 - jan10, posed: c.posed + jan31 - jan10 }));
	const next = sessionProgress(february, late, jan31).next!;
	assert.equal(next.label, "Final check");
	assert.ok(next.due > jan31 && next.due < exam);
	const quick = { ...late[2]!, checkpoint: "final" as const, answerId: "quick", posed: next.due, at: next.due + 10 };
	assert.equal(sessionProgress(february, [...late, quick], quick.at).delayed, 0);
	assert.equal(sessionProgress(february, [...late, quick], quick.at).next, undefined);
	assert.equal(sessionProgress(february, [...late, { ...quick, helped: true }], quick.at).next?.label, "Final check");
	const tooLate = late.map(c => ({ ...c, posed: c.posed - jan31 + exam - 60_000, at: c.at - jan31 + exam - 60_000 }));
	assert.equal(sessionProgress(february, tooLate, exam - 1).next, undefined);
});

test("no-deadline reviews expand after success, compress after a miss and skip repeated cases", () => {
	const lesson = { ...february, targetDate: null };
	const due = nextCheckpoint(lesson, started, jan10)!.due;
	const sample = { ...started[2]!, answerId: "return", checkpoint: "followup" as const, posed: due, at: due + 50 };
	const success = sessionProgress(lesson, [...started, sample, sample], sample.at);
	assert.equal(success.delayed, 1);
	assert.ok(success.next!.due - sample.at > due - jan10);
	const prompted = { ...guided, posed: due - 5_000, at: due - 1_000 };
	assert.equal(sessionProgress(lesson, [...started, prompted, sample], sample.at).delayed, 0);
	const miss = sessionProgress(lesson, [...started, { ...sample, grade: "missed", scorePercent: 0 }], sample.at);
	assert.equal(miss.delayed, 1);
	assert.equal(miss.independent, 0);
	assert.ok(miss.next!.due < success.next!.due);
	assert.equal(sessionProgress(lesson, [...started, { ...sample, repeated: true }], sample.at).delayed, 0);
});

test("only valid dates from a successful handoff are used, and learner overrides win", () => {
	assert.equal(validTarget("2027-02-29"), false);
	assert.equal(validTarget("2028-02-29"), true);
	assert.equal(validTarget("2027-02-01T00:00Z"), false);
	const handoff = { ...chat, messages: [{ id: "p", role: "toolResult" as const, toolName: "probe_done", toolCallId: "t",
		isError: false, timestamp: jan10, content: [], details: { ok: true, targetDate: "2027-02-01" } }] };
	assert.equal(sessionTarget(handoff), "2027-02-01");
	assert.equal(sessionTarget({ ...handoff, targetDate: null }), undefined);
	assert.equal(sessionTarget({ ...handoff, targetDate: "2027-04-04" }), "2027-04-04");
	assert.match(targetInstructions(handoff, jan10), /2027-02-01/);
	assert.match(targetInstructions(handoff, exam), /has arrived/);
	assert.equal(targetWindow({ ...chat, targetDate: "2027-03-29" })?.final, on("2027-03-28T09:00:00"));
});

test("a new topic gets its own check before coaching and earlier teaching prevents a false gain", () => {
	const checks = [cold, guided, apply];
	const next = nextCheckpoint(chat, checks, 7);
	assert.equal(next?.nodeId, "b");
	assert.equal(next?.stage, "start");
	assert.equal(next?.due, 7);
	assert.equal(sessionProgress(chat, checks, 7).next?.followUp, true);
	assert.equal(sessionProgress(chat, [], 7).next?.followUp, false);
	const ordered = { ...chat, tree: { ...chat.tree, nodes: [...chat.tree.nodes].reverse(), edges: [{ from: "a", to: "b" }] } };
	assert.equal(nextCheckpoint(ordered, [], 7)?.nodeId, "a");
	assert.equal(nextCheckpoint(ordered, checks, 7)?.nodeId, "a");
	assert.equal(nextCheckpoint(ordered, [...checks, week], week.at)?.nodeId, "b");
	const legacy = [{ ...guided, at: 1, posed: 1, answerId: "old" }];
	assert.equal(sessionProgress(chat, legacy, 2).next?.label, "Check after practice");
	const history = sessionProgress(chat, [...legacy, ...checks], 7).topics[0]!;
	assert.equal(history.attempts.at(-1)?.kind, "Check after practice");
	assert.equal(history.attempts[0]?.change, undefined);
});

test("replay catches duplicate cases and assistance omitted from tutor verdicts", () => {
	const record = structuredClone(chat);
	const template = record.messages.find(m => m.role === "assistant")!;
	assert.ok(template.role === "assistant");
	record.messages = [];
	for (const [i, question] of ["Find speed", "Task 2: **Find speed**", "Find time"].entries()) {
		const timestamp = day * (i + 1);
		const input = { nodeId: "a", type: "check" as const, checkpoint: "start" as const, question, correctAnswer: "Private key" };
		assert.equal(questionNeedsReveal("explain", input, "teach"), false);
		const q = questionDataFromCall("explain", "c" + i, input);
		const result = newAnswerResult(q.id, "explain", buildAnswer(q, i === 0 ? { dontKnow: true } : { text: "my answer" }));
		record.messages.push({ ...template, id: "pose" + i, timestamp, stopReason: "toolUse",
			content: [{ type: "toolCall", id: q.id, name: "explain", arguments: input }] },
			{ ...result, timestamp: timestamp + 10 },
			{ role: "toolResult", id: "grade" + i, toolCallId: "g" + i, toolName: "grade_recall", isError: false,
				timestamp: timestamp + 11, content: [], details: { answerId: result.id, grade: "independent", scorePercent: 100 } });
	}
	const at = new Date(3 * day + 2).toISOString();
	record.sideChats = [{ id: "hint", open: true, createdAt: at, anchor: { messageId: "pose2", partId: "p", blockIndex: 0, blockText: "" },
		messages: [{ id: "m", role: "user", text: "hint?", at }] }];
	const checks = lessonChecks(record);
	assert.equal(checks[0]?.scorePercent, 0);
	assert.equal(checks[0]?.grade, "missed");
	assert.equal(checks[1]?.repeated, true);
	assert.equal(checks[2]?.helped, true);
	assert.equal(checks[2]?.grade, "assisted");
	record.messages.unshift({ role: "toolResult", id: "map", toolName: "plan_init", toolCallId: "previous",
		isError: false, timestamp: 1, content: [], details: { tree: record.tree } });
	record.tree = { ...record.tree, nodes: record.tree.nodes.slice(1) };
	assert.equal(lessonChecks(record).length, 0);
	const recovered = sessionProgress(record, lessonChecks(record, undefined, true), 4 * day);
	assert.match(recovered.topics[0]!.title, /Rates \(earlier plan\)/);
	assert.equal(recovered.next?.title, "Speed");
});

test("flashcard totals leave out archived ideas and deleted cards", () => {
	const cards = cardProgress({ propositions: [
		{ id: "inactive", archived: true, cues: [{ latestRating: 1 }] },
		{ id: "active", cues: [{ latestRating: 1 }, { latestRating: null }, { latestRating: 4 }, { deleted: true, latestRating: 1 }] },
	], statistics: { activity: [{ count: 7 }, { count: 4 }] } });
	assert.deepEqual(cards, { active: 3, rated: 2, again: 1, reviews: 11 });
});

test("the teaching guide compares both openings without changing the session", async () => {
	const session = sessionProgress(chat, [], 0);
	const requests: string[] = [];
	const f = await mountPluginChrome({ activate() {} }, <SessionEvidenceButton chatId={chat.id} />, {
		pathname: "/", fetch: async (_url, init) => {
			requests.push(init?.method ?? "GET");
			return Response.json({ ...session, teaching: { ...session.teaching, mode: "guided" } });
		},
	});
	try {
		const progress = document.querySelector("dialog")!;
		progress.showModal = () => { progress.open = true; };
		await f.click(document.querySelector<HTMLButtonElement>('button[aria-label="Session progress"]')!);
		const guide = progress.querySelector<HTMLDialogElement>('dialog[aria-label="Compare teaching styles"]')!;
		guide.showModal = () => { guide.open = true; };
		guide.close = () => { guide.open = false; };
		await f.click(progress.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!);
		assert.ok(guide.open);
		assert.match(guide.textContent!, /Current setting · Guided questions/);
		assert.equal(guide.querySelectorAll("blockquote").length, 2);
		for (const text of ["Worked examples", "Guided questions", "Usual tutoring", "Compare both", "24 hours"]) {
			assert.ok(guide.textContent!.includes(text));
		}
		await f.click(guide.querySelector("button")!);
		assert.ok(progress.open && !guide.open);
		assert.equal(progress.querySelector('[aria-pressed="true"]')?.textContent, "Guided questions");
		assert.deepEqual(requests, ["GET"]);
	} finally { await f.close(); }
});

test("a session shows its saved checks and starts the next one in place, also with a question open", async () => {
	const session = { ...sessionProgress(chat, [cold, guided, apply], 9 * day), open: "question" as const, openQuestion: "call_open" };
	const sent: unknown[] = [];
	const f = await mountPluginChrome({ activate() {} }, <SessionEvidenceButton chatId={chat.id} unsent={question => question === "call_open" ? "Half an answer" : undefined} />, { pathname: "/", fetch: async (url, init) => {
		if (init?.method === "PUT") {
			assert.deepEqual(JSON.parse(String(init.body)), { id: chat.id, action: "set-teaching", revision: 0, mode: "compare" });
			return Response.json({ ...session, teaching: { ...session.teaching, mode: "compare", revision: 1 } });
		}
		if (init?.method === "POST") {
			assert.equal(url, "/api/study");
			sent.push(JSON.parse(String(init.body)));
			return sent.length === 1 ? Response.json({ error: "This check changed in the meantime. Refresh and try again." }, { status: 409 }) : Response.json({ id: chat.id });
		}
		assert.equal(url, "/api/study?session=" + chat.id);
		return Response.json(session);
	} });
	try {
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => { dialog.open = true; };
		dialog.close = () => { dialog.open = false; };
		const press = (name: string) => f.click(Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === name)!);
		await f.click(document.querySelector<HTMLButtonElement>('button[aria-label="Session progress"]')!);
		assert.match(dialog.textContent!, /\+50 points from starting score/);
		assert.match(dialog.textContent!, /1 lesson check ·/);
		assert.match(dialog.textContent!, /Learning efficiency/);
		assert.match(dialog.textContent!, /return for an unaided check/);
		await press("Compare both");
		assert.match(dialog.textContent!, /Solved independently after 24/);
		assert.equal(dialog.querySelector('[aria-pressed="true"]')?.textContent, "Compare both");
		assert.match(dialog.textContent!, /The question you left open is set aside\./);
		await press("Take the check");
		assert.match(dialog.querySelector('[role="alert"]')!.textContent!, /changed in the meantime/);
		assert.equal(dialog.open, true);
		await press("Take the check");
		assert.deepEqual(sent[1], { kind: "check", id: chat.id, title: session.next!.title, label: session.next!.label, question: "call_open", draft: "Half an answer" });
		assert.equal(dialog.open, false);
	} finally { await f.close(); }
});

test("after the target date one button goes on without a date", async () => {
	const session = { ...sessionProgress(chat, [cold], 9 * day), targetDate: "2020-01-02", targetReached: true };
	const f = await mountPluginChrome({ activate() {} }, <SessionEvidenceButton chatId={chat.id} unsent={() => undefined} />, { pathname: "/", fetch: async (_url, init) => {
		if (init?.method !== "PUT") return Response.json(session);
		assert.deepEqual(JSON.parse(String(init.body)), { id: chat.id, targetDate: null, previous: "2020-01-02" });
		return Response.json({ ...session, targetDate: undefined, targetReached: false });
	} });
	try {
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => { dialog.open = true; };
		await f.click(document.querySelector<HTMLButtonElement>('button[aria-label="Session progress"]')!);
		await f.click(Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === "Keep reviewing without a date")!);
		assert.doesNotMatch(dialog.textContent!, /Keep reviewing without a date|has passed/);
		assert.match(dialog.textContent!, /No deadline/);
	} finally { await f.close(); }
});

test("a skipped, repeated or unscorable follow-up changes spacing without revoking a passed prerequisite", () => {
	const tree = { ...chat.tree, edges: [{ from: "a", to: "b" }] };
	const passed = [cold, guided, { ...apply, grade: "independent" as const, scorePercent: 100 }];
	const follow = { ...week, checkpoint: "followup" as const };
	const lesson = { ...chat, tree };
	const started = [cold, guided].map(c => ({ ...c, nodeId: "b", posed: c.posed + 10, at: c.at + 10 }));
	for (const c of [{ ...follow, skipped: true }, { ...follow, repeated: true }, { ...follow, helped: true },
		{ ...follow, grade: "unscorable" as const }, { ...follow, grade: "assisted" as const }]) {
		const next = nextCheckpoint(lesson, [...passed, c], c.at);
		assert.equal(next?.nodeId, "b");
		assert.equal(next?.stage, "start");
		assert.equal(nextCheckpoint(lesson, [...passed, ...started, c], c.at)?.stage, "apply");
	}
	for (const grade of ["missed", "partial"] as const) {
		const c = { ...follow, grade, scorePercent: grade === "missed" ? 0 : 55 };
		assert.equal(nextCheckpoint(lesson, [...passed, c], c.at)?.nodeId, "a");
		const expanded = { ...lesson, tree: { ...tree, nodes: [...tree.nodes, { id: "c", title: "Time" }] } };
		const next = nextCheckpoint(expanded, [...passed, ...started, c], c.at);
		assert.equal(next?.nodeId, "b");
		assert.equal(next?.stage, "apply");
	}
});

test("pausing and resuming from Session progress toggles the check affordance cleanly", async () => {
	let current = { ...sessionProgress(chat, [cold, guided, apply], 9 * day), open: undefined };
	const puts: unknown[] = [];
	const f = await mountPluginChrome({ activate() {} }, <SessionEvidenceButton chatId={chat.id} unsent={() => undefined} />, { pathname: "/", fetch: async (_url, init) => {
		if (init?.method !== "PUT") return Response.json(current);
		const body = JSON.parse(String(init.body)) as { paused?: boolean };
		puts.push(body);
		current = { ...current, paused: body.paused ? true : undefined };
		return Response.json(current);
	} });
	try {
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => { dialog.open = true; };
		const press = (name: string) => f.click(Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === name)!);
		await f.click(document.querySelector<HTMLButtonElement>('button[aria-label="Session progress"]')!);
		assert.match(dialog.textContent!, /Included in Continue learning/);
		assert.ok(Array.from(dialog.querySelectorAll("button")).some(b => b.textContent === "Take the check"));
		await press("Pause in Next");
		assert.deepEqual(puts[0], { id: chat.id, action: "set-paused", paused: true });
		assert.match(dialog.textContent!, /Paused in Continue learning/);
		assert.ok(!Array.from(dialog.querySelectorAll("button")).some(b => b.textContent === "Take the check"));
		await press("Resume in Next");
		assert.deepEqual(puts[1], { id: chat.id, action: "set-paused", paused: false });
		assert.ok(Array.from(dialog.querySelectorAll("button")).some(b => b.textContent === "Take the check"));
	} finally { await f.close(); }
});
