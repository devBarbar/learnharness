import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { lessonChecks, retentionReport, type Check } from "../core/retention.ts";
import { projectSessionEvidence } from "../core/session-evidence.ts";
import { efficiency } from "../core/learning-efficiency.ts";
import { cardRecall, learningProof, type CardRecall, type LearningProof } from "../core/learning-proof.ts";
import { cardProgress, sessionProgress, type CardProgress, type SessionProgress } from "../core/session-progress.ts";
import { getGraph } from "../core/graph.ts";
import { chainsForSelection, formatChainLine, resolveTargetId } from "../core/chains.ts";
import { newGraphContextMessage } from "../core/native-messages.ts";
import { claimKey, MIXED_PRACTICE_PROMPT, practiceConceptTouches, studyObservations, studyReport, type Observation, type PracticeConceptTouch } from "../core/study.ts";
import { goalAssessments } from "./performance.ts";
import { stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { birthSessionPartition } from "../core/session-clusters.ts";
import { buildSky, skySource, type SkySource } from "../core/sky.ts";
import { filedSources } from "../core/session-folders.ts";
import { placementOf } from "../core/source-organization.ts";
import { sourceFileLabel } from "../core/source-label.ts";
import { libraryFolders } from "./source-organization.ts";
import { chatsSignature, getChatFileKey } from "../store/chats.ts";
import { graphFilesSignature } from "../store/graph.ts";
import { sourceOrganizationStatKey } from "../store/source-organization.ts";
import { performanceStoreStatKey } from "../store/performance.ts";
import { fileStatKey, globalCache } from "../store/fs-cache.ts";

import { getPluginHost } from "./plugins.ts";
import { reviewDay, mixedPracticeAttempt, type MixedPracticeAttempt, type ReviewFocus } from "../core/spaced-reasoning.ts";
import { nextReport } from "./next-step.ts";

interface CardWorkResult {
	recent: Set<string>;
	cards: CardProgress | undefined;
	dueCards: number;
	recall?: CardRecall;
}

interface CachedCardWork {
	sig: string;
	expiresAt: number;
	value: CardWorkResult;
}

const FLASHCARDS_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data", "flashcards", "flashcards.json");
const PLUGINS_STATE_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "plugins-state.json");
const CARD_WORK_TTL_MS = 15_000;

function flashcardsStatKey(now: number): string {
	return `${reviewDay(now)}|${fileStatKey(FLASHCARDS_FILE) ?? "-"}|${fileStatKey(PLUGINS_STATE_FILE) ?? "-"}`;
}

/** Cards due now, and which ideas were already reviewed today. */
async function cardWork(): Promise<CardWorkResult> {
	const now = Date.now();
	const fcStat = fileStatKey(FLASHCARDS_FILE);
	const canCache = process.env.NODE_ENV !== "test" && fcStat !== null;
	const sig = canCache ? flashcardsStatKey(now) : "";
	const cache = globalCache<{ entry?: CachedCardWork }>("study-card-work", () => ({}));
	if (canCache && cache.entry && cache.entry.sig === sig && now < cache.entry.expiresAt) {
		return cache.entry.value;
	}
	const recent = new Set<string>();
	let cards: CardProgress | undefined, dueCards = 0, recall: CardRecall | undefined;
	try {
		const host = await getPluginHost();
		const data = await host.call("flashcards", "get-state", {}) as Parameters<typeof cardProgress>[0];
		cards = cardProgress(data);
		// Decks share cards, so their sum can be too high. The overview counts
		// each once, but includes the rest of today.
		const sum = (rows: { due?: number; count?: number }[] = []) => rows.reduce((n, r) => n + (r.due ?? r.count ?? 0), 0);
		dueCards = Math.min(sum(data.decks), sum(data.statistics?.due?.slice(0, 2)));
		const today = reviewDay(now);
		for (const p of data.propositions) if (p.cues.some(c => !c.deleted && (c.lastReviewedAt ?? 0) >= today)) recent.add(p.id);
		// The plugin's view leaves its review log out.
		recall = cardRecall((JSON.parse(fs.readFileSync(FLASHCARDS_FILE, "utf8")) as { reviews: Parameters<typeof cardRecall>[0] }).reviews);
	} catch { /* Optional, disabled or unavailable. Study history is independent of cards. */ }
	const value: CardWorkResult = { recent, cards, dueCards, recall };
	if (canCache) {
		cache.entry = { sig: flashcardsStatKey(now), expiresAt: now + CARD_WORK_TTL_MS, value };
	}
	return value;
}

function studySnapshotKey(now: number): string {
	return [
		reviewDay(now),
		chatsSignature(),
		graphFilesSignature(),
		sourceOrganizationStatKey(),
		performanceStoreStatKey(),
		flashcardsStatKey(now),
		stores.learningStore.statKey(),
	].join("##");
}

function earliestFutureDue(sessions: readonly SessionProgress[], now: number): number {
	let earliest = now + CARD_WORK_TTL_MS;
	for (const s of sessions) {
		if (s.next && !s.next.ready && s.next.due > now && s.next.due < earliest) {
			earliest = s.next.due;
		}
	}
	return earliest;
}

/** Only the next steps, for a page that shows nothing else of Progress. */
export async function nextUp() {
	const now = Date.now();
	const canCache = process.env.NODE_ENV !== "test" && fileStatKey(FLASHCARDS_FILE) !== null;
	const key = canCache ? studySnapshotKey(now) : "";
	const cache = globalCache<{ key?: string; expiresAt?: number; value?: { next: ReturnType<typeof nextReport> }; json?: string }>("study-next-up", () => ({}));
	if (canCache && cache.key === key && cache.value && cache.expiresAt && now < cache.expiresAt) {
		return cache.value;
	}
	const { recent, dueCards } = await cardWork();
	const { report, checks, mixed, practiceTouches } = studyWork(recent);
	const value = { next: nextReport(report.sessions, checks, report.titles, dueCards, recent.size > 0, { concepts: report.concepts, timeline: report.timeline, mixed, practiceTouches }) };
	if (canCache) {
		cache.key = key;
		cache.expiresAt = earliestFutureDue(report.sessions, now);
		cache.value = value;
		cache.json = undefined;
	}
	return value;
}

export async function nextUpJson(): Promise<string> {
	const value = await nextUp();
	const canCache = process.env.NODE_ENV !== "test" && fileStatKey(FLASHCARDS_FILE) !== null;
	if (!canCache) return JSON.stringify(value);
	const cache = globalCache<{ json?: string }>("study-next-up", () => ({}));
	if (!cache.json) cache.json = JSON.stringify(value);
	return cache.json;
}

export async function todayHistory() {
	const now = Date.now();
	const canCache = process.env.NODE_ENV !== "test" && fileStatKey(FLASHCARDS_FILE) !== null;
	const key = canCache ? studySnapshotKey(now) : "";
	const cache = globalCache<{ key?: string; expiresAt?: number; value?: Record<string, unknown>; json?: string }>("study-today-history", () => ({}));
	if (canCache && cache.key === key && cache.value && cache.expiresAt && now < cache.expiresAt) {
		return cache.value as Awaited<ReturnType<typeof computeTodayHistory>>;
	}
	const value = await computeTodayHistory();
	if (canCache) {
		cache.key = key;
		cache.expiresAt = earliestFutureDue(value.sessions, now);
		cache.value = value;
		cache.json = undefined;
	}
	return value;
}

export async function todayHistoryJson(): Promise<string> {
	const value = await todayHistory();
	const canCache = process.env.NODE_ENV !== "test" && fileStatKey(FLASHCARDS_FILE) !== null;
	if (!canCache) return JSON.stringify(value);
	const cache = globalCache<{ json?: string }>("study-today-history", () => ({}));
	if (!cache.json) cache.json = JSON.stringify(value);
	return cache.json;
}

/** Never blocks the rest of Progress, which needs none of these files. */
function proofOf(checks: Check[], sessions: SessionProgress[], cards: CardRecall | undefined): LearningProof | undefined {
	const now = Date.now(), { learningStore } = stores;
	try {
		return learningProof({ checks, sessions, cards, now, second: learningStore.readSecond(),
			study: learningStore.readStudy(now - 7 * 86_400_000), results: learningStore.readResults() });
	} catch (error) { console.error("[learning] Could not read the saved data:", error); }
}

async function computeTodayHistory() {
	const { recent, cards, dueCards, recall } = await cardWork();
	const sources: SkySource[] = [];
	const { report, graph, events, checks, mixed, practiceTouches } = studyWork(recent, sources);
	const organization = libraryFolders(), filed = filedSources(organization);
	// Imported notes have no session.
	for (const s of stores.graphStore.readSources()) sources.push({ id: s.id, kind: "notes", created: Date.parse(s.importedAt),
		title: placementOf(organization, s.id)?.name ?? sourceFileLabel(s.filePath), topics: [], edges: [], about: new Map() });
	for (const source of sources) {
		const { subject, path } = filed.get(source.id) ?? {};
		if (subject && path) source.subject = { id: subject, name: path[0]! };
	}
	return { ...report, cards, proof: proofOf(checks, report.sessions, recall), next: nextReport(report.sessions, checks, report.titles, dueCards, recent.size > 0, { concepts: report.concepts, timeline: report.timeline, mixed, practiceTouches }), sky: buildSky(graph, sources, events, Date.now()),
		folders: Object.fromEntries(sources.flatMap(s => filed.has(s.id) ? [[s.id, filed.get(s.id)!]] : [])) };
}

export function studyHistory(recent = new Set<string>()) {
	if (recent.size === 0 && process.env.NODE_ENV !== "test") {
		const now = Date.now();
		const key = `${reviewDay(now)}##${chatsSignature()}##${graphFilesSignature()}##${performanceStoreStatKey()}`;
		const cache = globalCache<{ key?: string; expiresAt?: number; value?: ReturnType<typeof studyWork>["report"] }>("study-history", () => ({}));
		if (cache.key === key && cache.value && cache.expiresAt && now < cache.expiresAt) return cache.value;
		const { report } = studyWork(recent);
		cache.key = key;
		cache.expiresAt = earliestFutureDue(report.sessions, now);
		cache.value = report;
		return report;
	}
	return studyWork(recent).report;
}

export function studyMixedContext() {
	const { report, mixed, practiceTouches } = studyWork(new Set());
	return { sessions: report.sessions, titles: report.titles, concepts: report.concepts, timeline: report.timeline, mixed, practiceTouches };
}

function studyWork(recent: Set<string>, sources?: SkySource[]) {
	const checks: Check[] = [];
	const sessions: SessionProgress[] = [];
	const mixed: MixedPracticeAttempt[] = [];
	const practiceTouches = new Map<string, number>();
	const { graph, events, lessons, titles } = studyEvidence(checks, sessions, sources, mixed, practiceTouches);
	// An old lesson awaiting its first sample must not bury an overdue follow-up.
	const due = (session: SessionProgress) => session.next?.ready && session.next.followUp ? session.next.due : Infinity;
	sessions.sort((a,b) => due(a) - due(b) || b.updatedAt.localeCompare(a.updatedAt));
	return { graph, events, checks, mixed, practiceTouches, report: { ...studyReport(graph.nodes, graph.chains, events, lessons, recent),
		retention: retentionReport(checks), efficiency: efficiency(sessions.map(s => s.efficiency)), titles, sessions } };
}

// Spaced reviews already have their own per-chain ledger. Only a later
// unambiguous wrong lesson check can redirect one, never an overlapping
// practice task or a same-day re-entry reminder.
export function checkFocus(events: Observation[], conclusion: string, since: number, fallback: ReviewFocus) {
	const check = events.filter(e => !e.chainId && !e.mode && e.at > since && e.correct !== undefined &&
		e.concepts.length === 1 && e.concepts[0] === conclusion).sort((a,b) => b.at - a.at)[0];
	return check?.correct === false && check.focus ? check.focus : fallback;
}

export function studyEvidence(checks?: Check[], sessions?: SessionProgress[], sources?: SkySource[], mixedAttempts?: MixedPracticeAttempt[], practiceTouches?: Map<string, number>) {
	const now = Date.now();
	const graph = getGraph(stores.graphStore);
	const nodes = new Map(graph.nodes.map(n => [n.id, n]));
	const born = new Map(birthSessionPartition(graph.nodes).map(c => [c.id, c.members.map(id => nodes.get(id)!)]));
	const assessments = goalAssessments();
	const anchors = new Map<string, Map<string, string[]>>();
	for (const node of graph.nodes) for (const { chatId } of node.provenance) {
		if (!anchors.has(chatId)) anchors.set(chatId, new Map());
		const claims = anchors.get(chatId)!;
		for (const text of [node.statement, ...node.aliases]) {
			const key = claimKey(text);
			if (!key) continue;
			if (!claims.has(key)) claims.set(key, []);
			const ids = claims.get(key)!;
			if (!ids.includes(node.id)) ids.push(node.id);
		}
	}
	const conclusions = new Map(graph.chains.map(c => [c.id, c.conclusion]));
	const events: Observation[] = [];
	const lessons = new Set<string>();
	const titles: Record<string, string> = Object.create(null);
	const perChatCache = globalCache<Map<string, { fileKey: string; evidence: ReturnType<typeof projectSessionEvidence>; checks: Check[]; mixed?: MixedPracticeAttempt; touches: PracticeConceptTouch[] }>>("study-chat-evidence", () => new Map());
	stores.chatStore.listChats(record => {
		const messages = projectNativePoseMessages(record);
		const chat = { ...record, messages };
		const fileKey = messages === record.messages ? getChatFileKey(record.id) : null;
		let evidence: ReturnType<typeof projectSessionEvidence>;
		let history: Check[];
		let mixed: MixedPracticeAttempt | undefined;
		let touches: PracticeConceptTouch[];
		const cached = fileKey !== null ? perChatCache.get(record.id) : undefined;
		if (cached && cached.fileKey === fileKey) {
			evidence = cached.evidence;
			history = checks && record.kind !== "practice" ? cached.checks : [];
			mixed = cached.mixed;
			touches = cached.touches;
		} else {
			evidence = projectSessionEvidence(chat);
			const computedChecks = record.kind !== "practice" ? lessonChecks(chat, evidence?.events ?? [], true) : [];
			mixed = record.kind === "practice" ? mixedPracticeAttempt(record.id, messages, record.sideChats, evidence) : undefined;
			touches = record.kind === "practice" ? practiceConceptTouches(chat, evidence) : [];
			if (fileKey !== null) {
				if (perChatCache.size > 256) perChatCache.clear();
				perChatCache.set(record.id, { fileKey, evidence, checks: computedChecks, mixed, touches });
			}
			history = checks && record.kind !== "practice" ? computedChecks : [];
		}
		if (mixed && mixedAttempts) mixedAttempts.push(mixed);
		if (practiceTouches && touches.length) {
			for (const t of touches) for (const raw of t.targets) {
				const id = resolveTargetId(raw, graph.nodes) ?? raw;
				practiceTouches.set(id, Math.max(practiceTouches.get(id) ?? 0, t.at));
			}
		}
		if (sources) {
			const active = new Set(chat.tree?.nodes.map(n => n.id));
			sources.push(skySource(chat, history.filter(c => active.has(c.nodeId)), born.get(record.id) ?? [], now));
		}
		if (record.kind !== "practice") {
			lessons.add(record.id);
			checks?.push(...history);
			if (!record.course && record.messages.length) sessions?.push(sessionProgress(chat, history, now));
			titles[record.id] = record.title;
			for (const message of messages) {
				if (message.role !== "toolResult" || message.toolName !== "reentry_record" || message.isError) continue;
				const data = message.details as { chainId?: string; outcome?: string } | undefined;
				const id = data?.chainId && conclusions.get(data.chainId);
				if (!id || !data?.outcome || !["held", "partial", "missed"].includes(data.outcome)) continue;
				events.push({ chatId: record.id, at: message.timestamp, concepts: [id], mode: "reentry",
					label: "Re-entry · " + data.outcome, detail: "Attempted earlier reasoning after a break.",
					focus: data.outcome === "held" ? "apply" : "rebuild" });
			}
		}
		events.push(...studyObservations(chat, anchors.get(record.id) ?? new Map(), assessments.get(record.id) ?? null, {
			evidence,
			checks: checks && record.kind !== "practice" ? history : undefined,
		}));
		return messages;
	});
	return { graph, events, lessons, titles };
}

export function studySelection(ids: unknown, practice = false) {
	if (!Array.isArray(ids) || !ids.length || ids.length > 64 || new Set(ids).size !== ids.length) return;
	const { nodes } = getGraph(stores.graphStore);
	const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
	const selection = ids.map(id => typeof id === "string" ? byId[id] : undefined).filter((n): n is NonNullable<typeof n> => !!n);
	if (selection.length !== ids.length) return;
	const lines = chainsForSelection(selection, stores.graphStore.readChains()).map(c => formatChainLine(c, byId));
	const marker = newGraphContextMessage(selection.map(({ id, name, statement }) => ({ id, name, statement })), lines);
	if (practice) {
		const next = selection.length > 1 ? MIXED_PRACTICE_PROMPT
			: "Give me a fresh problem. " + (studyHistory().concepts.find(c => c.id === selection[0]!.id)?.next ?? "");
		marker.details = { ...marker.details as object, starter: next };
		marker.content += "\n[Prepared practice goal] " + next + " Follow the learner's actual message if they change direction.";
	}
	return marker;
}
