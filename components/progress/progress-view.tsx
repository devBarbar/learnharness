"use client";

import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { SkyChart, type SkyFocus } from "./sky-chart";
import { AnswersPage, Back, folderOf, IdeaPage, IdeasPage, LessonPage, MemoryPage, Overview, SubjectPage, subjectsOf, TopicPage, type Page, type ProgressReport } from "./progress-rail";

/** The trail of open pages. The sky follows its last step. */
export function useTrail() {
	const [trail, setTrail] = useState<Page[]>([]);
	const [query, setQuery] = useState("");
	return { trail, query, setQuery,
		open: (page: Page) => { setQuery(""); setTrail(t => [...t, page]); },
		jump: (pages: Page[]) => { setQuery(""); setTrail(pages); },
		/** Returns false once there is nothing left to step back from. */
		back: () => {
			if (query) setQuery("");
			else if (trail.length) setTrail(trail.slice(0, -1));
			else return false;
			return true;
		} };
}

export function ProgressView({ report, failed, retry, trail, practice, disabled, close, refresh, onSetup }: {
	report?: ProgressReport; failed: boolean; retry: () => void; trail: ReturnType<typeof useTrail>;
	practice: (ids: string[]) => void; disabled: boolean; close: () => void;
	refresh: () => void; onSetup?: () => void;
}) {
	const { setQuery, open, jump, back } = trail, query = trail.query.trim().toLowerCase(), page = query ? undefined : trail.trail.at(-1);
	const found = useMemo(() => query && report ? new Set(report.concepts.filter(c => (c.name + " " + c.statement).toLowerCase().includes(query)).map(c => c.id)) : undefined, [report, query]);
	const names = useMemo(() => new Map(report?.concepts.map(c => [c.id, c.name])), [report]);
	const sky = report?.sky, subjects = useMemo(() => report ? subjectsOf(report) : [], [report]);
	const lessonOf = (idea: string) => sky?.lessons[sky.ideas.find(i => i.id === idea)?.lesson ?? -1]?.id;
	/** Where the sky looks for a page. Undefined shows all of it. */
	function focusOf(p?: Page): SkyFocus | undefined {
		const subject = p?.kind === "subject" ? p.id : p?.kind === "ideas" ? p.subject : undefined;
		if (subject) return sky?.subjects.some(s => s.id === subject) ? { subject } : undefined;
		const lesson = p?.kind === "lesson" || p?.kind === "topic" ? p.id : p?.kind === "idea" ? lessonOf(p.id) : p?.kind === "ideas" ? p.lesson : undefined;
		return lesson && sky?.lessons.some(l => l.id === lesson) ? { lesson, topic: p?.kind === "topic" ? p.topic : undefined, idea: p?.kind === "idea" ? p.id : undefined } : undefined;
	}
	const focus = focusOf(page), focused = page && (page.kind === "lesson" || page.kind === "topic") ? page.id : focus && "lesson" in focus ? focus.lesson : undefined;
	const lesson = sky?.lessons.find(l => l.id === focused), session = report?.sessions?.find(s => s.id === focused);
	const topic = page?.kind === "topic" ? lesson?.topics.find(t => t.id === page.topic) : undefined, idea = page?.kind === "idea" ? report?.concepts.find(c => c.id === page.id) : undefined;
	const about = page?.kind === "subject" ? page.id : page?.kind === "ideas" ? page.subject : undefined, subject = subjects.find(s => s.id === about);

	function name(p: Page | undefined) {
		if (!p) return "All sessions";
		if (p.kind === "subject") return subjects.find(s => s.id === p.id)?.name ?? "Folder";
		if (p.kind === "lesson") return sky?.lessons.find(l => l.id === p.id)?.title ?? report?.sessions?.find(s => s.id === p.id)?.title ?? "Session";
		if (p.kind === "topic") return sky?.lessons.find(l => l.id === p.id)?.topics.find(t => t.id === p.topic)?.title ?? "Topic";
		return p.kind === "idea" ? names.get(p.id) ?? "Idea" : { ideas: "Ideas", answers: "Answers", memory: "Forgetting curve" }[p.kind];
	}
	function pick(next: SkyFocus) {
		const home = subjects.find(s => "subject" in next ? s.id === next.subject : s.ids.includes(next.lesson))!;
		// A subject with only one session opens it directly.
		const start: Page[] = home.ids.length > 1 ? [{ kind: "subject", id: home.id }] : [];
		if ("subject" in next) return jump(start.length ? start : [{ kind: "lesson", id: home.ids[0]! }]);
		const here = trail.trail.findLastIndex(p => p.kind === "lesson" && p.id === next.lesson);
		const way: Page[] = here < 0 ? [...start, { kind: "lesson", id: next.lesson }] : trail.trail.slice(0, here + 1);
		jump(next.idea ? [...way, { kind: "idea", id: next.idea }] : next.topic ? [...way, { kind: "topic", id: next.lesson, topic: next.topic }] : way);
	}
	// The last page that showed another part of the sky
	const view = (p?: Page) => { const f = focusOf(p); return f && ("subject" in f ? f.subject : f.lesson); };
	const outside = trail.trail.findLastIndex(p => view(p) !== view(page)), out = { to: name(trail.trail[outside]), go: () => jump(trail.trail.slice(0, outside + 1)) };

	const rail = report && { report, open, practice, disabled, refresh, onSetup };
	return <div className="lh-progress flex h-full flex-col bg-background font-prose text-base text-foreground">
		<header className="lh-drag lh-wco-gutter flex h-15 shrink-0 items-center gap-4 border-b px-3">
			<div className="lh-lights-gutter flex min-w-0 flex-1 items-center"><h1 className="pl-4 font-title text-xl">Progress</h1></div>
			<label className="lh-no-drag flex h-9 w-60 min-w-0 items-center gap-2 rounded-lg border bg-card px-3">
				<Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<input type="search" aria-label="Find an idea" placeholder="Find an idea" disabled={!report} value={trail.query} onChange={e => setQuery(e.target.value)}
					className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
			</label>
			<button type="button" aria-label="Close" onClick={close} className="rounded-lg p-2 hover:bg-accent"><X className="size-5" /></button>
		</header>
		{!rail ? <div className="grid flex-1 place-items-center p-8 text-center">{failed
			? <div><p className="font-semibold">Couldn’t load your history.</p><button type="button" onClick={retry} className="mt-3 rounded-lg border px-3 py-2 font-ui text-sm hover:bg-accent">Try again</button></div>
			: <p className="text-muted-foreground">Reading your saved work…</p>}</div>
		: <div className="flex min-h-0 flex-1 max-[900px]:flex-col max-[900px]:overflow-y-auto">
			<div className="min-w-0 flex-1 max-[900px]:h-[calc(min(100vw,560px)+148px)] max-[900px]:flex-none">
				{sky ? <SkyChart sky={sky} names={names} folder={id => folderOf(report, id)} focus={focus} found={found} pick={pick} out={out} />
					: <div className="grid h-full place-items-center p-8 text-center"><div className="max-w-sm"><p className="font-title text-2xl">Your sky is still empty</p>
						<p className="mt-2 text-muted-foreground">Start a session and agree on a plan. Its topics appear here as stars, and every idea you learn lights up around them.</p></div></div>}
			</div>
			<aside key={query ? "search" : JSON.stringify(trail.trail)} aria-label="Details" className="w-[412px] shrink-0 overflow-y-auto border-l p-6 max-[900px]:w-auto max-[900px]:overflow-visible max-[900px]:border-l-0 max-[900px]:border-t">
				{(page || query) && <Back to={query ? "Clear search" : name(trail.trail.at(-2))} onClick={back}
					doubled={!!focus && outside === trail.trail.length - 2} />}
				<div>{found ? <IdeasPage {...rail} found={found} />
					: page?.kind === "topic" && lesson && topic ? <TopicPage {...rail} lesson={lesson} topic={topic} session={session} />
					: page?.kind === "idea" && idea ? <IdeaPage {...rail} idea={idea} />
					: page?.kind === "ideas" ? <IdeasPage {...rail} lesson={page.lesson} subject={subject} />
					: page?.kind === "answers" ? <AnswersPage {...rail} misses={page.misses} />
					: page?.kind === "memory" ? <MemoryPage {...rail} />
					: page?.kind === "subject" && subject ? <SubjectPage {...rail} subject={subject} />
					: page && (lesson || session) ? <LessonPage {...rail} lesson={lesson} session={session} />
					: <Overview {...rail} />}</div>
			</aside>
		</div>}
	</div>;
}
