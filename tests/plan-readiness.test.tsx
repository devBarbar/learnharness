import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkpointQueue, unfinishedTopic } from "../src/core/session-progress.ts";
import { planReadiness, weakestRequest } from "../src/core/plan-readiness.ts";
import type { Check } from "../src/core/retention.ts";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";
import { ReadinessPanel, gradeLabel } from "../components/plan-readiness.tsx";
import { PlanDiagram } from "../components/plan-diagram.tsx";
import { blockLayout, chartMeasure } from "../components/plan-layout.ts";

const day = 86_400_000;
const nodes = [{ id: "a", title: "CPU" }, { id: "b", title: "Memory" }, { id: "c", title: "Timed mock exam at 81 of 90" }];
const edges = [{ from: "a", to: "b" }, { from: "b", to: "c" }];
const session = { ...cuedCheck, tree: { nodes, edges, version: 1 } };
const cold: Check = { chatId: session.id, nodeId: "a", title: "CPU", answerId: "start", posed: 1, at: 2,
	checkpoint: "start", scorePercent: 45, grade: "partial", question: "Private starting question" };
const practice: Check = { ...cold, checkpoint: undefined, posed: 3, at: 4, answerId: "practice" };
const apply: Check = { ...cold, checkpoint: "apply", posed: 5, at: 6, answerId: "apply", grade: "independent", scorePercent: 100 };
const later: Check = { ...apply, checkpoint: "followup", posed: day + 6, at: day + 7, answerId: "later" };
const report = (...history: Check[]) => planReadiness(session, history, 2 * day);
const topic = (...history: Check[]) => report(cold, practice, apply, ...history).topics[0]!;

test("only independent delayed checks confirm a topic, and a later struggle lowers readiness", () => {
	assert.equal(topic().level, "recheck");
	assert.equal(topic({ ...later, posed: day + 5 }).level, "recheck");
	assert.equal(topic({ ...practice, at: day }, later).level, "recheck");
	assert.equal(topic(later).level, "confirmed");
	assert.equal(topic(later, { ...practice, posed: day + 8, at: day + 9 }).level, "weak");
	for (const c of [{ ...later, skipped: true }, { ...later, repeated: true }, { ...later, helped: true },
		{ ...later, grade: "unscorable" as const }, { ...later, grade: "assisted" as const }]) {
		assert.notEqual(topic(c).level, "confirmed");
		assert.equal(topic(c).attempts[0]?.score, undefined);
	}
	assert.equal(topic({ ...later, scorePercent: 0, grade: "missed" }).score, 0);
	assert.equal(topic({ ...later, scorePercent: 0, grade: "missed" }).level, "weak");
	assert.equal(report(practice).topics[0]?.level, "unscored");
	assert.equal(gradeLabel(report(practice).topics[0]!), "Practice only");
	assert.equal(report().weakest, undefined);
});

test("guided success cannot undo a setback and restore confirmation", () => {
	for (const setback of [
		{ ...practice, grade: "missed" as const, posed: 2 * day, at: 2 * day + 1 },
		{ ...later, grade: "assisted" as const, posed: 2 * day, at: 2 * day + 1 },
	]) {
		const coached = { ...practice, grade: "independent" as const, posed: 2 * day + 100, at: 2 * day + 200 };
		assert.equal(topic(later, setback).level, "weak");
		assert.equal(topic(later, setback, coached).level, "recheck");
		const fresh = { ...later, posed: 4 * day, at: 4 * day + 1 };
		assert.equal(topic(later, setback, coached, fresh).level, "confirmed");
	}
});

test("a skipped or assisted last attempt cannot complete the final check", () => {
	const targetDate = "2027-02-01";
	const end = new Date(targetDate + "T00:00:00").getTime();
	const final = { ...later, checkpoint: "final" as const, posed: end - 601000, at: end - 600000 };
	const label = (attempt: Check) => planReadiness({ ...session, targetDate }, [cold, practice, apply, attempt], end - 100).topics[0]?.next;
	assert.equal(label(final), "Final check complete");
	for (const attempt of [{ ...final, skipped: true }, { ...final, grade: "assisted" as const }, { ...final, helped: true }]) {
		assert.match(label(attempt)!, /No further check/);
	}
	assert.equal(report(practice).topics[0]?.next, "Check after practice");
});

test("coaching an earlier weak topic preserves unfinished branches and check dates", () => {
	const plan = { ...session, tree: { version: 1, nodes: [...nodes, { id: "x", title: "X" }, { id: "z", title: "Practice exam technique" }],
		edges: [...edges, { from: "x", to: "z" }] } };
	const checks = [cold, practice, { ...apply, grade: "partial" as const, scorePercent: 55 },
		{ ...cold, nodeId: "x", title: "X", posed: 8, at: 9, grade: "independent" as const, scorePercent: 100 }];
	const before = checkpointQueue(plan, checks, 100);
	assert.equal(before[0]?.stage, "followup");
	const result = planReadiness(plan, checks, 100);
	assert.equal(result.weakest, "a");
	assert.equal(result.topics.at(-1)?.mock, false);
	checks.push({ ...practice, posed: 11, at: 12 });
	assert.equal(unfinishedTopic(checks)?.nodeId, "x");
	assert.deepEqual(checkpointQueue(plan, checks, 100), before);
	checks.push({ ...practice, nodeId: "x", title: "X", posed: 13, at: 14 });
	const after = checkpointQueue(plan, checks, 100);
	assert.equal(after[0]?.stage, "apply");
	assert.equal(after[0]?.nodeId, "x");
	assert.deepEqual(after[1], before[0]);
});

test("a completed application closes the previous branch even if an older start was never applied", () => {
	const plan = { ...session, tree: { version: 1, nodes: [...nodes.slice(0, 2), { id: "x", title: "X" }, { id: "n", title: "N" }], edges: [] } };
	const checks = [cold, practice, apply,
		{ ...cold, nodeId: "x", title: "X", posed: 7, at: 8, grade: "independent" as const, scorePercent: 100 },
		{ ...cold, nodeId: "b", title: "Memory", posed: 9, at: 10 },
		{ ...practice, nodeId: "b", title: "Memory", posed: 11, at: 12 },
		{ ...apply, nodeId: "b", title: "Memory", posed: 13, at: 14 }];
	const opening = checkpointQueue(plan, checks, 100)[0]!;
	assert.equal(opening.nodeId, "n");
	assert.equal(opening.stage, "start");
	assert.equal(opening.afterPractice, false);
	assert.equal(opening.due, 100);
	assert.equal(unfinishedTopic(checks), undefined);
	// A later detour cannot reopen an older abandoned start either.
	checks.push({ ...practice, posed: 15, at: 16 });
	assert.deepEqual(checkpointQueue(plan, checks, 100)[0], opening);
	assert.equal(unfinishedTopic(checks), undefined);
});

test("coaching an applied topic preserves a practice-only topic awaiting its first score", () => {
	const plan = { ...session, tree: { version: 1, nodes: [...nodes, { id: "x", title: "X" }], edges } };
	const checks = [cold, practice, { ...apply, grade: "partial" as const, scorePercent: 55 },
		{ ...practice, nodeId: "x", title: "X", posed: 7, at: 8, grade: "independent" as const }];
	const before = checkpointQueue(plan, checks, 100);
	assert.equal(before[0]?.nodeId, "x");
	assert.equal(before[0]?.afterPractice, true);
	assert.equal(planReadiness(plan, checks, 100).weakest, "a");
	checks.push({ ...practice, posed: 9, at: 10 });
	assert.deepEqual(checkpointQueue(plan, checks, 100), before);
	assert.equal(unfinishedTopic(checks)?.nodeId, "x");
});

test("weakest targeting respects time, grade eligibility, separate exams and pending results", () => {
	const poor = { ...apply, scorePercent: 55, grade: "partial" as const };
	const sample = report(cold, practice, poor);
	assert.equal(sample.weakest, "a");
	assert.equal(sample.topics[0]?.change, 10);
	assert.equal(sample.topics[0]?.due, day + poor.at);
	assert.equal(sample.topics[1]?.next, "After earlier topics");
	assert.equal(report(cold, practice, poor, later).topics[1]?.next, "Starting point");
	assert.equal(sample.topics[2]?.mock, true);
	assert.equal(report({ ...cold, nodeId: "c" }).weakest, undefined);
	assert.equal(report(cold, { ...apply, needsGrade: true }).weakest, undefined);
	assert.equal(planReadiness({ ...session, targetDate: "2027-02-01" }, [cold], Date.parse("2027-02-02")).weakest, undefined);
	assert.equal(report(cold, practice, apply, later).weakest, undefined);
	assert.equal(report(cold, { ...cold, nodeId: "b", scorePercent: 0 }).weakest, "b");
	assert.doesNotMatch(JSON.stringify(sample), /Private starting question|firstQuestion/);
	assert.ok(readFileSync("ios/Conversation.swift","utf8").includes(JSON.stringify(weakestRequest)));
});

test("readiness uses the same labels on the map, list and topic history without counting the mock", () => {
	const result = report(cold, practice, apply, later);
	const grades = new Map(result.topics.map(t => [t.id, t]));
	const layout = blockLayout(nodes, edges, chartMeasure, true);
	const map = renderToStaticMarkup(<PlanDiagram layout={layout} nodes={nodes} edges={edges}
		grades={grades} statusOf={() => "current"} markerId="map" />);
	assert.match(map, /data-grade="confirmed"/);
	assert.match(map, /100% · Confirmed/);
	const list = renderToStaticMarkup(<ReadinessPanel report={result} current="a" page={{ list: true }} change={() => {}} />);
	assert.match(list, /1 of 2 confirmed/);
	assert.match(list, /Mock exam/);
	const detail = renderToStaticMarkup(<ReadinessPanel report={result} page={{ list: false, id: "a" }} change={() => {}} />);
	assert.match(detail, /Independent after a delay/);
	assert.match(detail, /55 percentage points/);
	assert.match(detail, /Follow-up check/);
});
