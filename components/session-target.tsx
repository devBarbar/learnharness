"use client";

import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { studyDate, type SessionProgress } from "@/src/core";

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

export function EditSessionTarget({ session, saved }: { session: SessionProgress; saved: (updated: SessionProgress) => void }) {
	const [date, setDate] = useState(session.targetDate ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	async function save() {
		setSaving(true);
		setError("");
		try {
			const res = await fetch("/api/study", {
				method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id: session.id, targetDate: date || null, previous: session.targetDate ?? null }),
			});
			const updated = await res.json();
			if (!res.ok) setError(updated.error ?? "Couldn’t save. Please retry.");
			else saved(updated);
		} catch { setError("Couldn’t save. Please retry."); }
		finally { setSaving(false); }
	}
	return <div className="mb-4 border-b pb-3">
		<SessionTarget value={date} change={v => { setError(""); setDate(v); }} disabled={saving} />
		{date !== (session.targetDate ?? "") && <button type="button" disabled={saving}
			className="rounded-lg bg-primary px-3 py-1.5 text-primary-foreground" onClick={save}>
			{saving ? "Saving…" : date ? "Update schedule" : "Remove deadline"}
		</button>}
		{error && <p role="alert">{error}</p>}
	</div>;
}
