"use client";

import { useEffect, useState, type ComponentProps } from "react";
import type { ExtraProps } from "streamdown";
import { DownloadIcon, XIcon } from "lucide-react";
import { HostDialog } from "./host-dialog";
import { Button } from "./ui/button";

interface PaperPage {
	title: string;
	format: "pdf" | "html" | "xml";
	text: string;
	label?: string;
	page: number;
	pages: number;
}

export function PaperCitation({ href, children }: ComponentProps<"a"> & ExtraProps) {
	const [source, setSource] = useState("");
	if (!href || !/^\/api\/research\/[\w-]+\/papers\/[\w-]+\?(v|draft)=\d+&page=[1-9]\d*$/.test(href)) {
		return <span>{children}</span>;
	}
	return <>
		<a href={href} className="text-primary underline underline-offset-2" aria-haspopup="dialog"
			onClick={event => { event.preventDefault(); setSource(href); }}>{children}</a>
		{source && <HostDialog open aria-label="Saved paper" onClose={() => setSource("")}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/50 p-4" }}
			frame={<section className="lh-no-drag flex max-h-[88dvh] w-full max-w-3xl flex-col rounded-xl border bg-card font-ui text-sm shadow-xl" />}>
			<div className="flex items-center justify-between border-b px-5 py-3">
				<h2 className="font-medium">Saved paper</h2>
				<Button size="icon-sm" variant="ghost" aria-label="Close paper" onClick={() => setSource("")}><XIcon /></Button>
			</div>
			<Passage key={source} source={source} move={setSource} />
		</HostDialog>}
	</>;
}

function Passage({ source, move }: { source: string; move: (source: string) => void }) {
	const [page, setPage] = useState<PaperPage>();
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		void fetch(source + "&view=text", { signal: controller.signal, cache: "no-store" }).then(async response => {
			const result = await response.json();
			if (!response.ok) throw new Error(result.error);
			setPage(result);
		}).catch(e => {
			if (!controller.signal.aborted) setError(e.message || "Couldn’t open this passage.");
		});
		return () => controller.abort();
	}, [source]);

	if (error) return <p role="alert" className="p-5 text-destructive">{error}</p>;
	if (!page) return <p role="status" className="p-5">Opening passage…</p>;
	const go = (number: number) => move(source.replace(/page=\d+$/, "page=" + number));
	return <>
		<div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
			<Button size="sm" variant="outline" disabled={page.page <= 1} onClick={() => go(page.page - 1)}>Previous</Button>
			<span>{page.format === "pdf" ? "Page" : "Section"} {page.page} of {page.pages}</span>
			<Button size="sm" variant="outline" disabled={page.page >= page.pages} onClick={() => go(page.page + 1)}>Next</Button>
			{page.format === "pdf" && <a className="ml-auto flex items-center gap-2 underline" href={source} download="paper.pdf">
				<DownloadIcon className="size-4" /> Download PDF
			</a>}
		</div>
		<div className="min-h-0 overflow-y-auto overscroll-contain p-6 [overflow-wrap:anywhere]">
			<h3 className="mb-3 text-lg font-medium">{page.title}</h3>
			{page.label && <p className="mb-2 text-muted-foreground">{page.label}</p>}
			<p className="whitespace-pre-wrap text-base leading-relaxed">{page.text}</p>
		</div>
	</>;
}
