"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import type { ReasoningStatus, StudyReport } from "@/src/core";
import { MenuShell } from "./menu-shell";
import { cardsPath } from "./next-steps";
import { usePlugins } from "./plugins";
import { dateText } from "./progress/dates";
import { startNext } from "./start-next";

const read = (url: string) => fetch(url, { cache: "no-store" }).then(res => { if (!res.ok) throw Error(); return res.json(); });

/** Every way to practise, also when the card above shows something else. */
export function PracticeMenu({ disabled, draft, onSetup, practice, mixed }: {
	disabled?: boolean;
	/** Prepared practice would replace what is typed or picked. */
	draft: boolean;
	onSetup?: () => void; practice: () => void; mixed: (report: StudyReport) => void;
}) {
	const router = useRouter();
	const root = useRef<HTMLDivElement>(null);
	const { snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	const [report, setReport] = useState<StudyReport | null>();
	const [review, setReview] = useState<ReasoningStatus | null>();
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState("");
	useEffect(() => {
		if (!open) return;
		let live = true;
		setReport(undefined); setReview(undefined); setError("");
		void read("/api/study").then(r => { if (live) setReport(r); }, () => { if (live) setReport(null); });
		void read("/api/spaced-reasoning").then(r => { if (live) setReview(r); }, () => { if (live) setReview(null); });
		const outside = (e: PointerEvent) => {
			const target = e.target as Element;
			if (!target.closest?.("[data-lh-menu]") && !root.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", outside);
		return () => { live = false; document.removeEventListener("pointerdown", outside); };
	}, [open]);

	async function startReview() {
		if (starting) return;
		if (onSetup) { setOpen(false); return onSetup(); }
		setStarting(true);
		setError("");
		try { router.push("/chat/" + await startNext({ kind: "review" })); }
		catch (e) { setError((e as Error).message); setStarting(false); }
	}

	const wait = (value: unknown) => value === undefined ? "Checking…" : "Couldn’t check. Open the menu again.";
	const cards = snapshot.plugins.find(p => p.info.id === "flashcards")?.phase;
	const items: { name: string; about: string; off?: string | false; run: () => void }[] = [
		{ name: "Practice", about: "Name a topic or bring your own problem", run: () => { setOpen(false); practice(); } },
		{ name: "Mixed practice", about: "Problems across your lessons", run: () => { setOpen(false); mixed(report!); },
			off: draft ? "Finish or clear the current draft and selection first" : !report ? wait(report) : report.mix.length < 2 && "Needs at least two saved ideas" },
		{ name: "Review cards", about: "Short answers from memory", run: () => router.push(cardsPath),
			off: cards !== "active" && (snapshot.loading || cards === "loading" ? "Checking…" : "Turn on Flashcards in Settings, under Plugins") },
		{ name: "Reasoning review", about: starting ? "Opening…" : review?.resume ? "Continue the one you started" : "Connect ideas from earlier lessons", run: startReview,
			off: !review ? wait(review) : !review.token && (review.nextDate ? "Next on " + dateText(new Date(review.nextDate + "T12:00:00"), { day: "numeric", month: "long" }) : "Available after lessons with reasoning chains") },
	];
	return <div ref={root}>
		<button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(v => !v)} className={homeButton}>
			More ways to practise <ChevronDown className="size-3.5" aria-hidden />
		</button>
		{open && <MenuShell anchorRef={root} testid="practice-menu" menuLabel="More ways to practise" preferredSide="up" align="left" fitViewport
			onClose={() => { setOpen(false); return "closed"; }}
			menuClass="flex w-72 flex-col gap-0.5 rounded-xl border bg-card p-1.5 font-ui text-sm shadow-xl">
			{items.map(({ name, about, off, run }) => <button key={name} type="button" role="menuitem" disabled={!!off || starting} onClick={run}
				className="rounded-lg px-2.5 py-1.5 text-left disabled:text-muted-foreground">
				{name}<span className="block text-xs text-muted-foreground">{off || about}</span>
			</button>)}
			{error && <p role="alert" className="px-2.5 py-1.5 text-xs text-destructive">{error}</p>}
		</MenuShell>}
	</div>;
}

export const homeButton = "flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 font-ui text-xs font-medium transition-colors enabled:hover:bg-accent disabled:opacity-50";
