"use client";

import { useState } from "react";
import { studyDate, type LearningProof } from "@/src/core";
import { dateText } from "./dates";

const quiet = "text-sm text-muted-foreground";
const field = "mt-1 block w-full rounded-lg border bg-background px-3 py-2 font-ui text-sm";
const button = "rounded-lg border px-3 py-2 font-ui text-sm hover:bg-accent disabled:opacity-50";
type Topic = LearningProof["topics"][number];

const inset = 6, width = 364, x = (score: number) => inset + score / 100 * (width - 2 * inset);

/** The first try as a ring, the latest later check as a dot, green when it was solved alone. */
function Pair({ topic: { title, session, first, later } }: { topic: Topic }) {
	const days = later && (later.days === 1 ? "1 day" : later.days + " days") + " later";
	return <li className="border-t py-2.5 first:border-t-0">
		<div className="flex items-baseline gap-3">
			<span className="min-w-0 flex-1 break-words">{title}</span>
			<span className="shrink-0 tabular-nums">{later ? `${first.score}% → ${later.score}%` : `${first.score}%`}</span>
		</div>
		<svg width={width} height="16" viewBox={`0 0 ${width} 16`} className="my-0.5 block max-w-full" aria-hidden="true">
			<line x1={inset} x2={width - inset} y1="8" y2="8" stroke="var(--sky-hair)" />
			{later && <line x1={x(first.score)} x2={x(later.score)} y1="8" y2="8" strokeWidth="2" stroke={later.alone ? "var(--sky-confirmed)" : "var(--sky-ink)"} />}
			<circle cx={x(first.score)} cy="8" r="4.2" fill="var(--background)" stroke="var(--sky-hollow)" strokeWidth="1.6" />
			{later && <circle cx={x(later.score)} cy="8" r="5" fill={later.alone ? "var(--sky-confirmed)" : "var(--sky-ink)"} stroke="var(--background)" strokeWidth="1.5" />}
		</svg>
		<p className={quiet + " break-words"}>{[session, later ? days : "No later check yet", later?.alone && "solved alone"].filter(Boolean).join(" · ")}</p>
	</li>;
}

function Topics({ topics }: { topics: Topic[] }) {
	const [all, setAll] = useState(false);
	// Until there is a pair, the first tries alone show what is still to come.
	const pairs = topics.filter(t => t.later), shown = all ? topics : (pairs.length ? pairs : topics).slice(0, 6);
	if (!topics.length) return null;
	return <div className="mt-3">
		<div className={quiet + " flex flex-wrap items-center gap-x-4 gap-y-1"} aria-hidden="true">
			<span className="flex items-center gap-1.5"><svg width="11" height="11" viewBox="-5.5 -5.5 11 11"><circle r="4.2" fill="none" stroke="var(--sky-hollow)" strokeWidth="1.6" /></svg>First try</span>
			<span className="flex items-center gap-1.5"><svg width="11" height="11" viewBox="-5.5 -5.5 11 11"><circle r="4.8" fill="var(--sky-ink)" /></svg>A day or more later</span>
			<span className="flex items-center gap-1.5"><svg width="11" height="11" viewBox="-5.5 -5.5 11 11"><circle r="4.8" fill="var(--sky-confirmed)" /></svg>Solved alone</span>
		</div>
		<ul className="mt-1">{shown.map(topic => <Pair key={topic.id} topic={topic} />)}</ul>
		{topics.length > shown.length && <button type="button" className={button + " mt-1"} onClick={() => setAll(true)}>Show all {topics.length} topics</button>}
	</div>;
}

async function change(body: object) {
	const response = await fetch("/api/learning", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
	if (!response?.ok) throw new Error((await response?.json().catch(() => undefined))?.error ?? "Couldn’t save. Try again.");
}

function Results({ results, refresh }: { results: LearningProof["results"]; refresh: () => void }) {
	const [adding, setAdding] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState("");
	async function save(body: object) {
		setSaving(true);
		setError("");
		try { await change(body); setAdding(false); refresh(); }
		catch (e) { setError((e as Error).message); }
		finally { setSaving(false); }
	}
	function submit(form: HTMLFormElement) {
		const value = (name: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!.value.trim();
		const percent = value("percent"), passed = value("passed");
		void save({ action: "add-result", name: value("name"), date: value("date"), ...(percent && { percent: Number(percent) }), ...(passed && { passed: passed === "yes" }) });
	}
	return <div className="mt-4">
		<h4 className="font-semibold">Real results</h4>
		<p className={quiet + " text-pretty"}>An exam or mock that someone else graded is the best test of all this.</p>
		{!!results.length && <ul className="mt-1">{results.map(r => <li key={r.id} className="flex items-center gap-3 border-t py-2.5 first:border-t-0">
			<span className="min-w-0 flex-1 break-words">{r.name}<span className={quiet + " block"}>{dateText(new Date(r.date + "T12:00:00"), { dateStyle: "medium" })}</span></span>
			<span className="shrink-0 tabular-nums">{[r.percent !== undefined && r.percent + "%", r.passed !== undefined && (r.passed ? "Passed" : "Not passed")].filter(Boolean).join(", ")}</span>
			<button type="button" disabled={saving} className={quiet + " underline"} aria-label={"Remove " + r.name}
				onClick={() => { if (confirm(`Remove “${r.name}”?`)) void save({ action: "remove-result", id: r.id }); }}>Remove</button>
		</li>)}</ul>}
		{adding ? <form className="mt-2 space-y-3 rounded-lg border p-3.5" onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
			<label className="block text-sm">Name<input name="name" required maxLength={120} autoFocus className={field} placeholder="Mock exam 1" /></label>
			<div className="grid grid-cols-2 gap-3">
				<label className="block text-sm">Date<input name="date" type="date" required defaultValue={studyDate(Date.now())} className={field} /></label>
				<label className="block text-sm">Score in %<input name="percent" type="number" min="0" max="100" step="any" className={field} /></label>
			</div>
			<label className="block text-sm">Passed?<select name="passed" className={field} defaultValue=""><option value="">Not graded that way</option><option value="yes">Passed</option><option value="no">Not passed</option></select></label>
			<div className="flex gap-2">
				<button type="submit" disabled={saving} className="rounded-lg bg-primary px-3 py-2 font-ui text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">{saving ? "Saving…" : "Save"}</button>
				<button type="button" disabled={saving} className={button} onClick={() => { setAdding(false); setError(""); }}>Cancel</button>
			</div>
		</form> : <button type="button" className={button + " mt-2"} onClick={() => setAdding(true)}>Add a result</button>}
		{error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
	</div>;
}

/** The answer to “Is it working?” The server writes the verdict, so every device says the same. */
export function LearningProofView({ proof, refresh }: { proof: LearningProof; refresh: () => void }) {
	return <>
		<Topics topics={proof.topics} />
		<dl className="mt-3">
			{/* Two sessions can share a name. */}
			{proof.facts.map(({ label, value, note }, i) => <div key={i} className="flex items-baseline gap-3 border-t py-2.5">
				<dt className="min-w-0 flex-1 break-words">{label}{note && <span className={quiet + " block text-pretty"}>{note}</span>}</dt>
				<dd className="shrink-0 tabular-nums">{value}</dd>
			</div>)}
		</dl>
		<Results results={proof.results} refresh={refresh} />
		<details className="mt-3">
			<summary className="cursor-pointer text-sm">How this is measured</summary>
			<p className={quiet + " mt-1 text-pretty"}>{proof.method}</p>
		</details>
	</>;
}
