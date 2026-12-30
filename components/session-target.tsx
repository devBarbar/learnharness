"use client";

import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { TeachingStyles, teachingLabels as labels } from "./teaching-styles";
import { LearningEfficiency } from "./learning-efficiency";
import { studyDate, type SessionProgress, type TeachingMode } from "@/src/core";

export function SessionTarget({ value, change, disabled }: {
	value: string; change: (date: string) => void; disabled?: boolean;
}) {
	const tomorrow = new Date();
	tomorrow.setDate(tomorrow.getDate() + 1);
	return <div className="pointer-events-auto mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
		<label className="flex items-center gap-2 font-medium">
			<CalendarDays className="size-4 text-muted-foreground" />
			Target date
			<input type="date" disabled={disabled} min={studyDate(tomorrow.getTime())} value={value}
				className="rounded-lg border bg-background px-2 py-1.5 tabular-nums"
				onChange={event => change(event.target.value)} />
		</label>
		{value ? <button type="button" className="underline underline-offset-2" disabled={disabled} onClick={() => change("")}>Clear date</button>
			: <span className="text-muted-foreground">No deadline</span>}
	</div>;
}

function TeachingExperiment({ report, choose, disabled }: {
	report: SessionProgress["teaching"]; choose: (mode: TeachingMode) => void; disabled: boolean;
}) {
	return <fieldset className="mt-4 min-w-0 border-t pt-2">
		<legend className="pr-2 font-semibold">Teaching experiment</legend>
		<TeachingStyles mode={report.mode} />
		<div className="grid grid-cols-2 gap-1.5">
			{(Object.keys(labels) as TeachingMode[]).map(mode => <button key={mode} disabled={disabled} type="button" aria-pressed={mode === report.mode}
				onClick={() => { if (mode !== report.mode) choose(mode); }}
				className="rounded-lg border px-2 py-2 text-xs font-medium hover:bg-muted aria-pressed:bg-primary aria-pressed:text-primary-foreground disabled:opacity-60">
				{labels[mode]}
			</button>)}
		</div>
		{(report.mode === "compare" || report.trials.length > 0) && <div className="mt-3 space-y-2 text-xs">
			<p className="font-medium">Solved independently after 24+ hours</p>
			{report.rows.map(r => <div key={r.method} className="space-y-1 rounded-lg bg-muted p-2">
				<div className="flex flex-wrap justify-between gap-1">
					<strong>{labels[r.method]}</strong><span className="tabular-nums">{r.scored ? r.solved + " of " + r.scored : "No results yet"} · {r.total - r.scored} untested</span>
				</div>
				{r.scored > 0 && r.efficiency && <LearningEfficiency value={r.efficiency} compact />}
			</div>)}
			<p className="text-muted-foreground">Only the first eligible delayed check per topic counts. Assignments show what the tutor was asked to try. Topic difficulty, starting scores and delays may differ.</p>
			{report.trials.length > 0 && <details>
				<summary className="cursor-pointer font-medium">Compare topics</summary>
				{report.trials.map(t => <div className="mt-2 border-l-2 pl-2" key={t.id}>
					<strong>{t.title}</strong> · {labels[t.method]}<br />
					Started at {t.baseline}% · {t.result ? t.result.score + "% after " + t.result.hours + " h" +
						(t.result.independent ? " · Solved" : " · Needs work") : "No delayed result"}
				</div>)}
			</details>}
		</div>}
	</fieldset>;
}

async function put(session: SessionProgress, change: object): Promise<SessionProgress> {
	const res = await fetch("/api/study", {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: session.id, ...change }),
	}).catch(() => null);
	const updated = await res?.json().catch(() => null);
	if (!res?.ok || updated?.id !== session.id) throw new Error(updated?.error ?? "Couldn’t save. Please retry.");
	return updated;
}

/** For a session whose target date has passed. Without a date its checks go on. */
export function KeepReviewing({ session, saved }: { session: SessionProgress; saved: (updated: SessionProgress) => void }) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	return <>
		<button type="button" disabled={saving} className="mt-2 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50" onClick={async () => {
			setSaving(true);
			setError("");
			try { saved(await put(session, { targetDate: null, previous: session.targetDate ?? null })); }
			catch (e) { setError((e as Error).message); }
			finally { setSaving(false); }
		}}>{saving ? "Saving…" : "Keep reviewing without a date"}</button>
		{error && <p role="alert" className="mt-1 text-sm text-destructive">{error}</p>}
	</>;
}

export function EditSessionTarget({ session, saved }: { session: SessionProgress; saved: (updated: SessionProgress) => void }) {
	const [date, setDate] = useState(session.targetDate ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	async function save(mode?: TeachingMode) {
		if (saving) return;
		setSaving(true);
		setError("");
		try {
			const updated = await put(session, mode ? { action: "set-teaching", mode, revision: session.teaching.revision }
				: { targetDate: date || null, previous: session.targetDate ?? null });
			if (mode && updated.teaching?.mode !== mode) throw new Error("Couldn’t save. Please retry.");
			setDate(updated.targetDate ?? "");
			saved(updated);
		} catch (e) { setError((e as Error).message); }
		finally { setSaving(false); }
	}
	async function togglePaused() {
		if (saving) return;
		setSaving(true);
		setError("");
		try {
			const nextPaused = !session.paused;
			const updated = await put(session, { action: "set-paused", paused: nextPaused });
			if (Boolean(updated.paused) !== nextPaused) throw new Error("Couldn’t save. Please retry.");
			saved(updated);
		} catch (e) { setError((e as Error).message); }
		finally { setSaving(false); }
	}
	return <div className="mb-4 border-b pb-3">
		<SessionTarget value={date} change={v => { setError(""); setDate(v); }} disabled={saving} />
		{date !== (session.targetDate ?? "") && <button type="button" disabled={saving}
			className="rounded-lg bg-primary px-3 py-1.5 text-primary-foreground" onClick={() => save()}>
			{saving ? "Saving…" : date ? "Update schedule" : "Remove deadline"}
		</button>}
		<div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
			<span className="text-muted-foreground">
				{session.paused ? "Paused in Continue learning" : "Included in Continue learning"}
			</span>
			<button type="button" disabled={saving} onClick={() => void togglePaused()}
				className="rounded-lg border px-2.5 py-1 font-medium hover:bg-muted disabled:opacity-60">
				{session.paused ? "Resume in Next" : "Pause in Next"}
			</button>
		</div>
		{session.teaching && <TeachingExperiment report={session.teaching} choose={save} disabled={saving || date !== (session.targetDate ?? "")} />}
		{saving && <p role="status">Saving…</p>}
		{error && <p role="alert">{error}</p>}
	</div>;
}
