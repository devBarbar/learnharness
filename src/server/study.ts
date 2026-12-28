import { lessonChecks, retentionReport, type Check } from "../core/retention.ts";
import { efficiency } from "../core/learning-efficiency.ts";
import { cardProgress, sessionProgress, type CardProgress, type SessionProgress } from "../core/session-progress.ts";
import { getGraph } from "../core/graph.ts";
import { chainsForSelection, formatChainLine } from "../core/chains.ts";
import { newGraphContextMessage } from "../core/native-messages.ts";
import { claimKey, studyObservations, studyReport, type Observation } from "../core/study.ts";
import { goalAssessments } from "./performance.ts";
import { stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { birthSessionPartition } from "../core/session-clusters.ts";
import { buildSky, skySource, type SkySource } from "../core/sky.ts";
import { filedSources } from "../core/session-folders.ts";
import { placementOf } from "../core/source-organization.ts";
import { sourceFileLabel } from "../core/source-label.ts";
import { libraryFolders } from "./source-organization.ts";

import { getPluginHost } from "./plugins.ts";
import { reviewDay, type ReviewFocus } from "../core/spaced-reasoning.ts";
import { nextReport } from "./next-step.ts";

/** Cards due now, and which ideas were already reviewed today. */
async function cardWork() {
	const recent = new Set<string>();
	let cards: CardProgress | undefined, dueCards = 0;
	try {
		const host = await getPluginHost();
		const data = await host.call("flashcards", "get-state", {}) as Parameters<typeof cardProgress>[0];
		cards = cardProgress(data);
		// Decks share cards, so their sum can be too high. The overview counts
		// each once, but includes the rest of today.
		const sum = (rows: { due?: number; count?: number }[] = []) => rows.reduce((n, r) => n + (r.due ?? r.count ?? 0), 0);
		dueCards = Math.min(sum(data.decks), sum(data.statistics?.due?.slice(0, 2)));
		const today = reviewDay(Date.now());
		for (const p of data.propositions) if (p.cues.some(c => !c.deleted && (c.lastReviewedAt ?? 0) >= today)) recent.add(p.id);
	} catch { /* Optional, disabled or unavailable. Study history is independent of cards. */ }
	return { recent, cards, dueCards };
}

/** Only the next steps, for a page that shows nothing else of Progress. */
export async function nextUp() {
	const { recent, dueCards } = await cardWork();
	const { report, checks } = studyWork(recent);
	return { next: nextReport(report.sessions, checks, report.titles, dueCards, recent.size > 0) };
}

export async function todayHistory() {
	const { recent, cards, dueCards } = await cardWork();
	const sources: SkySource[] = [];
	const { report, graph, events, checks } = studyWork(recent, sources);
	const organization = libraryFolders(), filed = filedSources(organization);
	// Imported notes have no session.
	for (const s of stores.graphStore.readSources()) sources.push({ id: s.id, kind: "notes", created: Date.parse(s.importedAt),
		title: placementOf(organization, s.id)?.name ?? sourceFileLabel(s.filePath), topics: [], edges: [], about: new Map() });
	for (const source of sources) {
		const { subject, path } = filed.get(source.id) ?? {};
		if (subject && path) source.subject = { id: subject, name: path[0]! };
	}
	return { ...report, cards, next: nextReport(report.sessions, checks, report.titles, dueCards, recent.size > 0), sky: buildSky(graph, sources, events, Date.now()),
		folders: Object.fromEntries(sources.flatMap(s => filed.has(s.id) ? [[s.id, filed.get(s.id)!]] : [])) };
}

export function studyHistory(recent = new Set<string>()) {
	return studyWork(recent).report;
}

function studyWork(recent: Set<string>, sources?: SkySource[]) {
	const checks: Check[] = [];
	const sessions: SessionProgress[] = [];
	const { graph, events, lessons, titles } = studyEvidence(checks, sessions, sources);
	// An old lesson awaiting its first sample must not bury an overdue follow-up.
	const due = (session: SessionProgress) => session.next?.ready && session.next.followUp ? session.next.due : Infinity;
	sessions.sort((a,b) => due(a) - due(b) || b.updatedAt.localeCompare(a.updatedAt));
	return { graph, events, checks, report: { ...studyReport(graph.nodes, graph.chains, events, lessons, recent),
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

export function studyEvidence(checks?: Check[], sessions?: SessionProgress[], sources?: SkySource[]) {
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
	stores.chatStore.listChats(record => {
		const messages = projectNativePoseMessages(record);
		const chat = { ...record, messages };
		const history = checks && record.kind !== "practice" ? lessonChecks(chat, undefined, true) : [];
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
		events.push(...studyObservations(chat, anchors.get(record.id) ?? new Map(), assessments.get(record.id) ?? null));
		return messages;
	});
	return { graph, events, lessons, titles };
}

export function studySelection(ids: unknown, practice = false) {
	if (!Array.isArray(ids) || !ids.length || ids.length > 64 || new Set(ids).size !== ids.length) return;
	const { nodes } = getGraph(stores.graphStore);
	const selection = nodes.filter(n => ids.includes(n.id));
	if (selection.length !== ids.length) return;
	const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
	const lines = chainsForSelection(selection, stores.graphStore.readChains()).map(c => formatChainLine(c, byId));
	const marker = newGraphContextMessage(selection.map(({ id, name, statement }) => ({ id, name, statement })), lines);
	if (practice) {
		const next = selection.length > 1 ? "Give me cumulative practice across these ideas. Mix methods without naming them and start with a gap in my previous work."
			: "Give me a fresh problem. " + (studyHistory().concepts.find(c => c.id === selection[0]!.id)?.next ?? "");
		marker.details = { ...marker.details as object, starter: next };
		marker.content += "\n[Prepared practice goal] " + next + " Follow the learner's actual message if they change direction.";
	}
	return marker;
}
