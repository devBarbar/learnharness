"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { BookOpenCheck, X } from "lucide-react";
import type { StudyReport, RetentionReport } from "@/src/core";
import { PerformanceGoals } from "./performance-goals";
import { Retention } from "./retention";

type Picked = Pick<StudyReport["concepts"][number], "id" | "name" | "statement">;

export function StudyToday({ prepare, disabled, onSetup }: { onSetup?: () => void; prepare: (picks: Picked[], prompt: string) => void; disabled: boolean }) {
	const request = useRef(0);
	const modal = useRef<HTMLDialogElement>(null);
	const [report, setReport] = useState<StudyReport & { retention?: RetentionReport }>();
	const [query, setQuery] = useState("");
	const [selected, select] = useState("");
	const [failed, setFailed] = useState(false);
	const [missesOnly, setMissesOnly] = useState(false);
	const featured = report?.concepts.find(c => c.priority > 1);
	const current = report?.concepts.find(c => c.id === selected);
	const history = report?.timeline.filter(h => (!selected || h.concepts.includes(selected)) &&
		(!missesOnly || (h.confidence ?? 0) >= 90 && h.correct === false)) ?? [];
	async function open() {
		const id = ++request.current;
		if (!modal.current?.open) modal.current?.showModal();
		select("");
		setQuery("");
		setMissesOnly(false);
		setFailed(false);
		setReport(undefined);
		try {
			const res = await fetch("/api/study", { cache: "no-store" });
			if (!res.ok) throw Error();
			const result = await res.json();
			if (id === request.current) setReport(result);
		} catch { if (id === request.current) setFailed(true); }
	}
	function practice(ids: string[]) {
		if (!report) return;
		const picks = report.concepts.filter(c => ids.includes(c.id));
		prepare(picks.map(({ id, name, statement }) => ({ id, name, statement })),
			picks.length === 1 ? "Give me a fresh problem. " + picks[0]!.next :
			"Give me cumulative practice across these ideas. Mix related methods without naming them. Start with a gap in my previous work.");
		modal.current?.close();
	}
	const action = "rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50";
	return <>
		<button onClick={open} className="flex items-center gap-2 rounded-full border bg-card px-3 py-2 text-xs font-medium shadow-sm hover:bg-accent">
			<BookOpenCheck className="size-4" /> Today & progress
		</button>
		<dialog ref={modal} aria-label="Today and progress" className="m-auto max-h-[85dvh] w-[52rem] max-w-[94vw] rounded-3xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/35">
			<div className="sticky top-0 flex items-center justify-between border-b bg-background px-6 py-4">
				<h2 className="text-xl font-semibold">Today</h2>
				<PerformanceGoals disabled={disabled} onSetup={onSetup ? () => { modal.current?.close(); onSetup(); } : undefined} />
				<button aria-label="Close" onClick={() => modal.current?.close()} className="rounded-full p-2 hover:bg-muted"><X className="size-4" /></button>
			</div>
			{failed ? <button className="p-6" onClick={open}>Couldn’t load your history. Retry</button> : !report ? <p className="p-6">Reading your saved work…</p> :
			<div className="grid gap-5 p-6 sm:grid-cols-[14rem_1fr]">
				<div className="min-w-0">
					<input type="search" aria-label="Find a concept" placeholder="Find a concept" className="mb-2 w-full rounded-lg border px-3 py-2 text-sm" value={query} onChange={e => setQuery(e.target.value)} />
					<div className="max-h-[38vh] overflow-auto sm:max-h-[54vh]">
						{[{ id: "", name: "All attempts" }, ...report.concepts.filter(c => (c.name + " " + c.statement).toLowerCase().includes(query.toLowerCase()))].map(c =>
							<button key={c.id} aria-pressed={selected === c.id} className="block w-full rounded-lg px-3 py-2 text-left text-sm break-words hover:bg-muted aria-pressed:bg-accent" onClick={() => { select(c.id); setMissesOnly(false); }}>{c.name}</button>)}
					</div>
				</div>
				<section className="min-w-0 space-y-4 text-sm">
					{current ? <>
						<h3 className="text-lg font-semibold">{current.name}</h3>
						<p>{current.statement}</p>
						<ul className="space-y-2">{current.dimensions.map(d => <li key={d}>{d}</li>)}</ul>
						<p>{current.next}</p>
						<button className={action} disabled={disabled} onClick={() => practice([current.id])}>Prepare practice</button>
						{current.sources.map((s, i) => <Link key={s} href={"/chat/" + s} className="ml-3 underline">{report.titles[s] || "Lesson " + (i + 1)}</Link>)}
					</> : <>
						{report.retention && <Retention report={report.retention} titles={report.titles} />}
						<h3 className="text-lg font-semibold">{featured?.name ?? "Practice across lessons"}</h3>
						<p>{featured?.next ?? "Choose a concept or mix material from your lessons."}</p>
						{featured && <button className={action + " mr-2"} disabled={disabled} onClick={() => practice([featured.id])}>Practice this concept</button>}
						{report.mix.length > 1 && <button className={action} disabled={disabled} onClick={() => practice(report.mix)}>Prepare mixed practice</button>}
						<p>{report.misses} missed out of {report.confident} answers at 90–100% confidence.</p>
					</>}
					{disabled && <p className="text-muted-foreground">Finish or clear the current draft and selection to prepare practice.</p>}
					<label className="flex items-center gap-2"><input type="checkbox" checked={missesOnly} onChange={e => setMissesOnly(e.target.checked)} /> Confident misses only</label>
					{!history.length && <p className="text-muted-foreground">No matching attempts yet.</p>}
					{history.map((h, i) => <Link href={"/chat/" + h.chatId} key={i} className="block border-t pt-3 hover:underline">
						<span className="text-xs text-muted-foreground">{new Date(h.at).toLocaleDateString()} · {h.label}{h.confidence != null && " · " + h.confidence + "%"}</span>
						<p className="mt-1 break-words">{h.detail}</p>
					</Link>)}
				</section>
			</div>}
		</dialog>
	</>;
}
