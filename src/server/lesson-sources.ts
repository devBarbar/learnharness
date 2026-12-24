import { studyDate, validTarget } from "../core/session-target.ts";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { FormBodyLimitError, readBoundedFormData } from "../../lib/bounded-form-data.ts";
import { IMPORT_EXTENSIONS, MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES } from "../../lib/notes-import-limits.ts";
import { sourcePathCheck, sourcePathResolver } from "../agent/tools/fs-shared.ts";
import { guardResolvedSource, type ResolvedFileAccessPolicy } from "../agent/tools/file-access.ts";
import { isLessonSources, type LessonSource, type SourceFolder } from "../core/source-organization.ts";
import { folderLabels } from "../core/session-folders.ts";
import { DriveDiscoveryError, localDrives, onLocalDrive } from "./lesson-drives.ts";
import { fileAccessPolicy } from "./file-access.ts";
import { stores } from "./stores.ts";

type Input = Record<string, unknown>;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message: string, status = 400) => json({ error: message }, status);
const stale = () => error("This folder or its defaults changed. Reload the sources and try again.", 409);

function defaults(folder: SourceFolder) {
	const sources = folder.defaultSources ?? [];
	const revision = createHash("sha256").update(JSON.stringify([folder.id, sources])).digest("hex");
	return { sources, revision };
}

// Only ordinary absolute local paths. Never accept device namespaces, streams,
// drive-relative paths or remote UNC hosts from a paired device.
function localPath(value: string) {
	if (!path.isAbsolute(value) || value.length > 2048 || /[\x00-\x1f]/.test(value)) return false;
	if (process.platform !== "win32") return true;
	return /^[A-Za-z]:[\\/]/.test(value) && !/[:*?"<>|]/.test(value.slice(2)) &&
		!value.slice(3).split(/[\\/]/).some(s => /[ .]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s));
}

async function bounded<T>(operation: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([operation, new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error("Source timed out")), 1500);
		})]);
	} finally { clearTimeout(timer); }
}

async function sourcePolicy(drives: string[]): Promise<ResolvedFileAccessPolicy> {
	const policy = fileAccessPolicy();
	if (policy.error) throw new Error(policy.error);
	if (!policy.restricted) return { restricted: false, folders: [], unavailable: [] };
	const roots = await Promise.all(policy.folders.map(async folder => {
		if (!localPath(folder) || !onLocalDrive(folder, drives)) return [];
		try {
			const root = await bounded(fs.promises.realpath(folder));
			if (!localPath(root) || !onLocalDrive(root, drives)) return [];
			if (!(await bounded(fs.promises.stat(/* turbopackIgnore: true */ root))).isDirectory()) return [];
			await bounded(fs.promises.access(root, fs.constants.R_OK | fs.constants.X_OK));
			return [root];
		} catch { return []; }
	}));
	return { restricted: true, folders: [...new Set(roots.flat())], unavailable: [] };
}

function resolver(drives: string[], policy: ResolvedFileAccessPolicy) {
	const denied = sourcePathCheck();
	function check(file: string) {
		if (!localPath(file) || !onLocalDrive(file, drives) || denied(file)) throw new Error("Invalid source");
	}
	return async (input: string) => {
		check(input);
		const real = await fs.promises.realpath(/* turbopackIgnore: true */ input);
		check(real);
		return guardResolvedSource(real, policy);
	};
}

export async function inspectSources(raw: LessonSource[], defaults: LessonSource[], keepMissing = false) {
	if (!raw.length) return { sources: [], unavailable: [], rejected: [] };
	const drives = await localDrives();
	const resolve = resolver(drives, await sourcePolicy(drives));
	async function inspect(item: LessonSource) {
		const file = await resolve(item.path);
		const stat = await fs.promises.stat(/* turbopackIgnore: true */ file);
		if (item.directory ? !stat.isDirectory() : !stat.isFile()) throw new Error("Changed source");
		await fs.promises.access(file, fs.constants.R_OK);
		return { path: file, directory: item.directory };
	}
	const checked = await Promise.all(raw.map(item => bounded(inspect(item)).catch(() => undefined)));
	const sources = new Map<string, LessonSource>();
	const unavailable = new Set<string>();
	const rejected = new Set<string>();
	for (const [index, item] of raw.entries()) {
		const found = checked[index];
		if (found) sources.set(found.path, found);
		else {
			const saved = defaults.find(other => item.path === other.path && item.directory === other.directory);
			if (!saved) rejected.add(item.path);
			else {
				unavailable.add(item.path);
				if (keepMissing) sources.set(saved.path, saved);
			}
		}
	}
	return { sources: [...sources.values()], unavailable: [...unavailable], rejected: [...rejected] };
}

export function invalidSources(paths: string[]) {
	return json({ error: "Cannot access these sources. Check file access or remove them. " + paths.join(", "), invalid: paths }, 409);
}

const unavailable = () => error("Check the selected paths and file access settings. Choose up to 64 items.", 409);

export async function folderSources(body: Input) {
	try {
		const state = stores.sourceOrganizationStore.read();
		if (body.action === "source-folders") return json({ folders: folderLabels(state) });
		const folder = state.folders.find(f => f.id === body.folderId);
		if (!folder) return error("Folder not found. Choose another session folder.", 409);
		const current = defaults(folder);
		if (body.action === "folder-sources") {
			const { unavailable } = await inspectSources(current.sources, current.sources);
			return json({ ...current, unavailable });
		}
		if (body.action !== "save-folder-sources") return error("Unknown operation.");
		if (current.revision !== body.revision) return stale();
		if (!isLessonSources(body.sources)) return unavailable();
		// Editing another default must not discard a disconnected drive.
		// Only previously saved entries may stay while inaccessible.
		const checked = await inspectSources(body.sources, current.sources, true);
		if (checked.rejected.length) return invalidSources(checked.rejected);
		const sources = checked.sources;
		// Never overwrite concurrent moves, new sessions or changes to defaults.
		const latest = stores.sourceOrganizationStore.read();
		const target = latest.folders.find(f => f.id === folder.id);
		if (!target || defaults(target).revision !== current.revision) return stale();
		if (sources.length) target.defaultSources = sources;
		else delete target.defaultSources;
		stores.sourceOrganizationStore.write(latest);
		return json({ ...defaults(target), unavailable: checked.unavailable });
	} catch (e) {
		if (e instanceof DriveDiscoveryError) return error(e.message, 503);
		return error(body.action === "save-folder-sources"
			? "Could not save folder defaults. Check desktop storage and try again."
			: "Could not load folders and sources. Check the desktop app and try again.", 500);
	}
}

/** Both transports take the same snapshot. No await between checking a
 * folder, creating the session and placing it in the current organization.
 * The tutor settles whatever the learner left open (core/session-filing.ts):
 * the name unless they typed one, the folder unless they chose one. */
export async function createWithSources(title: string, kind: "practice" | undefined, body: Input, named = false) {
	try {
		const state = body.folderId == null ? undefined : stores.sourceOrganizationStore.read();
		const folder = state?.folders.find(f => f.id === body.folderId);
		if (state && !folder) return error("Folder not found. Choose another session folder.", 409);
		if (folder && body.sources !== undefined && body.sourceRevision !== defaults(folder).revision) return stale();
		const raw = body.sources === undefined ? folder?.defaultSources ?? [] : body.sources;
		if (!isLessonSources(raw)) return unavailable();
		const checked = await inspectSources(raw, folder?.defaultSources ?? []);
		if (checked.rejected.length) return invalidSources(checked.rejected);
		const sources = checked.sources;
		const latest = folder && stores.sourceOrganizationStore.read();
		const target = latest?.folders.find(f => f.id === folder?.id);
		if (folder && (!target || defaults(target).revision !== defaults(folder).revision)) return stale();
		const date = body.targetDate;
		if (date !== undefined && (kind || !validTarget(date) || date <= studyDate(Date.now())))
			return error("Choose a target date after today or leave it blank.");
		const chat = stores.chatStore.createChat(title, kind, undefined, sources, date,
			[...(named ? [] : ["name" as const]), ...(folder ? [] : ["folder" as const])]);
		if (latest && target) {
			latest.placements[chat.id] = { folderId: target.id };
			try { stores.sourceOrganizationStore.write(latest); }
			catch {
				stores.chatStore.deleteChat(chat.id);
				return error("Could not save this session in the selected folder.", 409);
			}
		}
		return { ...chat, skippedSources: checked.unavailable.length ? checked.unavailable : undefined };
	} catch (e) {
		if (e instanceof DriveDiscoveryError) return error(e.message, 503);
		return error("Could not create the session. Check desktop storage and try again.", 500);
	}
}

export async function browseSources(body: Input) {
	try {
		const drives = await localDrives();
		const policy = await sourcePolicy(drives);
		const resolve = resolver(drives, policy);
		if (body.path == null) {
			const roots = policy.restricted ? policy.folders : [os.homedir(), ...drives];
			const entries = await Promise.all(roots.map(async root => {
				try {
					const file = await bounded(resolve(root));
					await bounded(fs.promises.access(file, fs.constants.R_OK));
					return { path: file, directory: true };
				} catch { return null; }
			}));
			return json({ entries: entries.filter(Boolean) });
		}
		if (typeof body.path !== "string") return error("Choose a folder.");
		const dir = await bounded(resolve(body.path));
		const offset = body.offset ?? 0;
		if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) return error("Invalid offset.");
		const rows = await bounded(fs.promises.readdir(/* turbopackIgnore: true */ dir, { withFileTypes: true }));
		rows.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
		const next = offset + 150;
		const entries = await Promise.all(rows.slice(offset, next).map(async row => {
			try {
				const file = path.join(/* turbopackIgnore: true */ dir, row.name);
				const real = await bounded(resolve(file));
				const stat = row.isSymbolicLink() ? await bounded(fs.promises.stat(/* turbopackIgnore: true */ real)) : row;
				if (stat.isDirectory() || stat.isFile()) return { path: file, directory: stat.isDirectory() };
			} catch { /* Skip protected and unavailable entries. */ }
			return null;
		}));
		return json({ entries: entries.filter(Boolean), next: next < rows.length ? next : undefined });
	} catch (e) {
		if (e instanceof DriveDiscoveryError) return error(e.message, 503);
		return error("Cannot list this folder. Check access on the host computer.", 403);
	}
}

export async function uploadSource(req: Request) {
	try {
		const drives = await localDrives();
		const data = await bounded(fs.promises.realpath(/* turbopackIgnore: true */ PATHS.data));
		if (!localPath(data) || !onLocalDrive(data, drives)) return unavailable();
		const uploads = path.join(/* turbopackIgnore: true */ data, "lesson-uploads");
		const dir = path.join(/* turbopackIgnore: true */ uploads, randomUUID());
		try {
			if (path.relative(sourcePathResolver(await sourcePolicy(drives))(dir), dir)) throw new Error();
		} catch {
			void req.body?.cancel().catch(() => undefined);
			return error("Copy blocked. Check the desktop file access settings for " + uploads, 409);
		}
		const form = await readBoundedFormData(req, MAX_IMPORT_BODY_BYTES, req.signal);
		const file = form.get("file");
		if (!file || typeof file === "string" || !file.size || file.size > MAX_IMPORT_BYTES)
			return error("Choose a nonempty file up to 25 MiB.");
		if (!IMPORT_EXTENSIONS.test(file.name) && !/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(file.name))
			return error("Choose a PDF, text document, or supported image.");
		const name = file.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(-160);
		const target = path.join(/* turbopackIgnore: true */ dir, name);
		if (!localPath(target) || /^\.env(\.|$)/i.test(name)) return error("Unsupported filename. Choose another document.");
		if (path.dirname(target) !== dir || path.relative(sourcePathResolver(await sourcePolicy(drives))(target), target) !== "") return unavailable();
		const bytes = new Uint8Array(await file.arrayBuffer());
		await fs.promises.mkdir(dir, { recursive: true });
		await fs.promises.writeFile(target, bytes, { flag: "wx", mode: 0o600 });
		return json({ path: target, directory: false });
	} catch (e) {
		if (e instanceof DriveDiscoveryError) return error(e.message, 503);
		return e instanceof FormBodyLimitError ? error("Choose a file up to 25 MiB.", 413)
			: error("Could not copy the file. Check file access and disk space on the host computer.", 409);
	}
}
