"use client";

import { useRef, useState } from "react";
import { EditSessionTarget, KeepReviewing } from "./session-target";
import { checkOf, startNext } from "./start-next";
import { LearningEfficiency } from "./learning-efficiency";
import { ChartNoAxesColumn, X } from "lucide-react";
import { setAsideNote, type SessionProgress } from "@/src/core";

function gapText(minutes: number) {
	if (minutes < 60) return minutes + " min";
	if (minutes < 1440) return Math.floor(minutes / 60) + " h";
	return Math.floor(minutes / 1440) + " d";
}

function SessionResults({ session, saved, start, starting }: { session: SessionProgress; saved: (updated: SessionProgress) => void; start?: () => void; starting: boolean }) {
	const { next, topics, open } = session;
	return <div className="space-y-3 break-words">
		{session.targetDate && <p className="font-medium">Target · {new Date(session.targetDate + "T12:00:00").toLocaleDateString(undefined, { dateStyle: "long" })}</p>}
		{session.finalWindow && <p className="text-xs text-muted-foreground">Final checks open {new Date(session.finalWindow).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>}
		{session.targetReached ? <div><p>Your target date has passed, so no more checks are planned.</p><KeepReviewing session={session} saved={saved} /></div> : next ? <div className="rounded-xl bg-muted p-3">
			<p className="font-semibold">{next.label} · {next.ready ? "Ready" : new Date(next.due).toLocaleString()}</p>
			<p>{next.title}</p>
			{next.reason && <p className="mt-1 text-xs text-muted-foreground">{next.reason}</p>}
			{next.ready && (session.paused ? <p className="mt-1 text-xs text-muted-foreground">Paused in Continue learning. Resume above to take scheduled checks.</p>
				: open === "failed" ? <p className="mt-1">Your last answer is still waiting for feedback. Get that first.</p>
				: open === "check" ? <p className="mt-1">This session has a check open. Answer it first.</p>
				: !start ? <p className="mt-1 text-xs">Continue in the session first.</p> : <>
					{open === "question" && <p className="mt-1">{setAsideNote}</p>}
					<button type="button" disabled={starting} className="mt-2 rounded-lg bg-primary px-3 py-2 text-primary-foreground hover:opacity-90 disabled:opacity-50" onClick={start}>{starting ? "Opening…" : "Take the check"}</button>
				</>)}
		</div> : <p>{topics.length ? "Finish any pending feedback or keep practising with your tutor." : "Describe your goal and agree on a plan with your tutor. Your starting check comes next."}</p>}
		<p>{session.delayed ? <><strong>{session.independent} of {session.delayed}</strong> delayed {session.delayed === 1 ? "check" : "checks"} solved independently</> : "No scored checks after a gap of 24 hours yet."}</p>
		{session.rated > 0 && <p>Mean confidence {session.confidence}% · Mean credit {session.score}% · Rated checks {session.rated}</p>}
		{session.efficiency && <section className="border-t pt-2">
			<h3 className="mb-1 font-semibold">Learning efficiency</h3>
			<LearningEfficiency value={session.efficiency} />
		</section>}
		{topics.map(topic => <details key={topic.id} className="border-t pt-2" open={topics.length === 1}>
			<summary className="cursor-pointer font-medium">{topic.title}
				<span className="block text-xs font-normal text-muted-foreground">{topic.checks} lesson {topic.checks === 1 ? "check" : "checks"}{topic.latest && " · Latest grade " + topic.latest} · {topic.attempts.length} additional {topic.attempts.length === 1 ? "attempt" : "attempts"}</span>
			</summary>
			{topic.attempts.map(a => <div key={a.id} className="my-3 border-l-2 border-primary/40 pl-3">
				<div className="font-medium">{a.kind} · {a.result}{a.score != null && " · " + a.score + "% credit"}</div>
				{a.change != null && <div>{a.change > 0 ? "+" : ""}{a.change} {Math.abs(a.change) === 1 ? "point" : "points"} from starting score</div>}
				<p className="text-xs text-muted-foreground">{new Date(a.at).toLocaleString()}
					{a.gap != null && " · " + gapText(a.gap) + " since prior check"}
					{a.elapsed != null && " · Day " + a.elapsed + " after application"}
					{a.confidence != null && " · " + a.confidence + "% confident"}</p>
				{a.question && <p className="mt-1 text-sm">{a.question}</p>}
			</div>)}
		</details>)}
	</div>;
}

export const progressGuidance = "After coaching, try a fresh problem. Your results set the next gap. With a target date, the final check falls on the day before. Scores are tutor estimates. Change requires a starting check before practice and fresh attempts without recorded help. Other study may affect results.";

export function SessionEvidenceButton({ chatId, unsent }: { chatId: string;
	/** What is typed into this open question. Left out while no check can start. */
	unsent?: (question?: string) => string | undefined }) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [session, setSession] = useState<SessionProgress>();
	const [failed, setFailed] = useState(false);
	const [error, setError] = useState("");
	const [starting, setStarting] = useState(false);
	const sequence = useRef(0);
	async function open() {
		const id = ++sequence.current;
		if (!dialog.current?.open) dialog.current?.showModal();
		setFailed(false);
		setSession(undefined);
		setError("");
		await load(id);
	}
	async function load(id = ++sequence.current) {
		try {
			const res = await fetch("/api/study?session=" + encodeURIComponent(chatId), { cache: "no-store" });
			if (!res.ok) throw Error();
			const current: SessionProgress = await res.json();
			if (current.id !== chatId) throw Error();
			if (id === sequence.current) setSession(current);
		} catch { if (id === sequence.current) setFailed(true); }
	}
	// The running turn announces itself, so the lesson behind picks it up.
	async function start(current: SessionProgress) {
		if (starting) return;
		setStarting(true);
		setError("");
		try {
			const step = checkOf(current);
			await startNext(step, unsent!(step.question));
			dialog.current?.close();
		} catch (e) {
			setError((e as Error).message);
			void load();
		} finally { setStarting(false); }
	}
	const saved = (updated: SessionProgress) => setSession(current => current === session ? updated : current);
	return <>
		<button type="button" aria-label="Session progress" title="Session progress" onClick={open}
			className="lh-no-drag flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-xs hover:bg-accent">
			<ChartNoAxesColumn className="size-4" /><span className="hidden lg:inline">Progress</span>
		</button>
		<dialog ref={dialog} aria-label="Session progress" className="lh-no-drag m-auto max-h-[85dvh] w-[34rem] max-w-[94vw] rounded-2xl bg-background p-5 text-sm text-foreground shadow-xl backdrop:bg-black/35">
			<div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Session progress</h2>
				<button aria-label="Close" className="rounded-full p-2 hover:bg-muted" onClick={() => dialog.current?.close()}><X className="size-4" /></button>
			</div>
			{failed ? <button onClick={open}>Couldn’t load progress. Retry</button> : !session ? <p>Reading saved checks…</p> :
				<><p className="mb-4 text-muted-foreground">{progressGuidance}</p><EditSessionTarget key={session.targetDate ?? ""} session={session} saved={saved} />{error && <p role="alert" className="mb-3 text-destructive">{error}</p>}<SessionResults session={session} saved={saved} starting={starting} start={unsent && (() => start(session))} /></>}
		</dialog>
	</>;
}
