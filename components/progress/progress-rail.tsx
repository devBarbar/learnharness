"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { daysUntil, levelAt, skyEnd, type CardProgress, type RetentionReport, type SessionProgress, type Sky, type SkyLesson, type SkyTopic, type StudyReport } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { gradeLabel, readinessNote } from "@/components/plan-readiness";
import { Retention } from "@/components/retention";
import { progressGuidance } from "@/components/session-progress";
import { dateText } from "./dates";
import { Beads, CardField, cardsPerDot, Certainty, Mark, MemoryCurve, span } from "./progress-charts";
import { count } from "./sky-chart";

export type ProgressReport = StudyReport & { sessions?: SessionProgress[]; cards?: CardProgress; retention?: RetentionReport; sky?: Sky };
export type Page =
	| { kind: "lesson"; id: string }
	| { kind: "topic"; id: string; topic: string }
	| { kind: "idea"; id: string }
	| { kind: "ideas"; lesson?: string }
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
}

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

function NextCheck({ session, titled }: { session: SessionProgress; titled?: boolean }) {
	const { next } = session;
	if (!next) return null;
	return <div className="flex items-center gap-3 rounded-lg bg-card p-3.5">
		<Mark level="unscored" next size={26} />
		<div className="min-w-0 flex-1">
			<p className="font-semibold">{next.label}{next.ready ? " ready" : ""}</p>
			<p className={quiet + " break-words"}>{next.title}{!next.ready && ". Opens " + when(next.due)}</p>
			{titled && <p className={quiet + " truncate"} title={session.title}>{session.title}</p>}
		</div>
		<Link href={"/chat/" + session.id} className={next.ready ? primary : secondary}>{next.ready ? "Continue" : "Open"}</Link>
	</div>;
}

/** Soonest target first, then the order the report gives. */
export function bySoonest(sessions: SessionProgress[], sky: Sky | undefined, today: Date) {
	const left = (s: SessionProgress) => s.targetDate && sky && !s.targetReached ? daysUntil(sky, s.targetDate, today) : Infinity;
	return sessions.map((s, i) => ({ s, i })).sort((a, b) => (left(a.s) === left(b.s) ? 0 : left(a.s) - left(b.s)) || a.i - b.i).map(({ s }) => s);
}

export function Overview({ report, open, practice, disabled }: RailProps) {
	const { sky, sessions = [], cards, retention, timeline, confident, misses } = report, today = new Date();
	const [all, setAll] = useState(false);
	const lessons = new Map(sky?.lessons.map(l => [l.id, l])), ordered = bySoonest(sessions, sky, today);
	const next = sessions.find(s => s.next?.ready && s.next.followUp) ?? ordered.find(s => s.next);
	const featured = report.concepts.find(c => c.priority > 1);
	const answers = timeline.flatMap(a => a.confidence === undefined || a.correct === undefined ? [] : [{ confidence: a.confidence, correct: a.correct }]);
	return <>
		{next && <NextCheck session={next} titled />}
		<Section title="Sessions">
			{!sessions.length && <p className={quiet}>Start a teaching session with a goal to see your work here.</p>}
			{ordered.slice(0, all ? undefined : 8).map(s => {
				const lesson = lessons.get(s.id), topics = lesson?.topics.filter(t => !t.mock) ?? [], left = s.targetDate && sky && !s.targetReached ? away(daysUntil(sky, s.targetDate, today)) : "";
				return <button type="button" key={s.id} onClick={() => open({ kind: "lesson", id: s.id })} className="block w-full border-t py-2 text-left first:border-t-0 hover:bg-accent/60">
					<span className="flex justify-between gap-3">
						<span className="min-w-0 truncate font-semibold" title={s.title}>{s.title}</span>
						<span className={quiet + " shrink-0 self-center tabular-nums"}>{[topics.length ? `${topics.filter(t => levelAt(t, Infinity)).length} of ${topics.length}` : "No plan yet", left].filter(Boolean).join(", ")}</span>
					</span>
					{!!topics.length && <Beads lesson={lesson!} at={Infinity} />}
				</button>;
			})}
			{!all && ordered.length > 8 && <button type="button" className={quiet + " mt-1 rounded-md py-1.5 hover:text-foreground"} onClick={() => setAll(true)}>Show all {ordered.length}</button>}
		</Section>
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

export function LessonPage({ report, lesson, session, open }: RailProps & { lesson?: SkyLesson; session?: SessionProgress }) {
	const topics = lesson?.topics.filter(t => !t.mock) ?? [], ahead = topics.filter(t => !t.steps.length).length, sky = report.sky;
	const days = session?.targetDate && sky && !session.targetReached ? daysUntil(sky, session.targetDate, new Date()) : undefined;
	const ideas = lesson && sky ? sky.ideas.filter(i => sky.lessons[i.lesson] === lesson).length : 0;
	const title = !topics.length ? session?.title ?? lesson?.title ?? "Session" : ahead ? count(ahead, "topic") + " ahead" + (days === undefined ? "" : days > 1 ? `, ${days} days left` : ", target " + away(days)) : "Every topic started";
	return <>
		<Section title={title} note={session?.targetDate ? `Target ${longDate(session.targetDate)}. ${session.targetReached ? "It has passed. Edit it in Session progress to resume checks." : session.finalWindow ? "Final checks open " + when(session.finalWindow) + "." : ""}` : topics.length ? "No target date. Check timing follows your results." : undefined}>
			{session && <NextCheck session={session} />}
		</Section>
		{!!lesson?.topics.length && <Section title="Plan">
			{lesson.topics.map((t, i) => <Row key={t.id} title={`${i + 1}. ${t.title}`} mark={<Mark level={levelAt(t, Infinity)} next={t.id === lesson.next} size={20} />}
				note={t.mock ? "Mock exam" : t.score !== undefined ? gradeLabel(t) : undefined} status={!t.steps.length ? "Not started" : t.score === undefined ? "Started" : undefined}
				onClick={() => open({ kind: "topic", id: lesson.id, topic: t.id })} />)}
		</Section>}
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

export function IdeasPage({ report, open, lesson, found }: RailProps & { lesson?: string; found?: ReadonlySet<string> }) {
	const [shown, show] = useState(150), sky = report.sky, q = !!found;
	const home = new Map(sky?.ideas.map(i => [i.id, sky.lessons[i.lesson]!]));
	const list = report.concepts.filter((c: Concept) => (!lesson || home.get(c.id)?.id === lesson) && (!found || found.has(c.id)));
	return <Section title={q ? count(list.length, "match", "matches") : count(list.length, "idea")} note={!q && lesson ? sky?.lessons.find(l => l.id === lesson)?.title : undefined}>
		{!list.length && <p className={quiet}>{q ? "Try another word from the idea or its statement." : "Your ideas appear here after the tutor saves them."}</p>}
		{list.slice(0, shown).map(c => <Row key={c.id} title={c.name} note={q || !lesson ? home.get(c.id)?.title : undefined} onClick={() => open({ kind: "idea", id: c.id })} />)}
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
				{idea.sources.map((s, i) => <Link key={s} href={"/chat/" + s} className={secondary + " max-w-full truncate"}>{report.titles[s] || "Lesson " + (i + 1)}</Link>)}
			</div>
			{disabled && <Blocked />}
		</Section>
		{!!related.length && <Section title="Connected ideas">{related.map(c => <Row key={c.id} title={c.name} onClick={() => open({ kind: "idea", id: c.id })} />)}</Section>}
		{!!answers.length && <Section title="Your answers"><Answers list={answers} /></Section>}
	</>;
}

export function MemoryPage({ report }: RailProps) {
	const { retention } = report;
	return retention ? <>
		<Section title="Your forgetting curve"><MemoryCurve report={retention} /></Section>
		<div className="mt-4"><Retention report={retention} titles={report.titles} /></div>
	</> : null;
}

/** Stacked, the sky above already carries the way back to all sessions. */
export function Back({ to, onClick, doubled }: { to: string; onClick: () => void; doubled: boolean }) {
	return <button type="button" onClick={onClick} className={(doubled ? "max-[900px]:hidden " : "") + "-ml-2 mb-3 flex max-w-full items-center gap-1 rounded-md py-1 pl-1 pr-2 font-ui text-sm text-muted-foreground hover:bg-accent hover:text-foreground"}>
		<ChevronLeft className="size-4 shrink-0" aria-hidden /><span className="truncate" title={to}>{to}</span></button>;
}
