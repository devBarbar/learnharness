"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { daysUntil, folderPath, levelAt, sessionLabel, setAsideNote, skyEnd, type CardProgress, type Filed, type LearningProof, type RetentionReport, type SessionProgress, type Sky, type SkyLesson, type SkyTopic, type StudyReport } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { gradeLabel, readinessNote } from "@/components/plan-readiness";
import { Retention } from "@/components/retention";
import { unsentText } from "@/components/question-drafts";
import { progressGuidance } from "@/components/session-progress";
import { KeepReviewing } from "@/components/session-target";
import { checkOf, startNext } from "@/components/start-next";
import { LearningEfficiency } from "@/components/learning-efficiency";
import { dateText } from "./dates";
import { LearningProofView } from "./learning-proof";
import { Beads, CardField, cardsPerDot, Certainty, Mark, MemoryCurve, span } from "./progress-charts";
import { count } from "./sky-chart";

export type ProgressReport = StudyReport & { sessions?: SessionProgress[]; cards?: CardProgress; retention?: RetentionReport; sky?: Sky;
	efficiency?: SessionProgress["efficiency"];
	/** Whether the learner is learning. Missing if its saved data can't be read. */
	proof?: LearningProof;
	/** The folders around each session, by its id. */
	folders?: Record<string, Filed> };
export type Page =
	| { kind: "subject"; id: string }
	| { kind: "lesson"; id: string }
	| { kind: "topic"; id: string; topic: string }
	| { kind: "idea"; id: string }
	| { kind: "ideas"; lesson?: string; subject?: string }
	| { kind: "answers"; misses?: boolean }
	| { kind: "memory" };
type Concept = StudyReport["concepts"][number];
type Answer = StudyReport["timeline"][number];
interface RailProps {
	report: ProgressReport;
	open: (page: Page) => void;
	practice: (ids: string[]) => void;
	/** A draft on Home would be replaced by prepared practice. */
	disabled: boolean;
	/** Loads the report again without leaving the page. */
	refresh: () => void;
	/** Set while the tutor still needs a model. */
	onSetup?: () => void;
}

/** A folder and the folders inside it, or a single session outside of them. */
export interface Subject { id: string; name: string; folder: boolean; ids: string[] }

/** Sessions in the given order, then what only the sky shows, such as notes. */
export function subjectsOf({ sessions = [], sky, folders = {} }: Pick<ProgressReport, "sessions" | "sky" | "folders">): Subject[] {
	const found = new Map<string, Subject>();
	for (const { id, title } of [...sessions, ...sky?.lessons ?? []]) {
		const filed = folders[id], key = filed?.subject ?? id, subject = found.get(key) ?? { id: key, name: filed?.path[0] ?? title, folder: !!filed, ids: [] };
		if (!subject.ids.includes(id)) subject.ids.push(id);
		found.set(key, subject);
	}
	return [...found.values()];
}

export const folderOf = ({ folders }: Pick<ProgressReport, "folders">, id: string) => folders?.[id] && folderPath(folders[id].path);

const primary = "rounded-lg bg-primary px-3 py-2 font-ui text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50";
const secondary = "rounded-lg border px-3 py-2 font-ui text-sm hover:bg-accent disabled:opacity-50";
const quiet = "text-sm text-muted-foreground";
const row = "flex w-full items-center gap-3 border-t py-2.5 text-left hover:bg-accent/60 first:border-t-0";
const when = (at: number) => dateText(at, { dateStyle: "medium", timeStyle: "short" });
const longDate = (date: string) => dateText(new Date(date + "T12:00:00"), { dateStyle: "long" });

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
	return <section className="mt-8 first:mt-0">
		<h3 className="text-lg font-semibold text-pretty">{title}</h3>
		{note && <p className={quiet + " mt-0.5 text-pretty"}>{note}</p>}
		<div className="mt-3">{children}</div>
	</section>;
}

/** `status` says what the mark shows to anyone who can't see it. */
function Row({ title, note, value, mark, status, onClick }: { title: string; note?: string; value?: string; mark?: React.ReactNode; status?: string; onClick: () => void }) {
	return <button type="button" className={row} onClick={onClick}>
		{mark}
		<span className="min-w-0 flex-1 break-words">{title}{status && <span className="sr-only">, {status}</span>}{note && <span className={quiet + " block"}>{note}</span>}</span>
		{value && <span className={quiet + " shrink-0 tabular-nums"}>{value}</span>}
		<ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
	</button>;
}

function away(days: number) {
	return days === 0 ? "today" : days === 1 ? "tomorrow" : days > 0 ? days + " days" : "";
}

function NextCheck({ session, title, refresh, onSetup }: Pick<RailProps, "refresh" | "onSetup"> & { session: SessionProgress; title?: string }) {
	const router = useRouter(), [starting, setStarting] = useState(false), [error, setError] = useState("");
	const { next, open } = session;
	if (!next) return null;
	async function start() {
		if (onSetup) return onSetup();
		setStarting(true);
		setError("");
		const step = checkOf(session);
		try { router.push("/chat/" + await startNext(step, unsentText(session.id, step.question))); }
		catch (e) {
			setError((e as Error).message);
			setStarting(false);
			refresh();
		}
	}
	// An open check or an answer without feedback comes first, in the lesson.
	const ready = !session.paused && next.ready && open !== "check" && open !== "failed";
	return <div className="flex items-center gap-3 rounded-lg bg-card p-3.5">
		<Mark level="unscored" next size={26} />
		<div className="min-w-0 flex-1">
			<p className="font-semibold">{next.label}{next.ready && !session.paused ? " ready" : ""}</p>
			<p className={quiet + " break-words"}>{next.title}{!next.ready && ". Opens " + when(next.due)}</p>
			{title && <p className={quiet + " truncate"} title={title}>{title}</p>}
			{session.paused && <p className={quiet + " mt-1 text-pretty"}>Paused in Continue learning. Open Session progress to resume.</p>}
			{ready && open === "question" && <p className={quiet + " mt-1 text-pretty"}>{setAsideNote}</p>}
			{error && <p role="alert" className="mt-1 text-sm text-destructive">{error}</p>}
		</div>
		{ready ? <button type="button" disabled={starting} onClick={start} className={primary + " shrink-0"}>{starting ? "Opening…" : "Take the check"}</button>
			: <Link href={"/chat/" + session.id} className={next.ready && !session.paused ? primary : secondary}>{next.ready && !session.paused ? "Continue" : "Open"}</Link>}
	</div>;
}

/** Soonest target first, then the order the report gives. */
export function bySoonest(sessions: SessionProgress[], sky: Sky | undefined, today: Date) {
	const left = (s: SessionProgress) => s.targetDate && sky && !s.targetReached ? daysUntil(sky, s.targetDate, today) : Infinity;
	return sessions.map((s, i) => ({ s, i })).sort((a, b) => (left(a.s) === left(b.s) ? 0 : left(a.s) - left(b.s)) || a.i - b.i).map(({ s }) => s);
}

/** A follow-up that is ready comes first, then the soonest target. Paused sessions stay muted. */
const nextOf = (sessions: SessionProgress[], sky: Sky | undefined) => {
	const active = sessions.filter(s => !s.paused);
	return active.find(s => s.next?.ready && s.next.followUp) ?? bySoonest(active, sky, new Date()).find(s => s.next);
};

/** A session in the list of its subject, with one bead for each topic. */
function SessionRow({ report: { sessions, sky, folders }, id, open }: Pick<RailProps, "report" | "open"> & { id: string }) {
	const session = sessions?.find(s => s.id === id), lesson = sky?.lessons.find(l => l.id === id), topics = lesson?.topics.filter(t => !t.mock) ?? [];
	const title = sessionLabel(session?.title ?? lesson!.title, folderPath(folders?.[id]?.path.slice(1) ?? []));
	const left = session?.targetDate && sky && !session.targetReached ? away(daysUntil(sky, session.targetDate, new Date())) : "";
	const done = topics.length ? `${topics.filter(t => levelAt(t, Infinity)).length} of ${topics.length}` : session ? "No plan yet" : { lesson: "", practice: "Practice", notes: "Notes", other: "" }[lesson!.kind];
	return <button type="button" onClick={() => open({ kind: "lesson", id })} className="block w-full border-t py-2 text-left first:border-t-0 hover:bg-accent/60">
		<span className="flex justify-between gap-3">
			<span className="min-w-0 truncate font-semibold" title={title}>{title}</span>
			<span className={quiet + " shrink-0 self-center tabular-nums"}>{[done, left].filter(Boolean).join(", ")}</span>
		</span>
		{!!topics.length && <Beads lesson={lesson!} at={Infinity} />}
	</button>;
}

function SessionList({ report, open }: Pick<RailProps, "report" | "open">) {
	const [all, setAll] = useState(false), sessions = bySoonest(report.sessions ?? [], report.sky, new Date()), whole = subjectsOf(report);
	let left = all ? Infinity : 8;
	return <>
		{subjectsOf({ sessions, folders: report.folders }).map(({ id, name, folder, ids }, i, list) => {
			const shown = ids.slice(0, Math.max(0, left)), several = whole.find(s => s.id === id)!.ids.length > 1;
			left -= ids.length;
			// A gap ends a folder, so the session after it doesn't seem to belong there.
			return !shown.length ? null : <div key={id} className={(i && !folder ? "border-t " : "") + (i && (folder || list[i - 1]!.folder) ? "mt-4" : "")}>
				{folder && (several ? <button type="button" className={quiet + " -mx-1.5 flex max-w-full items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-accent hover:text-foreground"} onClick={() => open({ kind: "subject", id })}>
					<span className="truncate">{name}</span><ChevronRight className="size-4 shrink-0" aria-hidden /></button> : <p className={quiet + " truncate py-1"}>{name}</p>)}
				{shown.map(id => <SessionRow key={id} report={report} id={id} open={open} />)}
			</div>;
		})}
		{!all && sessions.length > 8 && <button type="button" className={quiet + " mt-1 rounded-md py-1.5 hover:text-foreground"} onClick={() => setAll(true)}>Show all {sessions.length}</button>}
	</>;
}

export function Overview({ report, open, practice, disabled, refresh, onSetup }: RailProps) {
	const { sky, sessions = [], cards, retention, timeline, confident, misses, proof } = report;
	const next = nextOf(sessions, sky);
	const featured = report.concepts.find(c => c.priority > 1);
	const answers = timeline.flatMap(a => a.confidence === undefined || a.correct === undefined ? [] : [{ confidence: a.confidence, correct: a.correct }]);
	return <>
		{next && <NextCheck session={next} title={sessionLabel(next.title, folderOf(report, next.id))} refresh={refresh} onSetup={onSetup} />}
		{proof && <Section title={proof.title} note={proof.note}><LearningProofView proof={proof} refresh={refresh} /></Section>}
		<Section title="Sessions">
			{!sessions.length && <p className={quiet}>Start a teaching session with a goal to see your work here.</p>}
			<SessionList report={report} open={open} />
		</Section>
		{report.efficiency && <Section title="Learning efficiency"><LearningEfficiency value={report.efficiency} /></Section>}
		<Section title={confident ? `When you feel sure, you’re right ${confident - misses} of ${confident} times` : "How sure, how right"}
			note={answers.length ? "Each dot is one graded answer, placed by how sure you were." : "Your graded answers appear here with the confidence you gave them."}>
			{answers.length > 0 && <Certainty answers={answers} />}
			{misses > 0 && <button type="button" className={secondary + " mt-3"} onClick={() => open({ kind: "answers", misses: true })}>See {count(misses, "confident miss", "confident misses")}</button>}
		</Section>
		{retention && <Section title={retention.stats.count ? `New material holds about ${span(retention.personal)}` : "Your forgetting curve"}
			note={retention.stats.count ? `Estimated from ${count(retention.stats.count, "scored review")}. Dots on top were solved without help.` : `Starts from a ${span(retention.personal)} estimate. Reviews of earlier topics will shape it.`}>
			<MemoryCurve report={retention} />
			{!!retention.topics.length && <button type="button" className={secondary + " mt-3"} onClick={() => open({ kind: "memory" })}>Forecast {count(retention.topics.length, "topic")}</button>}
		</Section>}
		<Section title={cards?.active ? `${cards.rated} of ${count(cards.active, "flashcard")} rated` : "Flashcards"}
			note={cards ? !cards.active ? "No active cards yet." : `${count(cards.reviews, "review")} in 14 days. ${cards.again} last rated Again.${cardsPerDot(cards) > 1 ? ` Each dot is ${cardsPerDot(cards)} cards.` : ""}` : "Card results unavailable. Check the Flashcards plugin in Settings."}>
			{!!cards?.active && <CardField cards={cards} />}
		</Section>
		{(featured || report.mix.length > 1) && <Section title="Practice" note={featured ? featured.name + ". " + featured.next : "Mix material from your lessons."}>
			<div className="flex flex-wrap gap-2">
				{featured && <button type="button" className={primary} disabled={disabled} onClick={() => practice([featured.id])}>Practice this idea</button>}
				{report.mix.length > 1 && <button type="button" className={secondary} disabled={disabled} onClick={() => practice(report.mix)}>Prepare mixed practice</button>}
			</div>
			{disabled && <Blocked />}
		</Section>}
		<Section title="Everything saved">
			<Row title="Ideas" value={String(report.concepts.length)} onClick={() => open({ kind: "ideas" })} />
			<Row title="Answers" value={String(timeline.length)} onClick={() => open({ kind: "answers" })} />
		</Section>
	</>;
}

function Blocked() {
	return <p className={quiet + " mt-2"}>Finish or clear the current draft and selection to prepare practice.</p>;
}

export function SubjectPage({ report, subject: { id, ids }, open, refresh, onSetup }: RailProps & { subject: Subject }) {
	const { sessions = [], sky } = report, own = sessions.filter(s => ids.includes(s.id)), next = nextOf(own, sky);
	const ideas = sky ? sky.ideas.filter(i => ids.includes(sky.lessons[i.lesson]!.id)).length : 0;
	return <>
		{next && <NextCheck session={next} title={next.title} refresh={refresh} onSetup={onSetup} />}
		<Section title="Sessions">
			{[...new Set([...bySoonest(own, sky, new Date()).map(s => s.id), ...ids])].map(id => <SessionRow key={id} report={report} id={id} open={open} />)}
		</Section>
		{ideas > 0 && <Section title="Saved here"><Row title="Ideas" value={String(ideas)} onClick={() => open({ kind: "ideas", subject: id })} /></Section>}
	</>;
}

export function LessonPage({ report, lesson, session, open, refresh, onSetup }: RailProps & { lesson?: SkyLesson; session?: SessionProgress }) {
	const topics = lesson?.topics.filter(t => !t.mock) ?? [], ahead = topics.filter(t => !t.steps.length).length, sky = report.sky;
	const days = session?.targetDate && sky && !session.targetReached ? daysUntil(sky, session.targetDate, new Date()) : undefined;
	const ideas = lesson && sky ? sky.ideas.filter(i => sky.lessons[i.lesson] === lesson).length : 0;
	const title = !topics.length ? sessionLabel(session?.title ?? lesson?.title ?? "Session", folderOf(report, session?.id ?? lesson!.id)) : ahead ? count(ahead, "topic") + " ahead" + (days === undefined ? "" : days > 1 ? `, ${days} days left` : ", target " + away(days)) : "Every topic started";
	return <>
		<Section title={title} note={session?.targetDate ? `Target ${longDate(session.targetDate)}. ${session.targetReached ? "It has passed, so no more checks are planned." : session.finalWindow ? "Final checks open " + when(session.finalWindow) + "." : ""}` : topics.length ? "No target date. Check timing follows your results." : undefined}>
			{session?.targetReached ? <KeepReviewing session={session} saved={refresh} /> : session && <NextCheck session={session} refresh={refresh} onSetup={onSetup} />}
		</Section>
		{!!lesson?.topics.length && <Section title="Plan">
			{lesson.topics.map((t, i) => <Row key={t.id} title={`${i + 1}. ${t.title}`} mark={<Mark level={levelAt(t, Infinity)} next={t.id === lesson.next} size={20} />}
				note={t.mock ? "Mock exam" : t.score !== undefined ? gradeLabel(t) : undefined} status={!t.steps.length ? "Not started" : t.score === undefined ? "Started" : undefined}
				onClick={() => open({ kind: "topic", id: lesson.id, topic: t.id })} />)}
		</Section>}
		{session?.efficiency && <Section title="Learning efficiency"><LearningEfficiency value={session.efficiency} /></Section>}
		{!!session?.rated && <Section title={`Average credit ${session.score}%, confidence ${session.confidence}%`}
			note={`From ${count(session.rated, "rated check")}. ${session.delayed ? `${session.independent} of ${count(session.delayed, "delayed check")} solved without help.` : "No scored checks after a gap of 24 hours yet."}`}><></></Section>}
		<Section title="Saved here">
			{ideas > 0 && lesson && <Row title="Ideas" value={String(ideas)} onClick={() => open({ kind: "ideas", lesson: lesson.id })} />}
			{(!lesson || lesson.kind === "lesson" || lesson.kind === "practice") && <Link href={"/chat/" + (session?.id ?? lesson!.id)} className={row}><span className="flex-1">Open session</span><ChevronRight className="size-4 text-muted-foreground" aria-hidden /></Link>}
			{session && <details className="border-t py-2.5"><summary className="cursor-pointer">How checks and scores work</summary><p className={quiet + " mt-2"}>{progressGuidance}</p></details>}
		</Section>
	</>;
}

export function TopicPage({ report, lesson, topic, session, open }: RailProps & { lesson: SkyLesson; topic: SkyTopic; session?: SessionProgress }) {
	const sky = report.sky!, place = sky.lessons.indexOf(lesson), at = lesson.topics.indexOf(topic), names = new Map(report.concepts.map(c => [c.id, c.name]));
	const ideas = sky.ideas.filter(i => i.lesson === place && i.topic === at), attempts = session?.topics.find(t => t.id === topic.id)?.attempts ?? [];
	return <>
		<Section title={`${at + 1}. ${topic.title}`} note={topic.mock ? "Mock exam" : undefined}>
			<p className="flex items-center gap-2 font-semibold"><Mark level={levelAt(topic, skyEnd(sky))} size={18} />{topic.steps.length ? gradeLabel(topic) : "Not started"}</p>
			{topic.change !== undefined && <p className="mt-1">{topic.change > 0 ? "+" : ""}{topic.change} percentage points from the starting check</p>}
			<p className={quiet + " mt-1"}>{topic.steps.length ? readinessNote(topic) : "Its star lights up with your first question or idea."}</p>
			<p className="mt-3">Next: {topic.next}{topic.due !== undefined && (topic.due <= Date.now() ? ", available now" : ", opens " + when(topic.due))}</p>
			{topic.reason && <p className={quiet}>{topic.reason}</p>}
			<Link href={"/chat/" + lesson.id} className={secondary + " mt-3 inline-block"}>Open session</Link>
		</Section>
		{!!ideas.length && <Section title={`${count(ideas.length, "idea")} from this topic`}>
			{ideas.map(i => <Row key={i.id} title={names.get(i.id) ?? "Idea"} onClick={() => open({ kind: "idea", id: i.id })} />)}
		</Section>}
		{(topic.practice > 0 || !!attempts.length) && <Section title="Your answers" note={topic.practice ? `${count(topic.practice, "practice answer")}${topic.latest ? ", latest " + topic.latest : ""}` : undefined}>
			{attempts.map(a => <div key={a.id} className="border-t py-2.5 first:border-t-0">
				<p className="font-semibold">{a.kind}, {a.result}{a.score != null && `, ${a.score}% credit`}</p>
				{a.change != null && <p>{a.change > 0 ? "+" : ""}{a.change} {Math.abs(a.change) === 1 ? "point" : "points"} from the starting score</p>}
				<p className={quiet}>{[when(a.at), a.gap != null && span(a.gap * 60_000) + " after the last check", a.elapsed != null && "day " + a.elapsed + " after application", a.confidence != null && a.confidence + "% sure"].filter(Boolean).join(", ")}</p>
				{a.question && <p className="mt-1 break-words whitespace-pre-line">{a.question}</p>}
			</div>)}
		</Section>}
	</>;
}

function Answers({ list }: { list: Answer[] }) {
	const [shown, show] = useState(60);
	return <>
		{!list.length && <p className={quiet}>No matching answers yet.</p>}
		{list.slice(0, shown).map((a, i) => <Link key={i} href={"/chat/" + a.chatId} className="block border-t py-2.5 first:border-t-0 hover:bg-accent/60">
			<span className="block font-semibold">{a.label}{a.confidence != null && `, ${a.confidence}% sure`}</span>
			<div className="lh-prose break-words"><HostMarkdown text={a.detail} passiveLinks /></div>
			<span className={quiet + " block"}>{when(a.at)}</span>
		</Link>)}
		{list.length > shown && <button type="button" className={secondary + " mt-2"} onClick={() => show(n => n + 200)}>Show more</button>}
	</>;
}

export function AnswersPage({ report, misses: start }: RailProps & { misses?: boolean }) {
	const [misses, setMisses] = useState(!!start);
	return <Section title={misses ? "Confident misses" : "Answers"} note={`${report.misses} missed of ${count(report.confident, "answer")} at 90–100% confidence.`}>
		<label className="mb-2 flex items-center gap-2"><input type="checkbox" checked={misses} onChange={e => setMisses(e.target.checked)} /> Confident misses only</label>
		<Answers key={String(misses)} list={report.timeline.filter(a => !misses || ((a.confidence ?? 0) >= 90 && a.correct === false))} />
	</Section>;
}

export function IdeasPage({ report, open, lesson, subject, found }: RailProps & { lesson?: string; subject?: Subject; found?: ReadonlySet<string> }) {
	const [shown, show] = useState(150), sky = report.sky, q = !!found, only = lesson ? [lesson] : subject?.ids;
	const home = new Map(sky?.ideas.map(i => [i.id, sky.lessons[i.lesson]!]));
	const list = report.concepts.filter((c: Concept) => (!only || only.includes(home.get(c.id)?.id ?? "")) && (!found || found.has(c.id)));
	const source = (id: string) => { const l = home.get(id); return l && sessionLabel(l.title, subject ? undefined : folderOf(report, l.id)); };
	return <Section title={q ? count(list.length, "match", "matches") : count(list.length, "idea")} note={q ? undefined : lesson ? sky?.lessons.find(l => l.id === lesson)?.title : subject?.name}>
		{!list.length && <p className={quiet}>{q ? "Try another word from the idea or its statement." : "Your ideas appear here after the tutor saves them."}</p>}
		{list.slice(0, shown).map(c => <Row key={c.id} title={c.name} note={q || !lesson ? source(c.id) : undefined} onClick={() => open({ kind: "idea", id: c.id })} />)}
		{list.length > shown && <button type="button" className={secondary + " mt-2"} onClick={() => show(n => n + 300)}>Show more</button>}
	</Section>;
}

export function IdeaPage({ report, idea, open, practice, disabled }: RailProps & { idea: Concept }) {
	const related = report.concepts.filter(c => idea.related.includes(c.id)), answers = report.timeline.filter(a => a.concepts.includes(idea.id));
	return <>
		<Section title={idea.name}>
			<p className="text-lg leading-relaxed text-pretty">{idea.statement}</p>
			<ul className={quiet + " mt-3 space-y-1"}>{idea.dimensions.map(d => <li key={d}>{d}</li>)}</ul>
			<p className="mt-3">{idea.next}</p>
			<div className="mt-3 flex flex-wrap items-center gap-2">
				<button type="button" className={primary} disabled={disabled} onClick={() => practice([idea.id])}>Practice this idea</button>
				{idea.sources.map((s, i) => <Link key={s} href={"/chat/" + s} className={secondary + " max-w-full truncate"}>{sessionLabel(report.titles[s] || "Lesson " + (i + 1), folderOf(report, s))}</Link>)}
			</div>
			{disabled && <Blocked />}
		</Section>
		{!!related.length && <Section title="Connected ideas">{related.map(c => <Row key={c.id} title={c.name} onClick={() => open({ kind: "idea", id: c.id })} />)}</Section>}
		{!!answers.length && <Section title="Your answers"><Answers list={answers} /></Section>}
	</>;
}

export function MemoryPage({ report }: RailProps) {
	const { retention } = report, titles = Object.fromEntries(Object.entries(report.titles).map(([id, title]) => [id, sessionLabel(title, folderOf(report, id))]));
	return retention ? <>
		<Section title="Your forgetting curve"><MemoryCurve report={retention} /></Section>
		<div className="mt-4"><Retention report={retention} titles={titles} /></div>
	</> : null;
}

/** Stacked, the sky above may already carry the same way back. */
export function Back({ to, onClick, doubled }: { to: string; onClick: () => void; doubled: boolean }) {
	return <button type="button" onClick={onClick} className={(doubled ? "max-[900px]:hidden " : "") + "-ml-2 mb-3 flex max-w-full items-center gap-1 rounded-md py-1 pl-1 pr-2 font-ui text-sm text-muted-foreground hover:bg-accent hover:text-foreground"}>
		<ChevronLeft className="size-4 shrink-0" aria-hidden /><span className="truncate" title={to}>{to}</span></button>;
}
