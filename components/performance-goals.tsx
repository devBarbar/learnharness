"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Target, X } from "lucide-react";
import type { GoalView, GoalsResponse, LessonSource } from "@/src/core";
import { SourceEditor, SourceList } from "./lesson-sources";

const field = "block w-full mt-1 rounded-lg border bg-background px-3 py-2";
const button = "rounded-xl border px-3 py-2 font-medium hover:bg-accent disabled:opacity-50";
const primary = "rounded-xl bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50";
type Save = (data: Record<string, unknown>) => Promise<boolean>;

export function PerformanceGoals({ disabled, onSetup, sidebar }: { disabled: boolean; sidebar?: boolean; onSetup?: () => void }) {
	const modal = useRef<HTMLDialogElement>(null);
	const router = useRouter();
	const lock = useRef(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [data, setData] = useState<GoalsResponse>();
	const [newSources, setNewSources] = useState<LessonSource[]>([]);
	const [selected, select] = useState("");
	const goal = data?.goals.find(g => g.id === selected);
	async function request(change?: Record<string, unknown>) {
		if (lock.current) return false;
		if (change?.op === "start" && onSetup) {
			modal.current?.close();
			onSetup();
			return false;
		}
		lock.current = true;
		setBusy(true);
		setError("");
		try {
			const res = await fetch("/api/performance-goals", change ? {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...change, id: selected, revision: data?.revision }),
			} : { cache: "no-store" });
			const next = await res.json();
			if (!res.ok) throw Error(next.error || "Couldn’t save. Refresh your goals.");
			setData(next);
			if (change?.op === "create") setNewSources([]);
			if (change) select(next.selected ?? "");
			if (next.chatId) {
				modal.current?.close();
				router.push("/chat/" + next.chatId);
			}
			return true;
		} catch (e) {
			setError(e instanceof Error ? e.message : "Couldn’t load your goals.");
			return false;
		} finally { lock.current = false; setBusy(false); }
	}
	return <>
		<button type="button" aria-haspopup="dialog" className={sidebar
			? "col-span-full flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			: "flex items-center gap-2 rounded-full border bg-card px-3 py-2 text-xs font-medium shadow-sm hover:bg-accent"}
			disabled={disabled} onClick={() => { modal.current?.showModal(); void request(); }}>
			<Target className={sidebar ? "size-3 shrink-0" : "size-4"} aria-hidden /> Performance goals
		</button>
		<dialog ref={modal} aria-label="Performance goals" className="m-auto max-h-[85dvh] w-[52rem] max-w-[94vw] rounded-3xl border bg-background text-sm text-foreground shadow-xl backdrop:bg-black/35">
			<div className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background px-6 py-4">
				<h2 className="mr-auto text-lg font-semibold">Performance goals</h2>
				<button disabled={busy} onClick={() => void request()}>{busy ? "Updating…" : "Refresh"}</button>
				<button aria-label="Close" onClick={() => modal.current?.close()}><X className="size-5" /></button>
			</div>
			{error && <p role="alert" className="px-6 pt-4 text-destructive">{error}</p>}
			{data && <fieldset disabled={busy} className="grid min-w-0 gap-6 p-6 sm:grid-cols-[14rem_minmax(0,1fr)]">
				<nav className="space-y-2" aria-label="Your goals">
					<button className={button} onClick={() => select("")}>+ New goal</button>
					{data.goals.map(g => <button key={g.id} aria-pressed={selected === g.id} onClick={() => { setNewSources([]); select(g.id); }}
						className="block w-full rounded-xl border p-3 text-left break-words hover:bg-accent aria-pressed:border-primary">
						{g.task}<span className="mt-1 block text-xs text-muted-foreground">{g.next}</span>
					</button>)}
				</nav>
				{goal ? <GoalDetail key={goal.id} goal={goal} save={request} close={() => modal.current?.close()} /> :
					<form className="space-y-4" onSubmit={e => {
						e.preventDefault();
						const fields = Object.fromEntries(new FormData(e.currentTarget));
						void request({ ...fields, days: Number(fields.days), sources: newSources, op: "create" });
					}}>
						<h3 className="text-lg font-semibold">What do you want to do on your own?</h3>
						<label className="block">Whole task<textarea className={field} name="task" required maxLength={500} placeholder="Evaluate a research paper’s causal claim" /></label>
						<label className="block">Conditions<input className={field} name="conditions" required maxLength={500} placeholder="Paper available, no hints" /></label>
						<label className="block">Success criteria<textarea className={field} name="criteria" required maxLength={500} placeholder="Cite the design and justify my verdict" /></label>
						<label className="block">Retry after how many days?<input className={field} name="days" required type="number" min={1} max={365} defaultValue={7} /></label>
						<fieldset className="min-w-0">
							<legend className="font-medium">Default sources</legend>
							<p className="text-xs text-muted-foreground">{sourceHint}</p>
							<SourceEditor items={newSources} change={setNewSources} />
						</fieldset>
						<button className={primary}>Save goal</button>
					</form>}
			</fieldset>}
		</dialog>
	</>;
}

const sourceHint = "New attempts, coaching, and drills use these files and folders. Existing sessions keep their sources.";

function GoalDetail({ goal, save, close }: { goal: GoalView; save: Save; close: () => void }) {
	const [editing, setEditing] = useState<{ goal: GoalView; sources: LessonSource[] }>();
	// A refresh can replace the defaults from another device. Discard the old draft with them.
	const draft = editing?.goal === goal ? editing.sources : undefined;
	const setDraft = (sources?: LessonSource[]) => setEditing(sources && { goal, sources });
	const [strategy, setStrategy] = useState("");
	const [focus, setFocus] = useState("");
	const start = (kind: string) => void save({ op: "start", kind, strategy: kind === "attempt" ? strategy : "", focus: kind === "attempt" ? "" : focus });
	return <section className="min-w-0 space-y-4 break-words">
		<h3 className="text-lg font-semibold">{goal.task}</h3>
		<p><strong>Conditions</strong> · {goal.conditions}</p>
		<p><strong>Success criteria</strong> · {goal.criteria}</p>
		<div className="rounded-xl border p-3">
			<div className="flex items-center justify-between gap-2">
				<h4 className="font-medium">Default sources · {goal.sources?.length ?? 0}</h4>
				{!draft && <button className={button} onClick={() => setDraft(goal.sources ?? [])}>Edit sources</button>}
			</div>
			<p className="mt-1 text-xs text-muted-foreground">{sourceHint}</p>
			{!!goal.unavailable?.length && <p className="mt-1 text-xs text-destructive">Unavailable sources will be skipped until they reconnect.</p>}
			{draft ? <>
				<SourceEditor items={draft} change={setDraft} unavailable={goal.unavailable} />
				<div className="mt-3 flex justify-end gap-2">
					<button className={button} onClick={() => setDraft(undefined)}>Cancel</button>
					<button className={primary} onClick={async () => {
						if (await save({ op: "sources", sources: draft })) setDraft(undefined);
					}}>Save defaults</button>
				</div>
			</> : !!goal.sources?.length && <SourceList items={goal.sources} unavailable={goal.unavailable} />}
		</div>
		<fieldset disabled={!!draft} className="min-w-0 space-y-4 disabled:opacity-50">
		<div className="space-y-3 rounded-xl bg-muted p-4">
			<p className="font-semibold">{goal.next}</p>
			<p>Retry after {goal.days} days{goal.dueDate && " · Due " + goal.dueDate}</p>
			<label className="block">Strategy for a new attempt (optional)<input className={field} maxLength={100} value={strategy} onChange={e => setStrategy(e.target.value)} placeholder="e.g. Draw a diagram" /></label>
			{goal.pending ? <div className="flex flex-wrap gap-3">
				<Link onClick={close} className="underline" href={"/chat/" + goal.pending}>Resume whole task</Link>
				<button onClick={() => {
					if (confirm("Unlink this unfinished task? The chat stays in the library and earns no credit.")) void save({ op: "skip", chatId: goal.pending });
				}}>Skip task</button></div> :
				<button className={primary} onClick={() => start("attempt")}>{goal.attempts.length ? "Try a fresh task" : "Try the whole task"}</button>}
			<p className="text-xs">Send the prepared draft to begin. Try without hints first. Only the first problem counts. Asking a side question counts as help.</p>
		</div>
		<details>
			<summary className="cursor-pointer font-medium">Log real-world work</summary>
			<form className="mt-3 space-y-3" onSubmit={async e => {
				e.preventDefault();
				const form = e.currentTarget;
				if (await save({ ...Object.fromEntries(new FormData(form)), strategy, op: "log" })) form.reset();
			}}>
				<label className="block">Evidence<textarea name="evidence" required maxLength={3000} className={field} placeholder="What did you do? Include a test result, reviewer feedback or what broke down." /></label>
				<select aria-label="Reported outcome" required name="result" defaultValue="" className={field}>
					<option value="" disabled>How did it go?</option><option value="independent">Met criteria unaided</option>
					<option value="assisted">Needed help</option><option value="missed">Missed criteria</option>
				</select>
				<button className={button}>Save self-report</button>
			</form>
		</details>
		<label className="block">Step to work on<input className={field} value={focus} maxLength={500} onChange={e => setFocus(e.target.value)} placeholder="Or use my latest difficulty" /></label>
		<div className="flex flex-wrap gap-2"><button className={button} onClick={() => start("coach")}>Get coaching</button>
			<button className={button} onClick={() => start("drill")}>Drill this step</button></div>
		<p className="text-xs text-muted-foreground">Coaching and drills share your latest relevant evidence with the tutor when you send the draft.</p>
		{goal.comparison.length > 0 && <div className="space-y-2 border-t pt-4">
			<h4 className="font-semibold">Compare strategies</h4>
			<p className="text-xs">Compare similar tasks and delays. Only timed intervals between tutor assessments count toward delayed results.</p>
			{goal.comparison.map(c => <p key={c.source+c.strategy}>{c.strategy} · {c.source}<br />{c.independent}/{c.count} independent{c.source === "Tutor" && <> · {c.retained}/{c.delayed} independent after delay</>}</p>)}
		</div>}
		{goal.attempts.map(a => <div key={a.id} className="border-t pt-3">
			<p className="text-xs text-muted-foreground">{new Date(a.at).toLocaleString()} · {a.chatId ? "Tutor" : "Self-report"}{a.gapHours != null && " · " + a.gapHours + "h since previous attempt"}</p>
			<p className="font-medium">{a.result}{a.strategy && " · " + a.strategy}</p>
			<p>{a.evidence}</p>{a.chatId && <Link onClick={close} className="underline" href={"/chat/" + a.chatId}>Open session</Link>}
		</div>)}
		{goal.sessions.map(s => <Link onClick={close} className="block underline" key={s.chatId} href={"/chat/" + s.chatId}>{s.kind === "coach" ? "Coaching" : "Drill"} · {s.focus || new Date(s.at).toLocaleString()}</Link>)}
		<button className="text-destructive" onClick={() => {
			if (confirm("Delete this goal and its self-reports on all devices? Linked chats and their context stay in the library.")) void save({ op: "remove" });
		}}>Delete goal</button>
		</fieldset>
	</section>;
}
