import {
	abortExtraction,
	clearExtractionError,
	extractionError,
	extractionStatuses,
	isChatExtractionRunning,
} from "../agent/subagents/extraction.ts";
import { isJobLive } from "../agent/subagents/aborts.ts";
import { coverageOf } from "../core/coverage.ts";
import { deleteChatTraces, deleteSourcesTraces, type ChatDeleteMode, type ChatDeletionStats } from "../core/graph-deletion.ts";
import type { Course } from "../core/contracts/research-course.ts";
import { folderIsEmpty, type SourceOrganization } from "../core/source-organization.ts";
import { compactionInFlight } from "./compaction.ts";
import { titleFromPrompt } from "../core/contracts.ts";
import { graphRevision } from "./graph.ts";
import { stores } from "./stores.ts";
import { getChatFileKey } from "../store/chats.ts";
import { graphCoverageStatKey } from "../store/graph.ts";
import { globalCache } from "../store/fs-cache.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { clearTurnFailure } from "./turn-runs.ts";
import { discardChatDeliveries } from "./jobs.ts";
import { speechStore } from "../store/speech.ts";
import { sideChats } from "./side-chat.ts";
import { stopSecondGrading } from "./second-grades.ts";
import { closeLiveAcpSession } from "../agent/antigravity/acp-agent.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";

/**
 * Server-side chat entries for the transport layer (app/api/chats*,
 * app/chat/[id]). Today these delegate straight to the ChatStore port; the
 * services stage carves the real orchestration behind this same surface.
 *
 * deleteChatSession (wave 6, session deletion — the FIRST destructive
 * operation on the graph ledgers) is the one real orchestration here:
 * gates → extraction wind-down → one synchronous deletion block. See
 * core/graph-deletion.ts for the ledger semantics and the atomicity
 * argument.
 */

export const { createChat, getChat } = stores.chatStore;
export const listChats = () => stores.chatStore.listChats(record => projectNativePoseMessages(record));
export { titleFromPrompt };
export type { ChatDeleteMode, ChatDeletionStats } from "../core/graph-deletion.ts";

/** How long the wind-down wait may take before the caller gets a retryable
 *  503 (an aborted extraction ends at its next model-call boundary —
 *  provider cancellation is normally sub-second, but a wedged provider
 *  must never wedge deletion). */
const WIND_DOWN_TIMEOUT_MS = 10_000;
const WIND_DOWN_POLL_MS = 50;

/** What deleteChatSession did — the route maps it straight to HTTP. */
export type ChatDeleteOutcome =
	| { ok: false; status: 404; code: "not_found"; error: string }
	| { ok: false; status: 409; code: "turn_in_flight" | "jobs_running" | "course_session"; error: string; jobIds: string[] }
	| { ok: false; status: 503; code: "extraction_winding_down"; error: string }
	| {
			ok: true;
			mode: ChatDeleteMode;
			stats: ChatDeletionStats;
			jobsRemoved: number;
			graphRevision: number;
	  };

/**
 * Delete a session (owner rulings 2026-09-22/23): gates first, then the
 * purge. The owner-locked choreography:
 *
 *   1. GATES — a turn in flight or a running background job refuses with
 *      409 (they write the chat record and steer into it; deleting
 *      mid-flight would corrupt the write-ahead flow). The UI retries once
 *      work drains.
 *   2. EXTRACTION WIND-DOWN — the chat's own pipeline run is TRUE-
 *      CANCELLED (abortExtraction: spend stops, nothing merges), then
 *      awaited off the registry. A timeout is a retryable 503, never a
 *      forced race.
 *   3. THE SYNC BLOCK — everything below runs without a single await:
 *      no extraction append can interleave (the event loop never yields
 *      mid-block), so the read-filter-write of the ledger rewrites is
 *      atomic against the pipeline. Ledgers first, jobs next, the chat
 *      record LAST (a crash mid-block leaves a deletable chat with a
 *      purged graph — re-running DELETE fixes it — never a deleted chat
 *      with live traces). The pipeline's per-batch liveness guard
 *      (extraction.ts) closes the last window: a run that slipped past
 *      the wind-down finds the chat gone at its merge and aborts with
 *      nothing merged.
 */
export function runningWorkBlocker(chatId: string): Extract<ChatDeleteOutcome, { status: 409 }> | null {
	if (stores.chatStore.getChat(chatId)?.course) {
		return { ok: false, status: 409, code: "course_session", error: "This conversation belongs to a research course.", jobIds: [] };
	}
	return activeWorkBlocker(chatId);
}

function activeWorkBlocker(chatId: string): Extract<ChatDeleteOutcome, { status: 409 }> | null {
	if (isTurnRunning(chatId)) {
		return {
			ok: false,
			status: 409,
			code: "turn_in_flight",
			error: "A turn is running in this session — try again when it finishes",
			jobIds: [],
		};
	}
	// Legacy records kept completed workers running until delivery. A saved
	// result without a live loop is pending session data, not computing work;
	// deletion must not depend on a prior recovery poll to recognize it.
	const runningJobs = stores.jobStore.listJobs(chatId).filter((job) =>
		job.status === "running" && (!job.result || isJobLive(job.id)));
	if (runningJobs.length > 0) {
		return {
			ok: false,
			status: 409,
			code: "jobs_running",
			error: "Background jobs are still running in this session — try again when they finish",
			jobIds: runningJobs.map((job) => job.id),
		};
	}
	return null;
}

const LEGACY_COURSE_FOLDER = /^folder_[a-f0-9-]{36}$/;

function ownedCourseFolderId(course: Course, ids: Set<string>, state: SourceOrganization) {
	const { folderId } = course;
	if (!folderId || folderId === "folder_" + course.id) return folderId;
	if (!LEGACY_COURSE_FOLDER.test(folderId)) return;
	for (const id of ids) {
		if (state.placements[id]?.folderId === folderId) return folderId;
	}
}

export function deleteIdleSessions(target: { chatId: string } | { course: Course; mode: ChatDeleteMode }):
	{ status: number; error: string } | { deletedChatIds: string[]; graphRevision: number } {
	const ids = "course" in target ? stores.verifiedCourseChatIds(target.course.id) : new Set([target.chatId]);
	for (const id of ids) {
		const blocker = "course" in target ? activeWorkBlocker(id) : runningWorkBlocker(id);
		if (blocker) return blocker;
		if (compactionInFlight(id) || isChatExtractionRunning(id)) {
			return { status: 409, error: "This session is still processing. Try again when it finishes." };
		}
	}

	const state = stores.sourceOrganizationStore.read();
	const folderId = "course" in target ? ownedCourseFolderId(target.course, ids, state) : undefined;
	let changed = false;
	deleteSourcesTraces(stores.graphStore, ids, "course" in target ? target.mode : "preserve-graph");
	try {
		for (const id of ids) {
			finishChatRecordDeletion(id);
			if (Object.hasOwn(state.placements, id)) {
				delete state.placements[id];
				changed = true;
			}
		}
		if (folderId) {
			const folder = state.folders.find(f => f.id === folderId);
			if (folder && !folder.importPath && !folder.defaultSources?.length &&
				folderIsEmpty(state, folder.id, new Set(Object.keys(state.placements)))) {
				state.folders = state.folders.filter(f => f !== folder);
				changed = true;
			}
		}
	} finally {
		if (changed) stores.sourceOrganizationStore.write(state);
	}
	return { deletedChatIds: [...ids], graphRevision: graphRevision() };
}

export async function deleteChatSession(chatId: string, mode: ChatDeleteMode): Promise<ChatDeleteOutcome> {
	if (!stores.chatStore.getChat(chatId)) {
		return { ok: false, status: 404, code: "not_found", error: "No such session" };
	}
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return blocker;
	if (extractionStatuses().some((run) => run.chatId === chatId)) {
		abortExtraction(chatId); // true cancellation — spend stops, nothing merges
		const deadline = Date.now() + WIND_DOWN_TIMEOUT_MS;
		while (extractionStatuses().some((run) => run.chatId === chatId)) {
			if (Date.now() > deadline) {
				return {
					ok: false,
					status: 503,
					code: "extraction_winding_down",
					error: "The session's extraction is still winding down — try again in a moment",
				};
			}
			await new Promise((resolve) => setTimeout(resolve, WIND_DOWN_POLL_MS));
		}
	}

	// A result wake or a worker may have started during extraction wind-down.
	// Recheck immediately before the synchronous purge, with no await gap.
	const lateBlocker = runningWorkBlocker(chatId);
	if (lateBlocker) return lateBlocker;

	return finishChatDeletion(chatId, mode);
}

/** Folder deletion's gates and wind-down for several sessions at once —
 * deleteChatSession's steps 1–2: a running turn or background job refuses
 * (409, nothing is touched); the sessions' own extraction runs are
 * true-cancelled and awaited, a timeout is a retryable 503. The caller
 * re-checks synchronously before its own sync block. */
export async function settleChatsForDeletion(chatIds: readonly string[]):
	Promise<{ chatId: string; failure: Exclude<ChatDeleteOutcome, { ok: true } | { status: 404 }> } | null> {
	for (const chatId of chatIds) {
		const blocker = runningWorkBlocker(chatId);
		if (blocker) return { chatId, failure: blocker };
	}
	const ids = new Set(chatIds);
	const winding = () => extractionStatuses().find((run) => ids.has(run.chatId))?.chatId;
	for (const run of extractionStatuses()) if (ids.has(run.chatId)) abortExtraction(run.chatId);
	const deadline = Date.now() + WIND_DOWN_TIMEOUT_MS;
	for (let chatId = winding(); chatId !== undefined; chatId = winding()) {
		if (Date.now() > deadline) {
			return { chatId, failure: { ok: false, status: 503, code: "extraction_winding_down", error: "The session's extraction is still winding down — try again in a moment" } };
		}
		await new Promise((resolve) => setTimeout(resolve, WIND_DOWN_POLL_MS));
	}
	return null;
}

/** Source deletion has already purged the selected batch's graph traces.
 * Remove the remaining session data with the same gates/cleanup and no await. */
export function deleteIdleChatRecord(chatId: string): Extract<ChatDeleteOutcome, { ok: false }> | { ok: true } {
	if (!stores.chatStore.getChat(chatId)) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return blocker;
	if (extractionStatuses().some((run) => run.chatId === chatId)) return { ok: false, status: 503, code: "extraction_winding_down", error: "The session's extraction is still winding down — try again in a moment" };
	finishChatRecordDeletion(chatId);
	return { ok: true };
}

function finishChatDeletion(chatId: string, mode: ChatDeleteMode): Extract<ChatDeleteOutcome, { ok: true }> {
	// THE SYNC BLOCK — no awaits below (see the doc comment). Order:
	// ledgers → jobs → the chat record.
	const stats = deleteChatTraces(stores.graphStore, chatId, mode);
	const jobsRemoved = finishChatRecordDeletion(chatId);
	return { ok: true, mode, stats, jobsRemoved, graphRevision: graphRevision() };
}

function finishChatRecordDeletion(chatId: string): number {
	const jobsRemoved = stores.jobStore.deleteJobsForChat(chatId);
	if (!stores.chatStore.deleteChat(chatId)) throw new Error("Could not remove the selected session record.");
	void closeLiveAcpSession(chatId);
	discardChatDeliveries(chatId);
	clearTurnFailure(chatId);
	clearExtractionError(chatId);
	sideChats.stopAll(chatId);
	stopSecondGrading(chatId);
	try {
		speechStore.deleteChat(chatId);
	} catch (error) {
		console.warn(`[speech] could not remove audio for ${chatId}:`, error);
	}
	return jobsRemoved;
}

/** One session's coverage read (extraction-UX redesign, owner dispatch
 *  2026-09-24): the chat view's ring meter + popover data, scoped to one
 *  chat (the all-sessions GET died with this redesign — nothing consumed
 *  it once the sidebar and ring read here; the Extract POST stays).
 *  Uncovered stays DERIVED per request (fingerprint the transcript,
 *  diff the coverage ledger — never dual-tracked).
 *
 *  lastFoldedAt: the newest coverage row's fold timestamp — a cheap single
 *  pass over the chat's ledger rows (the ring popover's "last extraction"
 *  line); null before the session's first fold. */
export interface SessionCoverage {
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	/** True while a chat-kind extraction run is registered or starting for this session. */
	running: boolean;
	/** ISO of the newest fold in this session's coverage rows; null before any. */
	lastFoldedAt: string | null;
	/** Last sanitized extraction failure for this session; null when clear. */
	lastError: string | null;
}

/** The per-session coverage block (see SessionCoverage). Null when the
 *  chat doesn't exist — callers own the 404. */
export function sessionCoverage(chatId: string): SessionCoverage | null {
	const chatKey = getChatFileKey(chatId);
	if (chatKey === null) return null;
	const covKey = graphCoverageStatKey();
	const sig = `${chatKey}|${covKey}`;
	const cache = globalCache<Map<string, { sig: string; base: Omit<SessionCoverage, "running" | "lastError"> }>>("session-coverage", () => new Map());
	let base: Omit<SessionCoverage, "running" | "lastError">;
	const hit = cache.get(chatId);
	if (hit && hit.sig === sig) {
		base = hit.base;
	} else {
		const record = stores.chatStore.getChat(chatId);
		if (!record) return null;
		const entries = stores.graphStore.readCoverage();
		// Wave B: the record is native history — coverage reads through the
		// projection (same view the extraction pipeline folds).
		const cov = coverageOf(record.messages, entries, chatId);
		let lastFoldedAt: string | null = null;
		for (const entry of entries) {
			if (entry.chatId !== chatId) continue;
			if (lastFoldedAt === null || entry.foldedAt > lastFoldedAt) lastFoldedAt = entry.foldedAt;
		}
		base = {
			totalMessages: cov.slots.length,
			coveredCount: cov.coveredCount,
			uncoveredCount: cov.uncoveredCount,
			coveredTokens: cov.coveredTokens,
			uncoveredTokens: cov.uncoveredTokens,
			lastFoldedAt,
		};
		if (cache.size > 128) cache.clear();
		cache.set(chatId, { sig, base });
	}
	return {
		...base,
		running: isChatExtractionRunning(chatId),
		lastError: extractionError(chatId),
	};
}
