import { randomUUID } from "node:crypto";
import { filingShelf, goalFolder, openFiling, settleFiling, type EarlierSession, type SessionFiling } from "../core/session-filing.ts";
import { isGoalSession } from "../core/native-messages.ts";
import type { Goal } from "../core/performance.ts";
import { reasoningTarget } from "../core/spaced-reasoning.ts";
import { MAX_LESSON_SOURCES, placementOf, type SourceOrganization } from "../core/source-organization.ts";
import { inspectSources } from "./lesson-sources.ts";
import { stores } from "./stores.ts";

/** A damaged library must not stop a lesson. The session then only gets its name. */
function library(): SourceOrganization | undefined {
	try { return stores.sourceOrganizationStore.read(); }
	catch { return undefined; }
}

/** Everything a new session can be compared with. Courses and spaced reviews
 * stand on their own, and a session nobody has started says nothing yet. */
function earlierSessions(id: string): EarlierSession[] {
	const known = new Map<string, Pick<EarlierSession, "topics" | "movable">>();
	const chats = stores.chatStore.listChats(record => {
		if (record.id !== id && record.messages.length && !record.course && !reasoningTarget(record.messages)) {
			known.set(record.id, { topics: record.tree?.nodes.map(n => n.title) ?? [], movable: record.unsettled !== undefined });
		}
		return record.messages;
	});
	return chats.flatMap(({ id, title }) => known.has(id) ? [{ id, title, ...known.get(id)! }] : []);
}

/** The tutor's one chance to name and file this session, while anything is open. */
export function sessionFiling(chatId: string): SessionFiling | undefined {
	const chat = stores.chatStore.getChat(chatId);
	const organization = library();
	const open = chat && openFiling(chat, organization);
	if (!open) return;
	let failed = false;

	/** The files a new session in this folder would start with. */
	async function folderFiles(folderId?: string) {
		const wanted = library()?.folders.find(f => f.id === folderId)?.defaultSources;
		if (!wanted?.length || isGoalSession(chat!.messages)) return [];
		try { return (await inspectSources(wanted, wanted)).sources; }
		catch { return []; }
	}

	return {
		open,
		shelf: filingShelf(chatId, open, earlierSessions(chatId), organization),
		pending() {
			const now = stores.chatStore.getChat(chatId);
			return !failed && !!now && !!openFiling(now, library());
		},
		async file(choice) {
			// Checking files takes a moment. Everything after it runs without a
			// pause, on the library as it is then.
			const files = await folderFiles(choice.folderId);
			const now = stores.chatStore.getChat(chatId);
			const state = library();
			const still = now && openFiling(now, state);
			if (!still) return { ok: false, error: "This session already has its name and place. Carry on." };
			const settled = settleFiling(choice, still, chatId, earlierSessions(chatId), state,
				{ id: `folder_${randomUUID()}`, createdAt: new Date().toISOString() });
			if ("problems" in settled) return { ok: false, error: settled.problems.join(" ") };
			const own = now.lessonSources ?? [];
			const added = settled.folder?.id === choice.folderId
				? files.filter(f => !own.some(o => o.path === f.path)).slice(0, MAX_LESSON_SOURCES - own.length) : [];
			try {
				if (settled.organization) stores.sourceOrganizationStore.write(settled.organization);
				stores.chatStore.fileChat(chatId, { title: settled.title, lessonSources: [...own, ...added] });
			} catch (error) {
				console.error(`[chat ${chatId}] could not file the session:`, error);
				failed = true;
				return { ok: false, error: "Saving failed. Carry on without filing." };
			}
			return { ok: true, title: settled.title ?? now.title, folder: settled.folder?.name, created: settled.created, files: added };
		},
	};
}

/** Whole tasks and drills start without help, so the tutor can't be asked. A
 * fixed rule finds their folder. */
export function goalHome(goal: Goal): string | undefined {
	const organization = library();
	return organization && goalFolder(organization, goal.task, goal.sessions.map(s => s.chatId));
}

/** Place a session that has no place yet. */
export function placeSession(id: string, folderId: string) {
	const state = stores.sourceOrganizationStore.read();
	if (placementOf(state, id) || !state.folders.some(f => f.id === folderId)) return;
	state.placements = { ...state.placements, [id]: { folderId } };
	stores.sourceOrganizationStore.write(state);
}
