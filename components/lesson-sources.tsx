"use client";

import { useEffect, useRef, useState } from "react";
import { FolderIcon, FileIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useServerEvent, useServerResync } from "./server-events";
import { HostDialog } from "./host-dialog";
import type { LessonSource } from "@/src/core";
import type { SessionSources } from "./start-session";

interface Defaults { sources: LessonSource[]; revision: string; unavailable?: string[] }
type Folder = { id: string; path: string };

async function request<T>(body: object): Promise<T> {
	const res = await fetch("/api/lesson-sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
	const result = await res.json().catch(() => null);
	if (!result) throw new Error("Could not load sources. Check the desktop app.");
	if (!res.ok) throw new Error(result.error ?? "Could not load sources.");
	return result;
}

const button = "rounded-lg border px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50";
const backdrop = { className: "fixed inset-0 flex items-center justify-center bg-background/80 backdrop-blur-sm" };
const frame = <div className="mx-4 max-h-[85vh] w-full max-w-lg overflow-auto rounded-2xl border bg-card p-5 text-sm shadow-xl" />;

export function SourceList({ items, change, unavailable }: { unavailable?: string[]; items: LessonSource[]; change?: (next: LessonSource[]) => void }) {
	return <ul className="my-3 max-h-[35vh] divide-y overflow-auto">
		{items.map(item => {
			const Icon = item.directory ? FolderIcon : FileIcon;
			const name = item.path.split(/[\\/]/).pop() || item.path;
			return <li key={item.path} className="flex items-center gap-2 py-2">
				<Icon className="size-4 shrink-0 text-muted-foreground" />
				<div className="min-w-0 flex-1"><p className="wrap-anywhere font-medium">{name}</p>
					<p className="wrap-anywhere text-xs text-muted-foreground">{item.path}</p>
					{unavailable?.includes(item.path) && <p className="text-xs text-destructive">Unavailable on this computer</p>}</div>
				{change && <button type="button" className="rounded-md p-2 hover:bg-accent" aria-label={"Remove " + name}
					onClick={() => change(items.filter(other => other !== item))}><XIcon className="size-4" /></button>}
			</li>;
		})}
	</ul>;
}

export function AttachedSources({ items }: { items: LessonSource[] }) {
	const [open, setOpen] = useState(false);
	return <>
		<button type="button" className={"lh-no-drag flex shrink-0 items-center gap-1 " + button} onClick={() => setOpen(true)} aria-label="Session sources">
			<PaperclipIcon className="size-3.5" />{items.length}
		</button>
		<HostDialog open={open} aria-label="Session sources" onClose={() => setOpen(false)} backdropProps={backdrop} frame={frame}>
			<h2 className="font-semibold">Session sources</h2>
			<SourceList items={items} />
			<button className={button} type="button" onClick={() => setOpen(false)}>Done</button>
		</HostDialog>
	</>;
}

export function SourceEditor({ items, change, unavailable }: { unavailable?: string[]; items: LessonSource[]; change: (next: LessonSource[]) => void }) {
	const input = useRef<HTMLInputElement>(null);
	const [notice, setNotice] = useState("");
	const add = (more: LessonSource[]) => {
		const next = Array.from(new Map([...items, ...more].map(item => [item.path, item])).values());
		if (!more.length) { setNotice("Open the desktop app to choose local files."); return; }
		if (next.length > 64) { setNotice("Choose up to 64 sources."); return; }
		setNotice("");
		change(next);
	};
	return <>
		<SourceList items={items} change={change} unavailable={unavailable} />
		<input hidden type="file" multiple ref={input} onChange={event => {
			if (!event.target.files?.length) return;
			const paths = Array.from(event.target.files).map(f => window.lh?.getPathForFile?.(f));
			event.target.value = "";
			add(paths.flatMap(path => path ? [{ path, directory: false }] : []));
		}} />
		{typeof window !== "undefined" && window.lh?.remoteFiles ?
			<p className="text-xs text-muted-foreground">Choose files and folders on the MacBook or add documents from the iPhone or iPad app.</p> :
			<div className="flex gap-2">
			<button type="button" className={button} onClick={() => input.current?.click()}>Add files</button>
			<button type="button" className={button} onClick={async () => {
				try {
					if (!window.lh?.chooseAttachmentFolder) throw new Error();
					const path = await window.lh.chooseAttachmentFolder();
					if (path) add([{ path, directory: true }]);
				} catch { setNotice("Choose a folder in the desktop app."); }
			}}>Add folder</button>
		</div>}
		{notice && <p role="alert">{notice}</p>}
	</>;
}

export function DefaultSources({ folder, close }: { folder: Folder; close: () => void }) {
	const [value, setValue] = useState<Defaults>();
	const [reload, retry] = useState(0);
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);
	useEffect(() => {
		let live = true;
		void request<Defaults>({ action: "folder-sources", folderId: folder.id }).then(result => {
			if (live) setValue(result);
		}, e => { if (live) setError(e.message); });
		return () => { live = false; };
	}, [folder.id, reload]);
	return <HostDialog open aria-label="Default sources" backdropProps={backdrop} frame={frame}
		onClose={() => { if (saving) return "blocked"; close(); return "closed"; }}>
		<h2 className="wrap-anywhere font-semibold">Default sources · {folder.path}</h2>
		<p className="mt-1 text-muted-foreground">New lessons and practice sessions in this folder start with these files and folders.</p>
		<fieldset disabled={saving}>
			{value ? <SourceEditor unavailable={value.unavailable} items={value.sources} change={sources => setValue({ ...value, sources })} /> : !error && <p>Loading…</p>}
			{error && <p role="alert" className="mt-3 text-destructive">{error}{" "}
				<button type="button" className="underline" onClick={() => {
					setError(""); setValue(undefined); retry(n => n + 1);
				}}>Reload defaults</button>
			</p>}
			<div className="mt-5 flex justify-end gap-2">
				<button type="button" className={button} onClick={close}>Cancel</button>
				<button type="button" disabled={!value} className="rounded-lg bg-primary px-4 py-2 text-primary-foreground" onClick={async () => {
					setError("");
					setSaving(true);
					try { await request({ action: "save-folder-sources", folderId: folder.id, ...value }); close(); }
					catch (e) { setError((e as Error).message); setSaving(false); }
				}}>Save defaults</button>
			</div>
		</fieldset>
	</HostDialog>;
}

export function useSessionSources(initialFolder = "", shortcut = "") {
	const [folderId, select] = useState(initialFolder);
	const route = JSON.stringify([initialFolder, shortcut]);
	const [previousRoute, setPreviousRoute] = useState(route);
	const [folders, setFolders] = useState<Folder[]>([]);
	const [folderVersion, refreshFolders] = useState(0);
	const [listError, setListError] = useState(false);
	const refreshList = () => refreshFolders(v => v + 1);
	useServerEvent("sources-changed", refreshList);
	useServerResync(refreshList);
	const [draft, setDraft] = useState<Defaults>();
	const [error, setError] = useState("");
	const [reload, retry] = useState(0);
	const [open, setOpen] = useState(false);
	// A sidebar shortcut can change the folder on the same draft route.
	// Reset only the attachment selection, preserving the typed draft and picks.
	if (previousRoute !== route) {
		setPreviousRoute(route);
		if (shortcut || initialFolder !== folderId) {
			retry(n => n + 1);
			select(initialFolder);
			setDraft(undefined);
			setError("");
		}
	}
	useEffect(() => {
		let live = true;
		void request<{ folders: Folder[] }>({ action: "source-folders" }).then(result => {
			if (live) { setFolders(result.folders); setListError(false); }
		}, () => { if (live) setListError(true); });
		return () => { live = false; };
	}, [folderVersion]);
	useEffect(() => {
		if (!folderId) return;
		let live = true;
		void request<Defaults>({ action: "folder-sources", folderId }).then(result => {
			if (live) setDraft({ ...result, sources: result.sources.filter(s => !result.unavailable?.includes(s.path)) });
		}, e => { if (live) setError(e.message); });
		return () => { live = false; };
	}, [folderId, reload]);
	function reloadSources() {
		setError("");
		setDraft(undefined);
		retry(n => n + 1);
	}
	const ready = !folderId || !!draft;
	const items = draft?.sources ?? [];
	const payload: SessionSources = folderId ? { folderId, sourceRevision: draft?.revision, sources: items }
		: items.length ? { sources: items } : {};
	const skipped = draft?.unavailable?.length;
	const controls = <div className="pointer-events-auto mb-2 flex flex-wrap items-center justify-center gap-2 text-xs">
		<select className="max-w-[50%] truncate rounded-lg border bg-card px-2 py-1.5" aria-label="Session folder"
			value={folderId} onChange={e => { setError(""); setDraft(undefined); select(e.target.value); }}>
			<option value="">Automatic folder</option>
			{folderId && !folders.some(f => f.id === folderId) && <option value={folderId}>Selected folder</option>}
			{folders.map(f => <option key={f.id} value={f.id}>{f.path}</option>)}
		</select>
		<button className={"flex items-center gap-1 " + button} type="button" disabled={!ready} onClick={() => setOpen(true)}>
			<PaperclipIcon className="size-3.5" />{ready ? "Session sources (" + items.length + ")" : error ? "Sources unavailable" : "Loading sources…"}
		</button>
		{folderId && !error && <button type="button" className="underline" onClick={reloadSources}>Reload defaults</button>}
		<HostDialog open={open} aria-label="Session sources" onClose={() => setOpen(false)} backdropProps={backdrop} frame={frame}>
			<h2 className="font-semibold">Session sources</h2>
			<p className="mt-1 text-muted-foreground">Changes here apply only to this session. Choosing another folder replaces this list.</p>
			<SourceEditor unavailable={draft?.unavailable} items={items} change={sources => setDraft({ ...draft, sources, revision: draft?.revision ?? "" })} />
			<div className="mt-4 flex justify-end"><button type="button" className={button} onClick={() => setOpen(false)}>Done</button></div>
		</HostDialog>
	</div>;
	/** What needs the learner. It shows even while the controls are folded away. */
	const notices = (listError || error || !!skipped) && <div className="pointer-events-auto mx-auto mb-2 flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-lg bg-card px-3 py-1.5 text-xs">
		{listError && <button type="button" className="underline" onClick={refreshList}>Retry loading folders</button>}
		{error && <><p role="alert" className="text-destructive">{error}</p><button type="button" className="underline" onClick={reloadSources}>{folderId ? "Reload defaults" : "Retry"}</button></>}
		{!!skipped && <details className="w-full text-center text-muted-foreground">
			<summary className="cursor-pointer">Skipping {skipped} unavailable {skipped === 1 ? "default" : "defaults"} for this session</summary>
			<ul className="max-h-24 overflow-auto">{draft.unavailable!.map(p => <li className="wrap-anywhere" key={p}>{p}</li>)}</ul>
		</details>}
	</div>;
	const summary = [folderId && (folders.find(f => f.id === folderId)?.path ?? "Selected folder"),
		!ready ? error ? "Sources unavailable" : "Loading sources…" : items.length && `${items.length} ${items.length === 1 ? "source" : "sources"}`].filter(Boolean) as string[];
	return { ready, payload, controls, notices, summary };
}
