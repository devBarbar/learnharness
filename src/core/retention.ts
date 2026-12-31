import type { ChatRecord } from "./contracts/chat.ts";
import type { LhMessage } from "./native-messages.ts";
import { projectSessionEvidence, type SessionEvidenceEvent } from "./session-evidence.ts";

import { checkpointStages, type CheckpointStage } from "./question-core.ts";
import { normalizedTask, practiceHelp } from "./practice-evidence.ts";
import { byTopic, progression } from "./session-progress.ts";
import { isMethod, type TeachingMethod } from "./teaching-method.ts";

export const targetRecall = 0.8;
const minute = 60_000;
const day = 1440 * minute;
export const grades = ["independent", "assisted", "partial", "missed", "misconception", "unscorable"] as const;
type Grade = typeof grades[number];
type Task = "why" | "apply";
export interface Check {
	chatId: string;
	nodeId: string;
	title: string;
	answerId: string;
	at: number;
	posed: number;
	task?: Task;
	checkpoint?: CheckpointStage;
	question?: string;
	scorePercent?: number;
	helped?: boolean;
	repeated?: boolean;
	grade?: Grade;
	confidence?: number;
	skipped?: boolean;
	needsGrade?: boolean;
	trial?: TeachingMethod;
	/** The plan no longer has this topic. */
	dropped?: true;
	/** The step that was missing. For the tutor only, never for a report. */
	miss?: string;
}

export function validScore(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

// Bind to the saved answer, since provider call IDs can recur after retries.
// Historical categories carry no percentage.
export function recallVerdicts(messages: readonly LhMessage[]) {
	const verdicts = new Map<string, { grade: Grade; scorePercent?: number; trial?: TeachingMethod; miss?: string }>();
	for (const message of messages) {
		if (message.role !== "toolResult" || message.toolName !== "grade_recall" || message.isError) continue;
		const data = message.details as { answerId?: string; grade?: Grade; scorePercent?: unknown; trial?: unknown; miss?: unknown } | undefined;
		if (!data?.answerId || !data.grade || !grades.includes(data.grade) || verdicts.has(data.answerId)) continue;
		const scorePercent = data.grade !== "unscorable" && validScore(data.scorePercent) ? data.scorePercent : undefined;
		const grade = data.grade === "independent" && scorePercent === 0 ? "unscorable" : data.grade;
		verdicts.set(data.answerId, { grade, scorePercent: grade === "unscorable" ? undefined : scorePercent,
			...(typeof data.miss === "string" && { miss: data.miss.slice(0, 300) }), ...(isMethod(data.trial) && { trial: data.trial }) });
	}
	return verdicts;
}

export function lessonChecks(chat: ChatRecord, evidence?: SessionEvidenceEvent[], includeHistory = false): Check[] {
	if (chat.kind === "practice" || !chat.tree?.nodes.length) return [];
	const nodes = new Map(chat.tree.nodes.map(n => [n.id, n.title])), planned = new Set(nodes.keys());
	// Older ordinary plans could drop a tested node. Recover those answers in
	// reports only. The tutor must never be given a retired ID to practise.
	if (includeHistory) for (const m of chat.messages) {
		if (m.role !== "toolResult" || m.toolName !== "plan_init" || m.isError) continue;
		const prior = (m.details as { tree?: ChatRecord["tree"] } | undefined)?.tree?.nodes;
		if (Array.isArray(prior)) for (const n of prior) {
			if (n?.id && typeof n.title === "string" && !nodes.has(n.id)) nodes.set(n.id, n.title + " (earlier plan)");
		}
	}
	const verdicts = recallVerdicts(chat.messages);
	const checks: Check[] = [];
	const seen = new Set<string>();
	const events = evidence ?? projectSessionEvidence(chat)?.events ?? [];
	const repeats = new Set<string>();
	for (const e of events) {
		if (e.kind === "question" && e.text) {
			const key = normalizedTask(e.text);
			if (seen.has(key)) repeats.add(e.messageIndex + "/" + e.partIndex);
			seen.add(key);
		}
		if (e.kind !== "answer" || !e.pose || !e.atMs || e.setAside) continue;
		const pose = chat.messages[e.pose.messageIndex];
		if (pose?.role !== "assistant") continue;
		const part = pose.content[e.pose.partIndex];
		if (part?.type !== "toolCall" || (part.name !== "quiz" && part.name !== "explain")) continue;
		const { type, nodeId, review, checkpoint, question } = part.arguments;
		if (type !== "check" || typeof nodeId !== "string" || !nodes.has(nodeId)) continue;
		const task = part.name === "explain" && (review === "why" || review === "apply") ? review : undefined;
		const stage = part.name === "explain" && !task && checkpointStages.find(value => value === checkpoint);
		const repeated = !!stage && repeats.has(e.pose.messageIndex + "/" + e.pose.partIndex);
		const helped = !!stage && practiceHelp(chat.messages.slice(e.pose.messageIndex, e.messageIndex),
			chat.sideChats, e.pose.atMs ?? 0, e.atMs);
		const verdict = verdicts.get(e.messageId);
		const grade = e.dontKnow ? "missed" : part.name === "explain" ? verdict?.grade
			: e.correct === undefined ? undefined : e.correct ? "independent" : "missed";
		checks.push({ chatId: chat.id, nodeId, title: nodes.get(nodeId)!, answerId: e.messageId, at: e.atMs, ...(!planned.has(nodeId) && { dropped: true }),
			question: typeof question === "string" ? question : undefined,
			checkpoint: stage || undefined, repeated, helped,
			...(stage === "start" && verdict?.trial && { trial: verdict.trial }),
			scorePercent: e.dontKnow ? 0 : verdict?.scorePercent, ...(verdict?.miss && { miss: verdict.miss }),
			posed: e.pose.atMs ?? e.atMs, task,
			grade: repeated ? "unscorable" : helped && grade === "independent" ? "assisted" : grade, confidence: e.confidence, skipped: e.dismissed,
			needsGrade: !grade && !e.dismissed && part.name === "explain" });
	}
	return checks;
}

type Attempt = { at: number; gap: number; task: Task; grade: Grade; confidence?: number; previous: number };
type Topic = {
	chatId: string; nodeId: string; title: string; last: number; defer: number;
	strength: number; heldGap: number; streak: number; attempts: Attempt[]; next: Task; reason?: Grade;
};

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const setbackFactor = (grade: Grade) => grade === "assisted" || grade === "partial" ? 0.65 : 0.35;
export function recallAt(gap: number, interval: number) {
	return targetRecall ** (Math.max(0, gap) / interval);
}

function observations(attempts: Attempt[]) {
	const groups = new Map<string, { label: string; held: number; total: number }>();
	let rated = 0, confidence = 0, held = 0;
	for (const a of attempts) {
		const label = a.gap < 15 * minute ? "<15 min" : a.gap < 30 * minute ? "15–30 min"
			: a.gap < 60 * minute ? "30–60 min" : a.gap < 3 * 60 * minute ? "1–3 h"
			: a.gap < day ? "3–24 h" : a.gap < 7 * day ? "1–7 days" : "7+ days";
		const group = groups.get(label) ?? { label, held: 0, total: 0 };
		group.total++;
		if (a.grade === "independent") group.held++;
		groups.set(label, group);
		if (a.confidence !== undefined) {
			rated++;
			confidence += a.confidence;
			if (a.grade === "independent") held++;
		}
	}
	return { count: attempts.length, bands: [...groups.values()], rated,
		confidence: rated ? Math.round(confidence / rated) : null, held };
}

// Interval is the estimated time to 80% independent retrieval. Start with a
// 15-minute prior. Only delayed, explicitly scheduled tests train the shared
// estimate. Ordinary checks reset elapsed time without earning spacing credit.
export function retentionReport(checks: Check[]) {
	const topics = new Map<string, Topic>();
	// Reuse the same eligibility and actual gaps as session progress. A topic
	// slug is local to a lesson, even in the library-wide forecast.
	const keyOf = (c: Check) => JSON.stringify([c.chatId, c.nodeId]);
	const gaps = new Map<Check, number>();
	for (const history of byTopic(checks, keyOf).values()) {
		for (const [check, gap] of progression(history).delayed) gaps.set(check, gap);
	}
	let personal = 15 * minute;
	const estimate = (t: Topic) => clamp(Math.max(t.heldGap, personal * t.strength), 2 * minute, 180 * day);
	for (const c of checks.toSorted((a, b) => a.at - b.at)) {
		const key = keyOf(c);
		let t = topics.get(key);
		if (c.skipped) {
			if (t && c.task) t.defer = c.at + 15 * minute;
			continue;
		}
		if (!t) {
			t = { chatId: c.chatId, nodeId: c.nodeId, title: c.title, last: c.at, defer: 0,
				strength: 1, heldGap: 0, streak: 0, attempts: [], next: "why" };
			topics.set(key, t);
		}
		const checkpointGap = gaps.get(c);
		gaps.delete(c);
		const gap = checkpointGap ?? c.posed - t.last;
		t.last = c.at;
		if ((c.task || checkpointGap !== undefined) && c.grade && c.grade !== "unscorable" && gap >= minute) {
			const interval = estimate(t);
			const success = c.grade === "independent";
			const error = Number(success) - recallAt(gap, interval);
			// Pool small prediction corrections across lessons. Keep the much
			// larger effects of repetition, hints and confidence topic-specific.
			personal = clamp(personal * Math.exp(0.18 * error), 5 * minute, 60 * minute);
			t.attempts.push({ at: c.at, gap, task: c.task ?? "apply", grade: c.grade, confidence: c.confidence, previous: t.streak });
			const certainty = (c.confidence ?? 50) / 100;
			const growth = 1 + (0.8 + 1.8 * certainty) * clamp(gap / interval, 0, 1.5);
			// A demonstrated multi-day interval outweighs the short initial
			// prior. A subsequent miss releases that floor immediately.
			t.heldGap = success ? Math.max(t.heldGap, gap >= day ? gap : 0) : 0;
			t.strength = clamp(interval / personal * (success ? growth : setbackFactor(c.grade)), 0.2, 180 * day / personal);
			t.streak = success ? t.streak + 1 : 0;
			t.next = success && c.task === "why" ? "apply" : "why";
			t.reason = c.grade;
		} else if (!c.task && c.grade && c.grade !== "unscorable") {
			if (c.grade !== "independent") {
				// Apply the same penalty to the interval already demonstrated.
				// Ordinary practice must not erase a history of delayed recall.
				t.strength = t.attempts.length
					? clamp(estimate(t) * setbackFactor(c.grade) / personal, 0.2, 180 * day / personal)
					: Math.min(t.strength, 0.5);
				t.heldGap = 0;
				t.streak = 0;
				t.next = "why";
				t.reason = c.grade;
			} else if (!t.attempts.length) {
				t.strength = 0.65 + 0.5 * (c.confidence ?? 50) / 100;
			}
		}
	}
	const rows = [...topics.values()].map(t => {
		const interval = Math.round(estimate(t));
		return { ...t, interval, due: Math.max(t.defer, t.last + interval), stats: observations(t.attempts.toSorted((a,b) => a.gap - b.gap)) };
	}).sort((a,b) => a.due - b.due);
	const attempts = rows.flatMap(t => t.attempts).sort((a,b) => a.gap - b.gap);
	return { target: targetRecall, personal: Math.round(personal), topics: rows, stats: observations(attempts),
		first: observations(attempts.filter(a => !a.previous)), repeated: observations(attempts.filter(a => a.previous)) };
}

export type RetentionReport = ReturnType<typeof retentionReport>;

type ReviewTopic = RetentionReport["topics"][number];
export type DueReview = ReviewTopic & { alternatives?: ReviewTopic[] };

export function nextReview(report: RetentionReport, local: Check[], now: number): DueReview | undefined {
	const latest = local.at(-1);
	if (!latest || latest.skipped || (latest.task && now - latest.at < 15 * minute)) return;
	const current = local.findLast(c => !c.task && !c.checkpoint && !c.skipped);
	// A review is an interlude. Avoid testing the step just taught and
	// leave space for the lesson between reviews, even with a long backlog.
	const lastReview = local.findLast(c => c.task);
	if (lastReview && now - lastReview.at < 5 * minute) return;
	// A recently cued topic can remain first for many turns. Keep later
	// eligible targets available without recording an attempt or a skip.
	const [first, ...alternatives] = report.topics.filter(t => t.chatId === latest.chatId && t.due <= now &&
		(t.nodeId !== current?.nodeId || now - current.at >= 30 * minute));
	return first && alternatives.length ? { ...first, alternatives } : first;
}
