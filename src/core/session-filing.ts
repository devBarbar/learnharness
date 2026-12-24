import type { ChatRecord } from "./contracts/chat.ts";
import { folderLabels } from "./session-folders.ts";
import { placementOf, type LessonSource, type SourceFolder, type SourceOrganization } from "./source-organization.ts";

/**
 * A new session starts under its first message and outside the folders. The
 * tutor names and files it once, as soon as the subject is clear. A second
 * session on a subject opens a folder for both. A name or folder set by the
 * learner is settled and never changed again, and neither is any session from
 * before this existed.
 */
export interface OpenFiling {
	name: boolean;
	folder: boolean;
}

export const SESSION_NAME_MAX = 48;
const shownSessions = 8, folderTopics = 12, looseSessions = 40, looseTopics = 6;

/** What is still open. A saved placement, even at the root, is a decision. */
export function openFiling(chat: Pick<ChatRecord, "id" | "unsettled">, organization?: SourceOrganization): OpenFiling | undefined {
	const name = !!chat.unsettled?.includes("name");
	const folder = !!organization && !!chat.unsettled?.includes("folder") && !placementOf(organization, chat.id);
	return name || folder ? { name, folder } : undefined;
}

/** An earlier session, newest first. Planned topics tell what an unclear title is about. */
export interface EarlierSession {
	id: string;
	title: string;
	topics: string[];
	/** Started under these rules, so a new folder may take it in. */
	movable: boolean;
}

/** The learner's own placement counts even at the root. */
const loose = (session: EarlierSession, organization: SourceOrganization) =>
	session.movable && !placementOf(organization, session.id);

/** The library as the tutor sees it while filing. */
export interface FilingShelf {
	/** The folder this session is already in, when only its name is open. */
	home?: { name: string; sessions: string[] };
	folders?: { id: string; name: string; sessions: string[]; covers: string[] }[];
	/** Sessions the tutor may move into a new folder. */
	outside?: { id: string; name: string; covers: string[] }[];
}

export function filingShelf(id: string, open: OpenFiling, sessions: EarlierSession[], organization?: SourceOrganization): FilingShelf {
	if (!organization) return {};
	const inFolder = (folder: string) => sessions.filter(s => placementOf(organization, s.id)?.folderId === folder);
	if (!open.folder) {
		const home = organization.folders.find(f => f.id === placementOf(organization, id)?.folderId);
		return home ? { home: { name: home.name, sessions: inFolder(home.id).slice(0, shownSessions).map(s => s.title) } } : {};
	}
	return {
		folders: folderLabels(organization).map(folder => {
			const inside = inFolder(folder.id);
			return { id: folder.id, name: folder.path, sessions: inside.slice(0, shownSessions).map(s => s.title),
				covers: [...new Set(inside.flatMap(s => s.topics))].slice(0, folderTopics) };
		}),
		outside: sessions.filter(s => loose(s, organization)).slice(0, looseSessions)
			.map(s => ({ id: s.id, name: s.title, covers: s.topics.slice(0, looseTopics) })),
	};
}

export interface FilingChoice {
	title?: string;
	/** An existing folder. */
	folderId?: string;
	/** A folder that doesn't exist yet, with the earlier sessions it takes in. */
	newFolder?: { name: string; sessions: string[] };
}

export type FilingResult = { ok: false; error: string } | {
	ok: true;
	title: string;
	folder?: string;
	/** The folder is new. */
	created: boolean;
	/** The folder's own files, now part of the session. */
	files: LessonSource[];
};

/** One turn's chance to file its session. */
export interface SessionFiling {
	/** What was open when the turn began. */
	open: OpenFiling;
	shelf: FilingShelf;
	/** Still waiting for the tutor right now. */
	pending(): boolean;
	file(choice: FilingChoice): Promise<FilingResult>;
}

export interface SettledFiling {
	title?: string;
	folder?: SourceFolder;
	created: boolean;
	/** The changed organization, when there is anything to save. */
	organization?: SourceOrganization;
}

/** Drop wrapping quotes and a closing full stop, but keep dates like "14.12.". */
const tidy = (text: string) => text.replace(/\s+/g, " ").trim().replace(/^["'“„«»](.+)["'”“«»]$/u, "$1").replace(/(?<!\d)[.…]+$/u, "").trim();
const words = (text: string) => " " + text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
const same = (a: string, b: string) => words(a) === words(b);

/** Check the tutor's choice against the library as it is now and apply it.
 * Problems go back to the tutor, which can correct and retry. */
export function settleFiling(choice: FilingChoice, open: OpenFiling, id: string, sessions: EarlierSession[],
	organization: SourceOrganization | undefined, fresh: { id: string; createdAt: string }): SettledFiling | { problems: string[] } {
	const problems: string[] = [];
	const title = open.name ? tidy(choice.title ?? "") : undefined;
	if (title !== undefined && !/[\p{L}\p{N}]/u.test(title)) problems.push("Give the session a title.");
	if (title && title.length > SESSION_NAME_MAX) problems.push(`Keep the title within ${SESSION_NAME_MAX} characters.`);

	let folder = organization?.folders.find(f => f.id === placementOf(organization, id)?.folderId);
	let moved: string[] = [];
	let created = false;
	// The learner may have chosen a folder since the turn began. Theirs wins.
	if (open.folder && organization) {
		if (choice.folderId && choice.newFolder) problems.push("Choose either an existing folder or a new one.");
		else if (choice.folderId) {
			folder = organization.folders.find(f => f.id === choice.folderId);
			if (!folder) problems.push(`No folder has the id "${choice.folderId}". Copy an id from the list, or leave the session outside.`);
		} else if (choice.newFolder) {
			const name = tidy(choice.newFolder.name), taken = organization.folders.find(f => same(f.name, name));
			moved = [...new Set(choice.newFolder.sessions)];
			const strangers = moved.filter(other => other === id || !sessions.some(s => s.id === other && loose(s, organization)));
			if (!/[\p{L}\p{N}]/u.test(name)) problems.push("Name the new folder after the subject.");
			else if (name.length > SESSION_NAME_MAX) problems.push(`Keep the folder's name within ${SESSION_NAME_MAX} characters.`);
			if (taken) problems.push(`There is already a folder called "${taken.name}". Use its id, "${taken.id}".`);
			if (!moved.length) problems.push("A new folder needs an earlier session on the same subject. Leave this one outside otherwise.");
			if (strangers.length) problems.push(`Only sessions listed outside the folders can move into a new one. Not possible: ${strangers.join(", ")}.`);
			folder = { ...fresh, name, parentId: null };
			created = true;
		}
	}
	if (title && folder) {
		const subject = words(folder.name);
		if (subject.trim() && words(title).includes(subject)) problems.push(`Leave "${folder.name}" out of the title. The folder already shows it.`);
	}
	const beside = sessions.filter(s => s.id !== id && (created ? moved.includes(s.id)
		: (organization && placementOf(organization, s.id)?.folderId || undefined) === folder?.id));
	const twin = title && beside.find(s => same(s.title, title));
	if (twin) problems.push(`An earlier session there is already called "${twin.title}". Say what makes this one different.`);
	if (problems.length) return { problems };

	const settled: SettledFiling = { ...(title && { title }), ...(folder && { folder }), created };
	if (!open.folder || !organization || !folder) return settled;
	const next = structuredClone(organization);
	if (created) next.folders.push(folder);
	for (const session of [id, ...moved]) next.placements[session] = { folderId: folder.id };
	return { ...settled, organization: next };
}

/** A whole task or drill keeps its name and starts without the tutor's help, so
 * a fixed rule files it: beside the goal's earlier sessions, or else in the
 * folder whose name its task mentions. */
export function goalFolder(organization: SourceOrganization, task: string, earlier: string[]): string | undefined {
	const known = (id: string | null | undefined) => organization.folders.some(f => f.id === id);
	const last = earlier.map(id => placementOf(organization, id)).findLast(p => p !== undefined);
	if (last) return known(last.folderId) ? last.folderId! : undefined;
	return organization.folders.filter(f => words(f.name).trim() && words(task).includes(words(f.name)))
		.sort((a, b) => b.name.length - a.name.length)[0]?.id;
}
