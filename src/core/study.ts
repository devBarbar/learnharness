import type { ChatRecord } from "./contracts/chat.ts";
import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import { lessonChecks, type Check } from "./retention.ts";
import { projectSessionEvidence, type SessionEvidence } from "./session-evidence.ts";
import type { Attempt } from "./performance.ts";
import { practiceEvidence } from "./practice-evidence.ts";
import { practiceGoal, reasoningTarget, reasoningAttempt, reviewDay, reviewFocus, type ReviewFocus } from "./spaced-reasoning.ts";

export interface Observation {
	chatId: string;
	at: number;
	label: string;
	detail: string;
	concepts: string[];
	confidence?: number;
	correct?: boolean;
	focus?: ReviewFocus;
	independent?: boolean;
	mode?: string;
	chainId?: string;
	task?: ReviewFocus;
}

export const recommendations = {
	rebuild: "Reconstruct the steps without a hint.",
	contrast: "Choose between two similar approaches and explain the deciding feature.",
	execution: "Repeat the tricky step in a new example and check the result.",
	repair: "Test the earlier assumption against a counterexample.",
	transfer: "Try a different setting without being told which method fits.",
	apply: "Explain why it works in a fresh example.",
} satisfies Record<ReviewFocus, string>;

// Match only an explicitly declared claim, scoped to this lesson's graph
// provenance. Standalone questions need not share a message with the prose.
export function claimKey(value: string) { return value.trim().replace(/\s+/g, " "); }

export function studyObservations(
	chat: ChatRecord,
	anchors: Map<string, string[]>,
	goalAttempt?: Attempt | null,
	precomputed?: { evidence?: SessionEvidence | null; checks?: readonly Check[] },
): Observation[] {
	const target = reasoningTarget(chat.messages);
	const wholeTask = practiceGoal(chat.messages)?.kind === "attempt";
	const review = reasoningAttempt(chat.id, chat.messages, chat.sideChats);
	const results: Observation[] = [];
	const evidence = precomputed?.evidence !== undefined ? precomputed.evidence : projectSessionEvidence(chat);
	if (!evidence) return [];
	const { events } = evidence;
	const checks = new Map((precomputed?.checks ?? lessonChecks(chat, events)).map(c => [c.answerId, c]));
	for (const e of events) {
		if (!e.pose || !e.atMs || e.dismissed || e.dontKnow) continue;
		const pose = chat.messages[e.pose.messageIndex];
		if (pose?.role !== "assistant") continue;
		const block = pose.content[e.pose.partIndex];
		if (block?.type !== "toolCall") continue;
		const args = block.arguments;
		const mode = typeof args.mode === "string" ? args.mode : undefined;
		const base = { at: e.atMs, chatId: chat.id };
		if (e.kind === "answer" && block.name === "ask_user_question" && args.reconstruction === true && e.text) {
			results.push({ ...base, concepts: [], mode: "reconstruction", label: "Lesson reconstruction", detail: e.text.slice(0, 360) });
		}
		if (e.kind === "answer" && block.name === "explain" && args.type === "check" && (e.text || checks.has(e.messageId))) {
			const ids = typeof args.testedStatement === "string" ? anchors.get(claimKey(args.testedStatement)) ?? [] : [];
			const check = checks.get(e.messageId);
			const grade = check?.grade;
			const correct = grade === "independent" ? true : grade === "misconception" || grade === "missed" ? false : undefined;
			const label = check?.checkpoint ? "Session check" : check?.task === "apply" ? "New problem" : "Explanation";
			results.push({ ...base, concepts: ids.length === 1 ? ids : [], confidence: e.confidence, correct,
				focus: grade === "misconception" ? "repair" : grade === "missed" ? "rebuild" : grade === "independent" ? "apply" : undefined,
				label: grade ? label + " · " + grade : "Explanation attempted",
				detail: (e.text || check?.title || chat.title).slice(0, 360) });
		}
		if (e.kind === "answer" && typeof e.correct === "boolean" && args.type === "check") {
			const ids = typeof args.testedStatement === "string" ? anchors.get(claimKey(args.testedStatement)) ?? [] : [];
			const high = !e.correct && (e.confidence ?? 0) >= 90;
			results.push({ ...base, concepts: ids.length === 1 ? ids : [], confidence: e.confidence, correct: e.correct,
				label: high ? "Confident miss" : e.correct ? "Correct check" : "Missed check",
				detail: [args.question ?? chat.title, e.choices?.map(c => c.label).join(", "), e.thinking].filter(Boolean).join(" · ").slice(0, 360),
				focus: high ? "repair" : e.correct ? "apply" : "rebuild" });
		}
		if (e.kind !== "outcome" || !e.outcome || !["solved", "solvedWithHints", "movedOn", "surrendered"].includes(e.outcome)) continue;
		if (review && (!review.result || review.result.outcome === "skipped")) continue;
		// A chain verdict concerns the inference. Do not mark each premise as
		// independently failed or mastered. Untagged combinations remain session evidence.
		const ids = Array.isArray(args.target) ? args.target.filter((id): id is string => typeof id === "string") : [];
		const concepts = target ? target.targets.slice(-1) : ids.length === 1 ? ids : [];
		const assessment = practiceEvidence(chat, evidence, e, !!target?.unaidedOpening || wholeTask);
		if (!assessment || (!review && assessment.skipped) || (!assessment.submitted && !review && (e.outcome === "solved" || e.outcome === "solvedWithHints"))) continue;
		// A skipped or deleted goal no longer supplies the cross-session
		// evidence needed to score its first task. Later practice is ordinary.
		if (goalAttempt === null && wholeTask) {
			const first = evidence.events.find(event => event.kind === "problem");
			if (first?.messageIndex === e.pose.messageIndex && first.partIndex === e.pose.partIndex) continue;
		}
		const goalResult = goalAttempt?.at === e.atMs && goalAttempt.posed === e.pose.atMs ? goalAttempt.result : undefined;
		if (goalResult === "skipped") continue;
		const independent = review ? review.result?.outcome === "independent"
			: assessment.independent && (!goalResult || goalResult === "independent");
		const focus = reviewFocus([review ?? { id: chat.id, started: e.atMs, chainId: "", miss: e.missClass,
			mode: mode === "recall" || mode === "discrimination" ? mode : "composition",
			result: { at: e.atMs, outcome: independent ? "independent" : "assisted" } }]);
		results.push({ ...base, concepts, focus, independent, mode, chainId: review?.chainId, task: target?.focus,
			label: independent ? "Solved independently" : e.missClass ? "Miss · " + e.missClass : "Needed support",
			detail: [args.mode, e.rung, e.text || args.statement].filter(Boolean).join(" · ").slice(0, 360) });
	}
	return results;
}

export function studyReport(nodes: GraphNode[], chains: GraphChain[], observations: Observation[], lessons: Set<string>, recentCards: Set<string> = new Set()) {
	const timeline = observations.toSorted((a, b) => b.at - a.at);
	const byConcept = new Map<string, Observation[]>();
	for (const item of timeline) for (const id of new Set(item.concepts)) {
		if (!byConcept.has(id)) byConcept.set(id, []);
		byConcept.get(id)!.push(item);
	}
	const neighbors = new Map<string, Set<string>>();
	for (const c of chains) for (const id of c.premises) {
		for (const [from, to] of [[id, c.conclusion], [c.conclusion, id]]) {
			if (!neighbors.has(from!)) neighbors.set(from!, new Set());
			neighbors.get(from!)!.add(to!);
		}
	}
	const concepts = nodes.map(({ id, name, statement, provenance }) => {
		const history = byConcept.get(id) ?? [];
		const latest = history.find(h => h.focus);
		const sources = [...new Set(provenance.map(p => p.chatId).filter(chat => lessons.has(chat)))];
		const lastPractice = history.find(h => h.independent !== undefined);
		const older = lastPractice?.chainId && history.find(h => h.at < lastPractice.at && h.chatId !== lastPractice.chatId && h.chainId === lastPractice.chainId);
		const days = lastPractice && older ? Math.floor((lastPractice.at - older.at) / 86400000) : 0;
		const dimensions = [
			"Understanding · " + (history.find(h => h.correct !== undefined)?.label ?? "Explanation unverified"),
			"Retention · " + (days > 0 && lastPractice?.independent ? "Independent work " + days + "d after a recorded attempt" : "Delayed recall unverified"),
			"Independence · " + (lastPractice?.label ?? "Untested"),
			"Transfer · " + (history.some(h => h.independent && h.task === "transfer") ? "Solved a transfer task independently. Verify the setting." :
				history.some(h => h.independent && h.mode === "discrimination") ? "Chose between methods. Check a new setting." : "New setting unverified"),
		];
		return { id, name, statement, sources, related: [...(neighbors.get(id) ?? [])], dimensions,
			next: recommendations[latest?.focus ?? "apply"], last: latest?.at ?? 0,
			priority: latest?.focus === "repair" ? 3 : latest?.independent === false || latest?.correct === false ? 2 : latest ? 1 : 0 };
	}).sort((a, b) => b.priority - a.priority || b.last - a.last || a.name.localeCompare(b.name));
	const today = reviewDay(Date.now());
	const seen = new Set([...recentCards, ...timeline.filter(h => h.at >= today && h.mode === "reentry").flatMap(h => h.concepts)]);
	const eligible = concepts.filter(c => c.sources.length && !seen.has(c.id));
	const seed = eligible[0];
	const mix = new Set<string>();
	if (seed) {
		mix.add(seed.id);
		const related = new Set(seed.related);
		const other = eligible.find(c => c.sources.some(id => !seed.sources.includes(id)));
		if (other) mix.add(other.id);
		for (const c of [...eligible.filter(c => related.has(c.id)), ...eligible]) {
			if (mix.size >= 6) break;
			mix.add(c.id);
		}
	}
	const confident = timeline.filter(h => h.correct !== undefined && (h.confidence ?? 0) >= 90);
	return { concepts, timeline: timeline.slice(0, 1000).map(h => {
		const safe = { ...h };
		delete safe.chainId;
		return safe;
	}), mix: [...mix], confident: confident.length, misses: confident.filter(h => !h.correct).length };
}

export type StudyReport = ReturnType<typeof studyReport> & { titles: Record<string, string> };

export const MIXED_PRACTICE_PROMPT = "Give me cumulative practice across these ideas. Mix methods without naming them and start with a gap in my previous work.";

export interface PracticeConceptTouch {
	at: number;
	targets: string[];
}

/** Collects all targeted concept IDs for each non-skipped concluded practice
 * problem, including multi-target problems whose mastery attribution stays
 * empty in `Observation.concepts`. Used for Mixed Practice cooldowns only. */
export function practiceConceptTouches(chat: ChatRecord, precomputedEvidence?: SessionEvidence | null): PracticeConceptTouch[] {
	if (chat.kind !== "practice") return [];
	const evidence = precomputedEvidence !== undefined ? precomputedEvidence : projectSessionEvidence(chat);
	if (!evidence) return [];
	const target = reasoningTarget(chat.messages);
	const wholeTask = practiceGoal(chat.messages)?.kind === "attempt";
	const review = reasoningAttempt(chat.id, chat.messages, chat.sideChats);
	const touches: PracticeConceptTouch[] = [];
	for (const e of evidence.events) {
		if (!e.pose || !e.atMs || e.dismissed || e.dontKnow) continue;
		if (e.kind !== "outcome" || !e.outcome || !["solved", "solvedWithHints", "movedOn", "surrendered"].includes(e.outcome)) continue;
		if (review && (!review.result || review.result.outcome === "skipped")) continue;
		const pose = chat.messages[e.pose.messageIndex];
		if (pose?.role !== "assistant") continue;
		const block = pose.content[e.pose.partIndex];
		if (block?.type !== "toolCall") continue;
		const assessment = practiceEvidence(chat, evidence, e, !!target?.unaidedOpening || wholeTask);
		if (!assessment || (!review && assessment.skipped) || (!assessment.submitted && !review && (e.outcome === "solved" || e.outcome === "solvedWithHints"))) continue;
		const args = block.arguments;
		const ids = Array.isArray(args.target) ? args.target.filter((id): id is string => typeof id === "string") : [];
		const targets = target ? [...new Set([...target.targets, ...ids])] : ids;
		if (targets.length) touches.push({ at: e.atMs, targets });
	}
	return touches;
}

/** Selects up to 6 interleaved concepts from a single teaching lesson,
 * preferring higher-priority gaps and related ideas. Falls back to all
 * lesson concepts if excluding today's seen items leaves fewer than two. */
export function pickLessonMix(
	concepts: readonly StudyReport["concepts"][number][],
	lessonId: string,
	seen: ReadonlySet<string> = new Set(),
	limit = 6,
): string[] {
	const all = concepts.filter(c => c.sources.includes(lessonId));
	if (all.length < 2) return [];
	const fresh = all.filter(c => !seen.has(c.id));
	const pool = fresh.length >= 2 ? fresh : all;
	const seed = pool[0]!;
	const related = new Set(seed.related);
	const mix = new Set<string>([seed.id]);
	for (const c of [...pool.filter(c => related.has(c.id)), ...pool]) {
		if (mix.size >= limit) break;
		mix.add(c.id);
	}
	return [...mix];
}
