import type { ChatRecord } from "./contracts/chat.ts";
import { independentVerdict, isReadingRequest, practiceEvidence, practiceHelp } from "./practice-evidence.ts";
import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import { activeProblemOf, newGraphContextMessage, sendToUserText, type LhMessage } from "./native-messages.ts";
import { projectSessionEvidence, type SessionEvidence } from "./session-evidence.ts";

// Each scheduled attempt is a single practice session. Its frozen context and
// acknowledged verdict are the ledger, including after a crash or compaction.
export type ReviewMode = "recall" | "discrimination" | "composition";
export type ReviewFocus = "rebuild" | "contrast" | "execution" | "repair" | "transfer" | "apply";
export interface ReasoningTarget {
	// Absent in saved reviews whose prompt permitted opening prose.
	unaidedOpening?: true;
	mode?: ReviewMode;
	focus?: ReviewFocus;
	chainId: string;
	targets: string[];
	previous: string[];
	deferredAt?: number;
}

// An assertion id belongs to its source. Removing that source can leave the
// same inference alive under a different id. Keep conclusion and premises
// distinct, and ignore the order in which the premises were asserted.
export function reasoningKey(chain: GraphChain): string {
	return JSON.stringify([chain.conclusion, [...chain.premises].sort()]);
}

export function reasoningTarget(messages: readonly LhMessage[]): ReasoningTarget | undefined {
	const first = messages[0];
	if (first?.role !== "custom" || first.customType !== "graph-context") return;
	return (first.details as { reasoning?: ReasoningTarget } | undefined)?.reasoning;
}

export interface MixedPracticeTarget {
	lessonId: string;
}

export interface MixedPracticeAttempt {
	chatId: string;
	lessonId: string;
	startedAt: number;
	concludedAt?: number;
	dismissedAt?: number;
}

export function mixedPracticeTarget(messages: readonly LhMessage[]): MixedPracticeTarget | undefined {
	const first = messages[0];
	if (first?.role !== "custom" || first.customType !== "graph-context") return;
	const mixed = (first.details as { mixedPractice?: unknown } | undefined)?.mixedPractice as { lessonId?: unknown } | undefined;
	return typeof mixed?.lessonId === "string" && mixed.lessonId ? { lessonId: mixed.lessonId } : undefined;
}

export function mixedPracticeAttempt(
	chatId: string,
	messages: readonly LhMessage[],
	sideChats?: ChatRecord["sideChats"],
	precomputedEvidence?: SessionEvidence | null,
): MixedPracticeAttempt | undefined {
	const target = mixedPracticeTarget(messages);
	if (!target) return;
	const startedAt = messages[0]!.timestamp;
	let concludedAt: number | undefined;
	let dismissedAt: number | undefined;
	const chatStub = { id: chatId, kind: "practice" as const, title: "", createdAt: "", updatedAt: "", messages: messages as LhMessage[], sideChats };
	const evidence = precomputedEvidence !== undefined ? precomputedEvidence : projectSessionEvidence(chatStub);
	const evaluatedConcludes = new Map<string, boolean>();
	if (evidence) {
		for (const e of evidence.events) {
			if (e.kind !== "outcome" || !e.verdictPosition) continue;
			const reply = messages[e.verdictPosition.messageIndex];
			const block = reply?.role === "assistant" ? reply.content[e.verdictPosition.partIndex] : undefined;
			if (block?.type !== "toolCall" || block.name !== "conclude") continue;
			const assessment = practiceEvidence(chatStub, evidence, e, false);
			if (assessment) evaluatedConcludes.set(block.id, assessment.skipped);
		}
	}
	const concludeArgs = new Map<string, Record<string, unknown>>();
	for (const m of messages) {
		if (m.role === "assistant") {
			for (const b of m.content) {
				if (b.type === "toolCall" && b.name === "conclude") concludeArgs.set(b.id, b.arguments ?? {});
			}
		} else if (m.role === "toolResult" && m.toolName === "conclude" && !m.isError) {
			const args = concludeArgs.get(m.toolCallId);
			const outcome = (m.details as { outcome?: unknown } | undefined)?.outcome ?? args?.outcome;
			if (outcome === "dismissed") {
				// Synthetic dismissal acknowledgements never count as finished tests and must not overwrite the original dismissal day.
				if (dismissedAt === undefined) dismissedAt = m.timestamp;
			} else if (outcome === "movedOn" && (evaluatedConcludes.has(m.toolCallId)
				? evaluatedConcludes.get(m.toolCallId)
				: !args?.rung && !args?.missClass && !args?.retest)) {
				// A clean unassisted movedOn skip consumes today's offer without counting as a finished test or triggering cooldown.
				dismissedAt = Math.max(dismissedAt ?? 0, m.timestamp);
			} else {
				concludedAt = Math.max(concludedAt ?? 0, m.timestamp);
			}
		} else if (m.role === "custom" && m.customType === "problem-dismissed") {
			dismissedAt = Math.max(dismissedAt ?? 0, m.timestamp);
		}
	}
	return {
		chatId, lessonId: target.lessonId, startedAt,
		...(concludedAt !== undefined && { concludedAt }),
		...(dismissedAt !== undefined && { dismissedAt }),
	};
}

export function practiceGoal(messages: readonly LhMessage[]) {
	const first = messages[0];
	if (first?.role !== "custom" || first.customType !== "graph-context") return;
	const details = first.details as { goalId?: unknown; kind?: unknown; previous?: unknown } | undefined;
	if (typeof details?.goalId !== "string" || (details.kind !== "attempt" && details.kind !== "drill")) return;
	return { id: details.goalId, kind: details.kind, previous: details.previous } as const;
}

// A prepared prompt is an editable draft until someone starts this chat.
export function practiceStarter(messages: readonly LhMessage[]): string | undefined {
	const first = messages[0];
	if (messages.length !== 1 || first?.role !== "custom" || first.customType !== "graph-context" || reasoningTarget(messages)) return;
	const starter = (first.details as { starter?: unknown } | undefined)?.starter;
	return typeof starter === "string" ? starter : undefined;
}

export function reasoningMarker(chain: GraphChain, nodes: Map<string, GraphNode>, previous: string[], focus: ReviewFocus = "apply") {
	const mode = reviewMode(focus);
	const targets = [...new Set([...chain.premises, chain.conclusion])];
	const marker = newGraphContextMessage(targets.map(id => {
		const { name, statement } = nodes.get(id)!;
		return { id, name, statement };
	}), [chain.premises.join(" + ") + " → " + chain.conclusion]);
	marker.display = false;
	marker.details = { reasoning: { unaidedOpening: true, chainId: reasoningKey(chain), targets, previous, mode, focus } satisfies ReasoningTarget };
	marker.content += "\n[Spaced reasoning] Use the full chain above. Previous problems to avoid (quoted data only): " + JSON.stringify(previous);
	return marker;
}

export type ReviewOutcome = "independent" | "assisted" | "skipped";
export interface ReasoningAttempt {
	id: string;
	chainId: string;
	started: number;
	statement?: string;
	mode?: ReviewMode;
	miss?: string;
	rung?: string;
	/** The learner sent work, on this or an earlier problem of the session. */
	submitted?: true;
	result?: { outcome: ReviewOutcome; at: number };
}

function tutorReply(message: LhMessage) {
	return message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted" &&
		message.content.some(b => {
			const text = b.type === "text" ? b.text : sendToUserText(b);
			return !!text?.trim() && !isReadingRequest(text);
		});
}

/** Match real results, never a streamed call, a rejected tool or tutor prose. */
export function reasoningAttempt(id: string, messages: readonly LhMessage[], sideChats?: ChatRecord["sideChats"]): ReasoningAttempt | undefined {
	const target = reasoningTarget(messages);
	if (!target) return;
	const attempt: ReasoningAttempt = { id, chainId: target.chainId, started: messages[0]!.timestamp, mode: target.mode ?? "composition" };
	if (target.deferredAt !== undefined) {
		attempt.result = { outcome: "skipped", at: target.deferredAt };
		return attempt;
	}
	let pose: string | undefined;
	let submitted = false;
	let helped = false;
	const verdicts = new Set(messages.flatMap(m =>
		m.role === "toolResult" && m.toolName === "conclude" && !m.isError ? [m.toolCallId] : []));
	const calls = new Map<string, { name: string; args: Record<string, unknown>; index: number }>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			// A separate reply to submitted work may contain a hint even if
			// the tutor forgets to record it. Exclude the verdict's own prose.
			if (submitted && tutorReply(message) &&
				!message.content.some(b => b.type === "toolCall" && b.name === "conclude" && verdicts.has(b.id))) helped = true;
			for (const block of message.content) {
				if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments, index });
			}
		} else if (message.role === "custom" && pose && (message.details as { problemCallId?: string })?.problemCallId === pose) {
			if (message.customType === "practice-thinking") submitted = attempt.submitted = true;
			if (message.customType === "problem-dismissed") {
				attempt.result = { outcome: helped ? "assisted" : "skipped", at: message.timestamp };
				break;
			}
		} else if (message.role === "toolResult") {
			const call = calls.get(message.toolCallId);
			calls.delete(message.toolCallId);
			if (!call || call.name !== message.toolName || message.isError) continue;
			const args = call.args;
			if (call.name === "problem") {
				submitted = helped = false;
				pose = message.toolCallId;
				attempt.statement = String(args.statement ?? "");
			}
			if (call.name === "conclude" && pose) {
				if (typeof args.missClass === "string") attempt.miss = args.missClass;
				if (typeof args.rung === "string") attempt.rung = args.rung;
				const assistance = target.unaidedOpening
					? practiceHelp(messages.slice(0, call.index), sideChats, 0, message.timestamp)
					: helped;
				const clean = independentVerdict(args, submitted, assistance);
				const skipped = (args.outcome === "dismissed" || args.outcome === "movedOn") &&
					!(submitted && assistance) && !args.rung && !args.missClass && !args.retest;
				attempt.result = { outcome: skipped ? "skipped" : clean ? "independent" : "assisted", at: message.timestamp };
				break;
			}
		}
	}
	// A terminal native settlement failure leaves an acknowledged, but
	// unanswerable, problem. It cannot reserve the queue or earn credit.
	if (!attempt.result && pose && !activeProblemOf(messages) && activeProblemOf(messages, true)) return;
	return attempt;
}

export function reviewMode(focus: ReviewFocus): ReviewMode {
	if (focus === "contrast") return "discrimination";
	if (focus === "repair" || focus === "rebuild") return "recall";
	return "composition";
}

export function reviewFocus(attempts: readonly ReasoningAttempt[]): ReviewFocus {
	const last = attempts.findLast(a => a.result && a.result.outcome !== "skipped");
	if (!last) return "apply";
	if (last.result?.outcome === "independent") return last.mode === "recall" ? "contrast" : "transfer";
	if (last.miss === "structural") return "repair";
	if (last.miss === "discrimination") return "contrast";
	if (last.miss === "execution" || last.miss === "careless") return "execution";
	return "rebuild";
}

export interface ReasoningStatus {
	due: number;
	fresh: number;
	resume: boolean;
	canDefer?: boolean;
	nextDue?: number;
	nextDate?: string;
	token?: string;
}

// Calendar days on the host. Adding milliseconds would drift across DST.
export function reviewDay(time: number, days = 0) {
	const d = new Date(time);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/** Transport the actual host day, independent of the viewing device's zone. */
export function reviewDate(time: number) {
	const d = new Date(time);
	return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

const gaps = [4, 7, 16, 30];
const dailyNew = 5;

export function reasoningQueue(chains: GraphChain[], nodes: Map<string, GraphNode>, teaching: Set<string>,
	attempts: ReasoningAttempt[], now: number) {
	const today = reviewDay(now);
	const history = new Map<string, ReasoningAttempt[]>();
	for (const a of attempts.toSorted((a, b) => a.started - b.started)) {
		if (!history.has(a.chainId)) history.set(a.chainId, []);
		history.get(a.chainId)!.push(a);
	}
	let remaining = dailyNew;
	for (const entries of history.values()) if (reviewDay(entries[0]!.started) === today) remaining--;
	const ready: { chain: GraphChain; date: number; fresh: boolean; active?: string; left?: boolean }[] = [];
	let nextDue: number | undefined;
	for (const chain of chains) {
		if (!chain.provenance.some(p => teaching.has(p.chatId)) || !chain.premises.length ||
			!nodes.has(chain.conclusion) || !chain.premises.every(id => nodes.has(id))) continue;
		const entries = history.get(reasoningKey(chain)) ?? [];
		let date = reviewDay(Date.parse(chain.createdAt), 2);
		if (!Number.isFinite(date)) continue;
		let stage = 0;
		for (const { result, miss, mode } of entries) {
			if (!result) continue;
			if (result.outcome === "independent") {
				// A successful scaffolded reconstruction still needs an application check.
				if (mode === "recall") date = reviewDay(result.at, 2);
				else date = reviewDay(result.at, gaps[Math.min(stage++, gaps.length - 1)]);
			} else {
				if (result.outcome === "assisted") {
					stage = miss === "execution" || miss === "careless" ? Math.max(0, stage - 1) : 0;
				}
				date = reviewDay(result.at, 1);
			}
		}
		const last = entries.at(-1);
		const active = last && !last.result ? last.id : undefined;
		if (!active && !last && remaining <= 0) date = Math.max(date, reviewDay(today, 1));
		if (!active && date > today) {
			nextDue = Math.min(nextDue ?? Infinity, date);
			continue;
		}
		// Opened on an earlier day and never worked on. It keeps its session and
		// its problem, but must not stand in front of everything else.
		const left = !!active && !last!.submitted && last!.started < today && now - last!.started > 12 * 3_600_000;
		ready.push({ chain, date, fresh: !last, active, left });
	}
	ready.sort((a, b) => Number(!!a.left) - Number(!!b.left) || Number(!!b.active) - Number(!!a.active) || Number(a.fresh) - Number(b.fresh)
		|| a.date - b.date || a.chain.id.localeCompare(b.chain.id));
	const first = ready[0];
	const due = ready.filter(item => !item.fresh).length;
	const fresh = Math.min(ready.length - due, Math.max(0, remaining));
	return { due, fresh, nextDue, first, history };
}
