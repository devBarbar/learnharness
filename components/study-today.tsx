"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChartNoAxesColumn } from "lucide-react";
import type { StudyReport } from "@/src/core";
import { homeButton } from "./practice-menu";
import type { ProgressReport } from "./progress/progress-rail";
import { ProgressView, useTrail } from "./progress/progress-view";

type Picked = Pick<StudyReport["concepts"][number], "id" | "name" | "statement">;

type Prepare = (picks: Picked[], prompt: string) => void;

/** Fills the topic field with practice on these ideas. */
export function preparePractice(report: StudyReport, ids: string[], prepare: Prepare) {
	const picks = report.concepts.filter(c => ids.includes(c.id));
	prepare(picks.map(({ id, name, statement }) => ({ id, name, statement })),
		picks.length === 1 ? "Give me a fresh problem. " + picks[0]!.next :
		"Give me cumulative practice across these ideas. Mix related methods without naming them. Start with a gap in my previous work.");
}

export function ProgressButton({ prepare, disabled, onSetup }: { prepare: Prepare; disabled: boolean; onSetup?: () => void }) {
	const request = useRef(0);
	const modal = useRef<HTMLDialogElement>(null);
	const [shown, show] = useState(false);
	const [report, setReport] = useState<ProgressReport>();
	const [failed, setFailed] = useState(false);
	const trail = useTrail();
	// Escape steps out of a close-up before it closes the view. The dialog's
	// own cancel event cannot do this: Chrome lets a page refuse it only once
	// between two clicks.
	const step = useEffectEvent((e: KeyboardEvent) => { if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented && trail.back()) e.preventDefault(); });
	useEffect(() => {
		if (!shown) return;
		const keys = (e: KeyboardEvent) => step(e);
		document.addEventListener("keydown", keys);
		return () => document.removeEventListener("keydown", keys);
	}, [shown]);
	async function load(keep = false) {
		const id = ++request.current;
		setFailed(false);
		if (!keep) setReport(undefined);
		try {
			const res = await fetch("/api/study", { cache: "no-store" });
			if (!res.ok) throw Error();
			const result = await res.json();
			if (id === request.current) setReport(result);
		} catch { if (id === request.current) setFailed(true); }
	}
	function open() {
		trail.jump([]);
		show(true);
		if (!modal.current?.open) modal.current?.showModal();
		void load();
	}
	function practice(ids: string[]) {
		if (!report) return;
		preparePractice(report, ids, prepare);
		modal.current?.close();
	}
	return <>
		<button type="button" onClick={open} className={homeButton}>
			<ChartNoAxesColumn className="size-3.5" aria-hidden /> Progress
		</button>
		<dialog ref={modal} aria-label="Progress" onClose={() => show(false)}
			className="lh-progress-dialog lh-no-drag m-0 h-dvh max-h-none w-screen max-w-none bg-background p-0 text-foreground">
			{shown && <ProgressView report={report} failed={failed} retry={() => load()} trail={trail} practice={practice} disabled={disabled} close={() => modal.current?.close()}
				refresh={() => load(true)} onSetup={onSetup && (() => { modal.current?.close(); onSetup(); })} />}
		</dialog>
	</>;
}
