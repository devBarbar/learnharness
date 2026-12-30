import { planReadiness } from "../core/plan-readiness.ts";
import { sessionProgress } from "../core/session-progress.ts";
import { lessonChecks } from "../core/retention.ts";
import { sessionTarget, studyDate, validTarget } from "../core/session-target.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { compactionInFlight } from "./compaction.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { defaultTeaching, isMode } from "../core/teaching-method.ts";
import { getChatFileKey } from "../store/chats.ts";
import { globalCache } from "../store/fs-cache.ts";
import { reviewDay } from "../core/spaced-reasoning.ts";

const SESSION_REPORT_TTL_MS = 15_000;

const reply = (value: unknown, status = 200) =>
	Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

// Both clients read and edit the same session, including before the first
// question. A stale date editor must not overwrite an edit on another device.
export function sessionReport(id: unknown, edit?: unknown, view?: string | null) {
	if (edit === undefined && typeof id === "string" && /^[\w-]{1,128}$/.test(id)) {
		const chatKey = getChatFileKey(id);
		if (chatKey !== null) {
			const now = Date.now();
			const viewKey = view === "readiness" ? "readiness" : "progress";
			const sig = `${chatKey}|${viewKey}|${reviewDay(now)}`;
			const cache = globalCache<Map<string, { sig: string; expiresAt: number; json: string }>>("session-report", () => new Map());
			const hit = cache.get(`${id}:${viewKey}`);
			if (hit && hit.sig === sig && now < hit.expiresAt) {
				return new Response(hit.json, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
			}
			const record = stores.chatStore.getChat(id);
			if (!record || record.kind === "practice" || record.course)
				return reply({ error: "Lesson not found." }, 404);
			const projected = projectNativePoseMessages(record);
			const chat = { ...record, messages: projected };
			const checks = lessonChecks(chat, undefined, view !== "readiness");
			const payload = view === "readiness" ? planReadiness(chat, checks, now) : sessionProgress(chat, checks, now);
			const json = JSON.stringify(payload);
			// Cache only when messages match the durable record (no transient pose error).
			if (projected === record.messages) {
				if (cache.size > 128) cache.clear();
				cache.set(`${id}:${viewKey}`, { sig, expiresAt: now + SESSION_REPORT_TTL_MS, json });
			}
			return new Response(json, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
		}
	}
	const record = typeof id === "string" && /^[\w-]{1,128}$/.test(id) && stores.chatStore.getChat(id);
	if (!record || record.kind === "practice" || record.course)
		return reply({ error: "Lesson not found." }, 404);
	const now = Date.now();
	const chat = { ...record, messages: projectNativePoseMessages(record) };
	if (edit && typeof edit === "object" && "action" in edit && edit.action === "set-teaching") {
		const { mode, revision } = edit as { mode?: unknown; revision?: unknown };
		if (!isMode(mode) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
			return reply({ error: "Choose a teaching method." }, 400);
		if (isTurnRunning(chat.id) || compactionInFlight(chat.id))
			return reply({ error: "Wait for the tutor to finish, then save again." }, 409);
		if (revision !== (chat.teaching ?? defaultTeaching).revision)
			return reply({ error: "The method changed. Reopen Progress before editing." }, 409);
		chat.teaching = { mode, revision: revision + 1 };
		try { stores.chatStore.saveTeaching(chat.id, chat.teaching); }
		catch { return reply({ error: "Couldn’t save the method. Try again." }, 500); }
	} else if (edit && typeof edit === "object" && "action" in edit && edit.action === "set-paused") {
		const { paused } = edit as { paused?: unknown };
		if (typeof paused !== "boolean")
			return reply({ error: "Choose whether to pause this lesson." }, 400);
		if (isTurnRunning(chat.id) || compactionInFlight(chat.id))
			return reply({ error: "Wait for the tutor to finish, then try again." }, 409);
		try { stores.chatStore.savePaused(chat.id, paused); }
		catch { return reply({ error: "Couldn’t update this lesson. Try again." }, 500); }
		if (paused) chat.paused = true;
		else delete chat.paused;
	} else if (edit !== undefined) {
		const { targetDate, previous } = edit as { targetDate?: unknown; previous?: unknown } ?? {};
		if (targetDate !== null && (!validTarget(targetDate) || targetDate <= studyDate(now)))
			return reply({ error: "Choose a future date or No deadline." }, 400);
		if (isTurnRunning(chat.id) || compactionInFlight(chat.id))
			return reply({ error: "Wait for the tutor to finish, then save again." }, 409);
		if (previous !== (sessionTarget(chat) ?? null))
			return reply({ error: "The date changed. Reopen Progress before editing." }, 409);
		try { stores.chatStore.saveTargetDate(chat.id, targetDate); }
		catch { return reply({ error: "Couldn’t save the date. Try again." }, 500); }
		chat.targetDate = targetDate;
	}
	const checks = lessonChecks(chat, undefined, view !== "readiness");
	return reply(view === "readiness" ? planReadiness(chat, checks, now) : sessionProgress(chat, checks, now));
}
