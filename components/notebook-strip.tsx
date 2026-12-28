"use client";
/**
 * The notebook pages (or pictures of a large sheet) an answer carried (iPad companion):
 * a row of small previews under the answered card; a click opens one full size.
 */

import { useState } from "react";
import { notebookAttachmentName, validNotebookAttachments, type NotebookAttachment } from "@/src/core";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";

/** "Notebook page 2", or "Notebook page 2 · picture 1 of 3" for one picture of a large sheet. */
function title(a: NotebookAttachment): string {
	return `Notebook ${notebookAttachmentName(a)}`;
}

function fileUrl(chatId: string, a: NotebookAttachment): string {
	return `/api/companion/file?chatId=${encodeURIComponent(chatId)}&file=${encodeURIComponent(a.file)}`;
}

export function NotebookStrip({
	chatId,
	notebook,
	noVision,
	kept,
}: {
	chatId?: string;
	notebook: unknown;
	noVision?: boolean;
	/** The question was set aside, so its pages wait for its answer. */
	kept?: boolean;
}) {
	const attachments = validNotebookAttachments(notebook);
	const [open, setOpen] = useState<NotebookAttachment | null>(null);
	if (!chatId || attachments.length === 0) return null;
	return (
		<div data-testid="notebook-strip" className="my-2 flex flex-col gap-1.5">
			<div className="flex flex-wrap gap-2">
				{attachments.map((a) => (
					<button
						key={a.file}
						type="button"
						onClick={() => setOpen(a)}
						title={`${title(a)}${a.kind === "photo" ? " (photo)" : ""}`}
						className="overflow-hidden rounded-md border border-border bg-white transition-colors hover:border-muted-foreground/50"
					>
						{/* eslint-disable-next-line @next/next/no-img-element -- local API image, no optimizer */}
						<img src={fileUrl(chatId, a)} alt={title(a)} className="h-20 w-auto max-w-40 object-contain" />
					</button>
				))}
			</div>
			<p className="text-xs text-muted-foreground/70">
				{noVision && !kept
					? "Notebook pages attached, but the current model can't read images, so they weren't sent."
					: `${attachments.length} notebook ${attachments.some((a) => a.picture || a.part) ? "picture" : "page"}${attachments.length === 1 ? "" : "s"} ${kept ? "kept with this question" : "sent with this answer"}`}
			</p>
			{open && <PageViewer chatId={chatId} page={open} onClose={() => setOpen(null)} />}
		</div>
	);
}

function PageViewer({ chatId, page, onClose }: { chatId: string; page: NotebookAttachment; onClose: () => void }) {
	const dismiss = useBackdropDismiss(onClose);
	return (
		<div
			{...dismiss}
			role="dialog"
			aria-label={title(page)}
			tabIndex={-1}
			onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
		>
			{/* eslint-disable-next-line @next/next/no-img-element -- local API image, no optimizer */}
			<img
				src={fileUrl(chatId, page)}
				alt={title(page)}
				className="max-h-[90vh] max-w-[90vw] rounded-md bg-white object-contain shadow-xl"
			/>
		</div>
	);
}
