"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { EditSessionTarget } from "./session-target";
import { ChartNoAxesColumn, X } from "lucide-react";
import type { CardProgress, SessionProgress } from "@/src/core";

export type ProgressData = { sessions?: SessionProgress[]; cards?: CardProgress };

function gapText(minutes: number) {
	if (minutes < 60) return minutes + " min";
	if (minutes < 1440) return Math.floor(minutes / 60) + " h";
	return Math.floor(minutes / 1440) + " d";
}

function SessionResults({ session, start }: { session: SessionProgress; start?: () => void }) {
	const { next, topics } = session;
	return <div className="space-y-3 break-words">
		{session.targetDate && <p className="font-medium">Target · {new Date(session.targetDate + "T12:00:00").toLocaleDateString(undefined, { dateStyle: "long" })}</p>}
		{session.finalWindow && <p className="text-xs text-muted-foreground">Final checks open {new Date(session.finalWindow).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>}
		{session.targetReached ? <p>Target date reached. Edit it in Session progress to resume checks.</p> : next ? <div className="rounded-xl bg-muted p-3">
			<p className="font-semibold">{next.label} · {next.ready ? "Ready" : new Date(next.due).toLocaleString()}</p>
			<p>{next.title}</p>
			{next.reason && <p className="mt-1 text-xs text-muted-foreground">{next.reason}</p>}
			{start && next.ready && <button className="mt-2 rounded-lg bg-primary px-3 py-2 text-primary-foreground" onClick={start}>Take check without hints</button>}
			{!start && next.ready && <p className="mt-1 text-xs">Continue in the session. Finish any open question first.</p>}
		</div> : <p>{topics.length ? "Finish any pending feedback or keep practising with your tutor." : "Describe your goal and agree on a plan with your tutor. Your starting check comes next."}</p>}
		<p>{session.delayed ? <><strong>{session.independent} of {session.delayed}</strong> delayed {session.delayed === 1 ? "check" : "checks"} solved independently</> : "No scored checks after a gap of 24 hours yet."}</p>
		{session.rated > 0 && <p>Mean confidence {session.confidence}% · Mean credit {session.score}% · Rated checks {session.rated}</p>}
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

const guidance = "After coaching, try a fresh problem. Your results set the next gap. With a target date, the final check falls on the day before. Scores are tutor estimates. Change requires a starting check before practice and fresh attempts without recorded help. Other study may affect results.";

export function LearningEvidence({ data }: { data: ProgressData }) {
	return <section className="space-y-3">
		<h3 className="text-lg font-semibold">Flashcards</h3>
		{data.cards ? <p>{data.cards.reviews} {data.cards.reviews === 1 ? "review" : "reviews"} in 14 days · {data.cards.rated} of {data.cards.active} active {data.cards.active === 1 ? "card" : "cards"} rated · {data.cards.again} last rated Again</p>
			: <p className="text-muted-foreground">Card results unavailable. Check the Flashcards plugin in Settings.</p>}
		<h3 className="text-lg font-semibold">Session progress</h3>
		<p className="text-xs text-muted-foreground">{guidance}</p>
		{!data.sessions?.length && <p>Start a teaching session with a goal to see your work here.</p>}
		{data.sessions?.map(session => <details key={session.id} className="rounded-xl border p-3">
			<summary className="cursor-pointer break-words font-medium">{session.title}
				<span className="block text-xs text-muted-foreground">{session.next?.ready && session.next.followUp ? session.next.label + " ready" :
					session.delayed ? session.independent + " of " + session.delayed + " independent after a delay" : "View checks"}</span>
			</summary>
			<div className="mt-3"><SessionResults session={session} /></div>
			<Link className="mt-3 inline-block font-medium underline" href={"/chat/" + session.id}>Continue session</Link>
		</details>)}
	</section>;
}

export function SessionEvidenceButton({ chatId, start }: { chatId: string; start?: () => boolean }) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [session, setSession] = useState<SessionProgress>();
	const [failed, setFailed] = useState(false);
	const [draft, setDraft] = useState(false);
	const sequence = useRef(0);
	async function open() {
		const id = ++sequence.current;
		if (!dialog.current?.open) dialog.current?.showModal();
		setFailed(false);
		setDraft(false);
		setSession(undefined);
		try {
			const res = await fetch("/api/study?session=" + encodeURIComponent(chatId), { cache: "no-store" });
			if (!res.ok) throw Error();
			const current: SessionProgress = await res.json();
			if (current.id !== chatId) throw Error();
			if (id === sequence.current) setSession(current);
		} catch { if (id === sequence.current) setFailed(true); }
	}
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
				<><p className="mb-4 text-muted-foreground">{guidance}</p><EditSessionTarget session={session} saved={updated => { setSession(current => current === session ? updated : current); }} />{draft && <p role="status">Send or clear your draft first.</p>}<SessionResults session={session} start={start && (() => { if (start()) dialog.current?.close(); else setDraft(true); })} /></>}
		</dialog>
	</>;
}
