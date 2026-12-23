import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { cardProgress, nextCheckpoint, sessionProgress } from "../src/core/session-progress.ts";
import { lessonChecks, type Check } from "../src/core/retention.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { buildAnswer, questionDataFromCall, questionNeedsReveal } from "../src/core/question-core.ts";
import { SessionEvidenceButton, LearningEvidence } from "../components/session-progress.tsx";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const day = 86_400_000;
const chat = { ...cuedCheck, tree: { version: 1, nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }], edges: [] } };
const cold: Check = { chatId: chat.id, nodeId: "a", title: "Rates", answerId: "cold", posed: 1, at: 2,
	checkpoint: "start", scorePercent: 0, grade: "missed", confidence: 90 };
const guided: Check = { ...cold, answerId: "guided", posed: 3, at: 4, checkpoint: undefined };
const apply: Check = { ...cold, answerId: "apply", posed: 5, at: 6, checkpoint: "apply", grade: "partial", scorePercent: 50 };
const week: Check = { ...apply, checkpoint: "week", answerId: "week", posed: 7 * day + 6, at: 7 * day + 7, grade: "independent", scorePercent: 100 };

test("only one timely fresh check per stage counts, even when resuming late", () => {
	assert.equal(nextCheckpoint(chat, [], 1)?.stage, "start");
	assert.equal(nextCheckpoint({ ...chat, kind: "practice" }, [], 1), undefined);
	assert.equal(nextCheckpoint(chat, [guided], 5)?.stage, "start");
	assert.equal(nextCheckpoint(chat, [cold], 5), undefined);
	assert.equal(nextCheckpoint(chat, [cold, guided], 5)?.stage, "apply");
	const progress = (extra: Check[]) => sessionProgress(chat, [cold, guided, apply, ...extra], 31 * day);
	assert.equal(progress([]).next?.due, week.posed);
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
	assert.equal(report.next?.due, late.at + 7 * day);
	assert.equal(report.delayed, 1);
	assert.equal(report.independent, 1);
	assert.equal(report.confidence, 90);
	assert.equal(report.score, 50);
	assert.equal(report.topics[0]?.attempts[1]?.change, 100);
	const done = progress([week, { ...week, checkpoint: "month", posed: 30 * day + 6, at: 30 * day + 7, grade: "missed", scorePercent: 0 }]);
	assert.equal(done.next, undefined);
	assert.equal(done.independent, 1);
	assert.equal(done.delayed, 2);
	assert.equal(done.topics[0]?.attempts[0]?.gap, 23 * 1440 - 1);
	assert.equal(done.topics[0]?.attempts[0]?.elapsed, 30);
	assert.equal(nextCheckpoint(chat, [cold, guided, apply, { ...guided, nodeId: "b", at: day }], 8 * day)?.stage, "week");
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
});

test("progress uses actual flashcard reviews, distinguishes unavailable data and opens checks in the current session", async () => {
	const cards = cardProgress({ propositions: [
		{ id: "inactive", archived: true, cues: [{ latestRating: 1 }] },
		{ id: "active", cues: [{ latestRating: 1 }, { latestRating: null }, { latestRating: 4 }, { deleted: true, latestRating: 1 }] },
	], statistics: { activity: [{ count: 7 }, { count: 4 }] } });
	assert.deepEqual(cards, { active: 3, rated: 2, again: 1, reviews: 11 });
	const session = sessionProgress(chat, [cold, guided, apply], 9 * day);
	let started = 0;
	const f = await mountPluginChrome({ activate() {} }, <>
		<LearningEvidence data={{ sessions: [session], cards }} />
		<SessionEvidenceButton chatId={chat.id} start={() => { started++; return true; }} />
	</>, { pathname: "/", fetch: async url => {
		assert.equal(url, "/api/study");
		return Response.json({ sessions: [session] });
	} });
	try {
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => { dialog.open = true; };
		dialog.close = () => { dialog.open = false; };
		assert.match(document.body.textContent!, /11 reviews in 14 days/);
		assert.equal(document.querySelector("section a")?.getAttribute("href"), "/chat/" + chat.id);
		await f.click(document.querySelector<HTMLButtonElement>('button[aria-label="Session progress"]')!);
		assert.match(dialog.textContent!, /\+50 points from starting score/);
		await f.click(Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === "Take check without hints")!);
		assert.equal(started, 1);
		assert.equal(dialog.open, false);
	} finally { await f.close(); }
});
