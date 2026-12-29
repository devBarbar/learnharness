/**
 * JobStore — the fs JSON adapter: one file per background sub-agent job in
 * data/jobs/ (contracts.ts "THE ASYNC PROTOCOL"). Keyed by toolCallId for
 * dedup: the chat-handler spawn hook never creates two jobs for the same
 * tool part. Implements core/ports.ts JobStore. Idioms: sync fs, id-guarded
 * filenames, JSON with tab indentation. Writes are small and rare (activity
 * line updates); read-modify-write sections contain no awaits. Plugin-linked
 * jobs require atomic replacement before linkage is acknowledged. Native jobs
 * retain the Windows held-file compatibility fallback (owner integration q22).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { JobStore } from "../core/ports.ts";
import type { CreateJobInit, JobPatch } from "../core/ports.ts";
import type { JobRecord } from "../core/contracts.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatKey, globalCache, scanDirectoryFiles, type StatCacheEntry } from "./fs-cache.ts";

interface JobDirIndex {
	sig: string;
	all: JobRecord[];
	byChat: Map<string, JobRecord[]>;
	running: JobRecord[];
}

function jobRecordCache() {
	return globalCache<Map<string, StatCacheEntry<JobRecord | null>>>("job-records", () => new Map());
}

function jobDirIndexCache() {
	return globalCache<Map<string, JobDirIndex>>("job-dir-index", () => new Map());
}

/** Background jobs (data/jobs). Not in config.ts PATHS (orchestrator-owned). */
const JOBS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "jobs");

function jobFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
	return path.join(/* turbopackIgnore: true */ JOBS_DIR, `${id}.json`);
}

/** Use the shared retry/cleanup law, but never truncate a plugin-linked job.
 * Metadata also makes a builtin job strict: accepted plugin linkage must stay
 * readable even when its worker is native. A malformed/missing plugin identity
 * cannot grant plugin-kind jobs permission to fall back in place. */
function writeJob(record: JobRecord): void {
	const strict = record.kind === "plugin" || record.plugin !== undefined;
	const file = jobFile(record.id);
	writeFileAtomicSync(file, JSON.stringify(record, null, "\t"), {
		allowInPlaceFallback: !strict,
		...(strict ? { mode: 0o600 } : {}),
	});
	if (strict && process.platform !== "win32") {
		const directory = fs.openSync(JOBS_DIR, "r");
		try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
	}
	const nextKey = fileStatKey(file);
	if (nextKey !== null) jobRecordCache().set(file, { statKey: nextKey, value: record });
	else jobRecordCache().delete(file);
	jobDirIndexCache().delete(JOBS_DIR);
}

/** Writes announce on the events channel AFTER the write lands (the
 *  notify-after-write law, beginTurn precedent) — jobs-changed is what
 *  retires the view's interval poll (push S4, 2026-10-02): dispatch cards,
 *  progress lines, settles, and aborts all surface as one fetch. */
function createJob(init: CreateJobInit): JobRecord {
	const now = new Date().toISOString();
	const record: JobRecord = {
		id: `job_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		kind: init.kind,
		chatId: init.chatId,
		toolCallId: init.toolCallId,
		...(init.input !== undefined ? { input: init.input } : {}),
		status: "running",
		activity: init.activity ?? "starting",
		createdAt: now,
		updatedAt: now,
		...(init.plugin ? { plugin: init.plugin } : {}),
	};
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	writeJob(record);
	emit("jobs-changed", { chatId: init.chatId });
	return record;
}

function readJobByFile(file: string, statKey: string | null): JobRecord | null {
	const cache = jobRecordCache();
	if (statKey === null) {
		cache.delete(file);
		return null;
	}
	const hit = cache.get(file);
	if (hit && hit.statKey === statKey) return hit.value;
	try {
		const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as JobRecord;
		cache.set(file, { statKey, value: parsed });
		return parsed;
	} catch {
		cache.set(file, { statKey, value: null });
		return null;
	}
}

function getJob(id: string): JobRecord | null {
	try {
		const file = jobFile(id);
		return readJobByFile(file, fileStatKey(file));
	} catch {
		return null;
	}
}

function loadJobIndex(): JobDirIndex {
	const scan = scanDirectoryFiles(JOBS_DIR, ".json", "job-dir-listing");
	if (!scan.exists) {
		return { sig: scan.sig, all: [], byChat: new Map(), running: [] };
	}
	const indexCache = jobDirIndexCache();
	const cached = indexCache.get(JOBS_DIR);
	if (cached && cached.sig === scan.sig) return cached;

	const all: JobRecord[] = [];
	const byChat = new Map<string, JobRecord[]>();
	const running: JobRecord[] = [];
	for (const entry of scan.entries) {
		const id = entry.name.slice(0, -5);
		if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
		const job = readJobByFile(entry.filePath, entry.statKey);
		if (!job) continue;
		all.push(job);
		let list = byChat.get(job.chatId);
		if (!list) {
			list = [];
			byChat.set(job.chatId, list);
		}
		list.push(job);
		if (job.status === "running") running.push(job);
	}
	for (const list of byChat.values()) {
		list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}
	const index: JobDirIndex = { sig: scan.sig, all, byChat, running };
	indexCache.set(JOBS_DIR, index);
	return index;
}

/** Merge a partial patch into the record (identity fields are immutable).
 *  An explicit patch.updatedAt is honored (tests pin deterministic order);
 *  otherwise the merge bumps it to now. */
function updateJob(id: string, patch: JobPatch): JobRecord | null {
	const record = getJob(id);
	if (!record) return null;
	const next: JobRecord = { ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
	writeJob(next);
	// EVERY write, not just status flips: progress-line updates must reach
	// the dispatch cards (the view debounces the fetch bursts). A missing id
	// wrote nothing and stays silent.
	emit("jobs-changed", { chatId: next.chatId });
	return next;
}

/** All jobs for a chat, newest activity first. */
function listJobs(chatId: string): JobRecord[] {
	try {
		const idx = loadJobIndex();
		if (idx.sig === "missing") {
			fs.mkdirSync(JOBS_DIR, { recursive: true });
			return [];
		}
		return [...(idx.byChat.get(chatId) ?? [])];
	} catch {
		return [];
	}
}

/** Every running job across all sessions (O(running) instead of O(chats * jobs)). */
export function listRunningJobs(): JobRecord[] {
	try {
		return [...loadJobIndex().running];
	} catch {
		return [];
	}
}

/** Every job record across all sessions. */
export function listAllJobs(): JobRecord[] {
	try {
		return [...loadJobIndex().all];
	} catch {
		return [];
	}
}

/** Fast nanosecond signature of all job files for derived-view caching. */
export function jobsSignature(): string {
	return scanDirectoryFiles(JOBS_DIR, ".json", "job-dir-listing").sig;
}

/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
function findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null {
	return listJobs(chatId).find((j) => j.toolCallId === toolCallId) ?? null;
}

/** Delete every job record file for a chat (session-deletion wave 6) —
 *  running or finished, they are the chat's records and die with it.
 *  Returns how many files were removed. The deletion route refuses while
 *  jobs are still running, so every record here is terminal. */
function deleteJobsForChat(chatId: string): number {
	let removed = 0;
	for (const job of listJobs(chatId)) {
		try {
			const file = jobFile(job.id);
			fs.unlinkSync(file);
			removeLeftoverTemps(file);
			jobRecordCache().delete(file);
			removed++;
		} catch {
			/* already gone — the count is best-effort truth */
		}
	}
	if (removed > 0) {
		jobDirIndexCache().delete(JOBS_DIR);
		emit("jobs-changed", { chatId });
	}
	return removed;
}

export const jobStore: JobStore = {
	createJob,
	getJob,
	updateJob,
	listJobs,
	findJobByToolCallId,
	deleteJobsForChat,
};

/** One pass across all sessions without loading every result into memory. */
export function* savedJobsForUsage() {
	const dir = fs.lstatSync(JOBS_DIR, { throwIfNoEntry: false });
	if (!dir) return;
	if (!dir.isDirectory()) throw new Error("Invalid jobs directory");
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ JOBS_DIR, { withFileTypes: true })) {
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		const job = entry.isFile() ? getJob(id) : null;
		yield job?.id === id && typeof job.chatId === "string" ? job : null;
	}
}
