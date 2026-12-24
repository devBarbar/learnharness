"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, FolderIcon, InboxIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { folderTint } from "@/components/sidebar-folders";
import type { folderLabels, LessonSource } from "@/src/core";
import { cn } from "@/lib/utils";

type Location = { title: string; lessonSources?: LessonSource[]; folders: ReturnType<typeof folderLabels> | null; folderId: string | null };

/** Read only the active chat and organization, even with the sidebar closed.
 * Filing can change the title, the folder and the files at once. */
export function SessionLocation({ id, onTitle, onSources, onClose }: {
	id: string; onTitle?: (title: string) => void; onSources?: (sources?: LessonSource[]) => void; onClose?: () => void;
}) {
	const [location, setLocation] = useState<Location>();
	const [open, setOpen] = useState(!!onClose);
	const [search, setSearch] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [readFailed, setReadFailed] = useState(false);
	const request = useRef<AbortController | null>(null);
	const read = useCallback(async () => {
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		try {
			const res = await fetch(`/api/chats/${encodeURIComponent(id)}?view=organization`, { cache: "no-store", signal: controller.signal });
			if (!res.ok) throw Error();
			const data: Location = await res.json();
			if (controller.signal.aborted) return;
			setReadFailed(false);
			setLocation(data);
			onTitle?.(data.title);
			onSources?.(data.lessonSources);
		} catch {
			if (!controller.signal.aborted) setReadFailed(true);
		}
	}, [id, onTitle, onSources]);
	useEffect(() => {
		void read();
		return () => request.current?.abort();
	}, [read]);
	useServerEvent("chats-changed", read);
	useServerEvent("sources-changed", read);
	useServerResync(read);

	const current = location?.folders?.find(f => f.id === location.folderId);
	const close = () => {
		setSearch("");
		setError("");
		setOpen(false);
		onClose?.();
	};
	const move = async (parentId: string | null) => {
		if (saving) return;
		setSaving(true);
		try {
			const res = await fetch("/api/graph/sources", {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "move", kind: "source", id, parentId }),
			});
			if (!res.ok) throw Error();
			close();
		} catch {
			setError("Could not move this session. Check the destination and try again.");
		} finally {
			setSaving(false);
			void read();
		}
	};
	const label = current?.path ?? "Move to folder";
	const matches = location?.folders?.filter(f => f.path.toLowerCase().includes(search.trim().toLowerCase()))
		.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })) ?? [];
	return <>
		{!onClose && <button type="button" aria-haspopup="dialog" aria-label={current ? "Move to folder, currently " + label : label}
			title={current ? label + " · Move to folder" : label}
			className="lh-no-drag ml-1 flex min-w-8 max-w-[25%] items-center gap-1.5 rounded-lg border border-border/70 px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent"
			onClick={() => { setOpen(true); void read(); }}>
			<FolderIcon aria-hidden className={cn("size-3.5 shrink-0", current && folderTint[current.accent])} />
			<span className="truncate">{label}</span>
			<ChevronDownIcon aria-hidden className="size-3 shrink-0 max-lg:hidden" />
		</button>}
		<HostDialog open={open} aria-label="Move to folder" onClose={() => {
			if (saving) return "blocked";
			close(); return "closed";
		}} backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 backdrop-blur-sm" }}
			frame={<div className="mx-4 w-full max-w-sm rounded-2xl border bg-card p-4 text-card-foreground shadow-xl" />}>
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="font-semibold">Move to folder</h2>
					<p className="truncate text-sm text-muted-foreground">{location?.title}</p>
				</div>
				<button type="button" aria-label="Cancel" disabled={saving} onClick={close} className="rounded-lg p-2 hover:bg-accent focus-visible:bg-accent"><XIcon className="size-4" /></button>
			</div>
			{error && <p role="alert" className="mt-3 text-sm text-error">{error}</p>}
			{readFailed ? <p role="alert" className="mt-3 text-sm text-error">Could not refresh this session.{" "}
				<button type="button" className="underline" onClick={() => void read()}>Retry</button>
			</p> : !location ? <p className="mt-3 text-sm">Loading folders…</p> : !location.folders ?
				<p role="alert" className="mt-3 text-sm">Folders are unavailable.</p> : <>
				<input type="search" aria-label="Find a folder" placeholder="Find a folder" value={search}
					onChange={e => setSearch(e.target.value)} className="mt-4 w-full rounded-lg border bg-background px-3 py-2 text-sm focus-visible:border-foreground/50" />
				<div className="mt-2 max-h-[50vh] overflow-y-auto">
					{[null, ...matches].map(folder => {
						const selected = (folder?.id ?? null) === location.folderId;
						return <button key={folder?.id ?? "unfiled"} type="button" disabled={saving || selected}
							aria-current={selected} onClick={() => void move(folder?.id ?? null)}
							className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm enabled:hover:bg-accent focus-visible:bg-accent aria-current:bg-muted">
							{folder ? <FolderIcon aria-hidden className={cn("size-4 shrink-0", folderTint[folder.accent])} /> :
								<InboxIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
							<span className="min-w-0 flex-1 wrap-anywhere">{folder?.path ?? "Unfiled"}</span>
							{selected && <CheckIcon aria-hidden className="size-4 shrink-0" />}
						</button>;
					})}
					{!matches.length && <p className="px-3 py-2 text-sm text-muted-foreground">
						{location.folders.length ? "No matching folders." : "Use Add folder in the sidebar to create your first folder."}
					</p>}
				</div>
			</>}
		</HostDialog>
	</>;
}
