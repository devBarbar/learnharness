"use client";

import { isCourseHistory } from "@/src/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, BookOpenIcon, LibraryBigIcon, Trash2Icon, XIcon } from "lucide-react";
import type { Course, CourseAction, CourseBinding, CourseResponse } from "@/src/core";
import { HostDialog } from "./host-dialog";
import { DeleteGroupDialog } from "./delete-session-dialog";
import { ConfirmSearch, Evidence, ReviewBrief, type CourseSubmit } from "./research-brief";
import { Button } from "./ui/button";

const statusTitle = {
	searching: "Searching papers",
	planning: "Building the plan",
	review: "Ready for review",
	ready: "Ready to study",
	stopped: "Stopped",
	failed: "Needs attention",
};

function courseStatus(course: Course) {
	if (course.status === "review" && course.activity === "All papers excluded") return course.activity;
	if (course.status === "review" && !course.draft?.papers.length) return course.current ? "No new verified papers" : "No verified papers yet";
	return statusTitle[course.status];
}

function message(error: unknown) {
	return error instanceof Error ? error.message : "Couldn’t load the course.";
}

async function request<T>(path: string, body?: unknown): Promise<T> {
	const response = await fetch("/api/research" + path, body ? {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
	} : { cache: "no-store" });
	const result = await response.json().catch(() => null);
	if (!response.ok || !result) throw new Error(result?.error || "Couldn’t reach the research service.");
	return result;
}

function CourseDialog({ title, back, close, children }: {
	title: string; back?: () => void; close: () => void; children: ReactNode;
}) {
	return <HostDialog open aria-label={title} onClose={close}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/50 p-4" }}
		frame={<section className="lh-no-drag flex max-h-[88dvh] w-full max-w-2xl flex-col rounded-xl border bg-card font-ui text-sm leading-relaxed shadow-xl" />}>
		<header className="flex items-center gap-2 border-b px-5 py-3">
			{back ? <Button size="icon-sm" variant="ghost" aria-label="All courses" onClick={back}><ArrowLeftIcon /></Button>
				: <LibraryBigIcon className="size-4 text-primary" aria-hidden />}
			<h2 className="mr-auto font-medium">{title}</h2>
			<Button size="icon-sm" variant="ghost" aria-label="Close course" onClick={close}><XIcon /></Button>
		</header>
		<div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-5 pb-0 [&>*:last-child:not(fieldset)]:mb-5 [overflow-wrap:anywhere] sm:px-7">{children}</div>
	</HostDialog>;
}

interface LibraryProps {
	topic: string;
	onSetup?: () => void;
	onDeleted?: (deletedChatIds: string[]) => void;
}

export function ResearchCourses({ disabled, sidebar, ...props }: LibraryProps & { disabled: boolean; sidebar?: boolean }) {
	const [open, setOpen] = useState(false);
	return <>
		<button type="button" className={sidebar
			? "col-span-full flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			: "flex items-center gap-2 rounded-full border bg-card px-3 py-2 font-ui text-xs font-medium shadow-sm enabled:cursor-pointer enabled:hover:bg-accent"}
			disabled={disabled} onClick={() => setOpen(true)} aria-haspopup="dialog">
			<LibraryBigIcon className={sidebar ? "size-3 shrink-0" : "size-4"} aria-hidden /> Research courses
		</button>
		{open && <Library {...props} close={() => setOpen(false)} />}
	</>;
}

function Library({ topic, close, onSetup, onDeleted }: LibraryProps & { close: () => void }) {
	const [goal, setGoal] = useState(topic);
	const [limit, setLimit] = useState("20");
	const [confirming, setConfirming] = useState(false);
	const [courses, setCourses] = useState<Course[]>();
	const [selected, setSelected] = useState<Course>();
	const [deleting, setDeleting] = useState<Course>();
	const [error, setError] = useState("");
	const [refresh, setRefresh] = useState(0);
	const [pending, setPending] = useState(false);
	const lock = useRef(false);

	useEffect(() => {
		if (selected) return;
		let cancelled = false;
		void request<{ courses: Course[] }>("").then(result => {
			if (!cancelled) setCourses(result.courses);
		}, e => { if (!cancelled) setError(message(e)); });
		return () => { cancelled = true; };
	}, [selected, refresh]);

	async function start() {
		if (lock.current || !goal.trim()) return;
		if (onSetup) { close(); onSetup(); return; }
		lock.current = true;
		setPending(true);
		setError("");
		try {
			const result = await request<CourseResponse>("", { goal: goal.trim(), limit: Number(limit) });
			setSelected(result.course);
			setGoal("");
		} catch (e) {
			setError(message(e));
		} finally {
			lock.current = false;
			setPending(false);
		}
	}

	if (selected) return <CoursePanel id={selected.id} initial={selected} close={close} back={() => {
		setSelected(undefined);
		setCourses(undefined);
		setError("");
	}} />;
	return <CourseDialog title="Research courses" close={close}>
		<form className="space-y-4" onSubmit={event => { event.preventDefault(); if (onSetup) void start(); else setConfirming(true); }}>
			<label className="block text-lg font-semibold">What do you want to understand?
				<textarea value={goal} onChange={event => { setConfirming(false); setGoal(event.target.value); }} required maxLength={2000}
					className="mt-2 block w-full resize-y rounded-md border bg-background p-3 text-sm font-normal"
					placeholder="How long do the benefits of retrieval practice last?" rows={3} />
			</label>
			<p>Search Europe PMC (including PubMed), OpenAlex, PLOS and Crossref. Your plan uses only verified papers.</p>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<label className="flex items-center gap-2">Full texts to check (up to 40)
					<input type="number" min={1} max={40} step={1} required value={limit} onChange={event => { setConfirming(false); setLimit(event.target.value); }}
						className="w-16 rounded border bg-background px-2 py-1" />
				</label>
				{confirming ? <ConfirmSearch limit={Number(limit)} cancel={() => setConfirming(false)}
					confirm={() => { setConfirming(false); void start(); }} /> : <Button type="submit" disabled={!goal.trim() || goal.length > 2000 || pending}>
					{pending ? "Starting…" : onSetup ? "Set up models" : "Start research"}
				</Button>}
			</div>
			<p className="text-xs text-muted-foreground">Searches share your topic with scholarly services and your configured model provider. More checks can increase model charges. The limit applies to full-text attempts across the run.</p>
		</form>
		{error && <Failure error={error} reload={() => { setError(""); setRefresh(v => v + 1); }} />}
		<section className="mt-6 border-t pt-4">
			<h3 className="mb-2 font-medium">Saved courses</h3>
			{!courses && !error && <p role="status">Loading…</p>}
			{courses?.length === 0 && <p className="text-muted-foreground">Your courses will appear here.</p>}
			{courses?.map(course => <div key={course.id} className="flex items-center gap-2">
				<button type="button" disabled={pending} onClick={() => { setConfirming(false); setSelected(course); }}
					className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-md px-2 py-3 text-left hover:bg-accent">
					<span className="line-clamp-2">{course.goal}</span>
					<span className="shrink-0 text-xs text-muted-foreground">{courseStatus(course)}</span>
				</button>
				<Button type="button" size="icon-sm" variant="ghost" disabled={pending} aria-label={`Delete course “${course.goal}”`}
					title="Delete course" className="text-muted-foreground hover:text-destructive"
					onClick={() => { setConfirming(false); setError(""); setDeleting(course); }}><Trash2Icon /></Button>
			</div>)}
		</section>
		{deleting && <DeleteGroupDialog target={deleting} onClose={() => setDeleting(undefined)}
			onStale={error => {
				setDeleting(undefined);
				setError(error);
				setRefresh(v => v + 1);
			}}
			onDeleted={ids => {
				setDeleting(undefined);
				setCourses(list => list?.filter(c => c.id !== deleting.id));
				setRefresh(v => v + 1);
				onDeleted?.(ids);
			}} />}
	</CourseDialog>;
}

function Failure({ error, reload }: { error: string; reload: () => void }) {
	return <div className="my-3 flex items-center justify-between gap-2 rounded-lg border p-3" role="alert">
		<span className="text-destructive">{error}</span>
		<Button variant="outline" size="sm" onClick={reload}>Reload</Button>
	</div>;
}

interface PanelProps {
	id: string;
	initial?: Course;
	back?: () => void;
	close: () => void;
	lesson?: CourseBinding;
	question?: string | null;
	show?: () => void;
	onUpdated?: () => void;
}

export function CoursePanel({ id, initial, back, close, lesson, question, show, onUpdated }: PanelProps) {
	const router = useRouter();
	const [course, setCourse] = useState(initial);
	const [notice, setNotice] = useState("");
	const [retryRevision, setRetryRevision] = useState<number>();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [refresh, setRefresh] = useState(0);
	const lock = useRef(false);
	const visible = !lesson || question !== null;
	const busy = course?.status === "searching" || course?.status === "planning";

	useEffect(() => {
		if (pending) return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout>;
		async function load() {
			try {
				const result = await request<CourseResponse>("/" + id);
				if (cancelled || lock.current) return;
				if (!lesson && result.course.current) {
					const opened = await request<CourseResponse>("/" + id, { action: "open", revision: result.course.revision });
					if (cancelled) return;
					if (!opened.chatId) throw new Error("Couldn’t open the course.");
					router.push("/chat/" + encodeURIComponent(opened.chatId));
					return;
				}
				setCourse(result.course);
				if (result.course.status === "searching" || result.course.status === "planning") timer = setTimeout(load, 1500);
			} catch (e) {
				if (!cancelled && !lock.current) setError(message(e));
			}
		}
		void load();
		return () => { cancelled = true; clearTimeout(timer); };
	}, [id, pending, refresh, visible, lesson, router]);

	async function submit(action: CourseAction) {
		if (!course || lock.current) return;
		lock.current = true;
		setPending(true);
		setNotice("");
		setError("");
		try {
			const result = await request<CourseResponse>("/" + id, { ...action, revision: course.revision });
			setCourse(result.course);
			if (action.action === "note") setNotice("Note saved.");
			if (action.action === "decline") setNotice("Kept your current course and progress.");
			if (action.action === "approve" && course.current && result.course.status === "ready") {
				setNotice("Papers and plan updated.");
				onUpdated?.();
			}
			if (action.action === "open" && result.chatId) router.push("/chat/" + encodeURIComponent(result.chatId));
		} catch (e) {
			setError(message(e));
		} finally {
			lock.current = false;
			setPending(false);
		}
	}

	return <>
		{lesson && <button type="button" onClick={show} aria-haspopup="dialog" title="Papers, course note and history"
			className="lh-no-drag flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium uppercase tracking-wide hover:bg-accent">
			<BookOpenIcon aria-hidden className="size-3.5 text-primary" />
			{error || course?.status === "failed" || course?.status === "stopped" ? "Check course" : busy ? "Researching…" : course?.status === "review" ? (course.draft?.papers.length ? "Review papers" : "Check search") : "Course"}
		</button>}
		{visible && <CourseDialog title="Research course" close={close} back={back}>
			{notice && <p role="status" className="mb-3 rounded-md bg-muted px-3 py-2">{notice}</p>}
			{error && <div className="sticky top-0 bg-card"><Failure error={error} reload={() => { setError(""); setRefresh(v => v + 1); }} /></div>}
			{!course && !error && <p role="status">Loading course…</p>}
			{course && !lesson && course.current && !error && <p role="status">Opening course…</p>}
			{course && (lesson || !course.current) && <fieldset disabled={pending || !!error} className={course.status === "review" && course.draft?.papers.length && !course.current ? "min-w-0 space-y-5" : "min-w-0 space-y-5 pb-5"}>
				<details className="text-sm">
					<summary className="cursor-pointer truncate font-medium">{course.question || course.goal}</summary>
					<p className="mt-2">{course.goal}</p>
					{course.question && <p>{course.question}</p>}
					<p className="text-xs text-muted-foreground">Up to {course.limit} checks per research run · {course.usage.tokens.toLocaleString()} tokens · ${course.usage.cost.toFixed(course.usage.cost === 0 ? 2 : 4)} estimated</p>
				</details>
				{busy && <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 p-3">
					<div role="status"><p>{course.activity || statusTitle[course.status]}</p>
						<p className="text-xs text-muted-foreground">You can close this window while work continues.</p></div>
					<Button variant="outline" onClick={() => submit({ action: "stop" })}>Stop</Button>
				</div>}
				{(course.status === "failed" || course.status === "stopped") && <section className="space-y-3">
					<p role="alert">{course.error || course.activity || "Research stopped."}</p>
					<div className="flex flex-wrap gap-2">
						{retryRevision === course.revision ? <div className="flex flex-wrap items-center gap-2">
							<p role="status">Resume work? Model charges may apply.</p>
							<Button variant="outline" onClick={() => setRetryRevision(undefined)}>Cancel</Button>
							<Button onClick={() => { setRetryRevision(undefined); submit({ action: "retry" }); }}>Confirm retry</Button>
						</div> : <Button onClick={() => setRetryRevision(course.revision)}>Retry</Button>}
						{course.current && <Button variant="outline" onClick={() => submit({ action: "decline" })}>Keep current course</Button>}
					</div>
				</section>}
				{(course.status === "failed" || course.status === "stopped") && course.draft &&
					!!(course.draft.papers.length || course.draft.gaps.length || course.draft.leads?.length || course.draft.searches.length) &&
					<details className="rounded-lg border p-3">
					<summary className="cursor-pointer font-medium">Saved research so far</summary>
					<div className="mt-3"><Evidence course={course} brief={course.draft} draft /></div>
				</details>}
				{course.status === "review" && <ReviewBrief key={course.revision} course={course} submit={submit} />}
				{course.current && <ApprovedCourse course={course} submit={submit} lesson={lesson} question={question ?? ""} />}
			</fieldset>}
		</CourseDialog>}
	</>;
}

export function ApprovedCourse({ course, submit, lesson, question }: {
	course: Course; submit: CourseSubmit; lesson?: CourseBinding; question: string;
}) {
	const edition = course.current!;
	const [followUp, setFollowUp] = useState(question);
	const [limit, setLimit] = useState(String(course.limit));
	const [confirming, setConfirming] = useState(false);
	const history = edition.lessons.flatMap(topic => {
		const entry = course.progress[topic.id];
		return entry ? [{ topic, entry }] : [];
	});
	return <>
		{isCourseHistory(lesson) && <Button onClick={() => submit({ action: "open" })}>Continue course</Button>}
		{course.status !== "ready" && <p className="rounded-md border p-3">The tutor still uses the approved papers from version {edition.version}.</p>}
		{course.status === "ready" && <details open={!!lesson} className="rounded-lg border p-3">
			<summary className="cursor-pointer font-medium">Research this question</summary>
			<form className="mt-2 space-y-2" onSubmit={event => {
			event.preventDefault();
			if (followUp.trim()) setConfirming(true);
		}}>
			<label className="block font-medium"><span className="sr-only">Follow-up question</span>
				<textarea name="question" required maxLength={2000} value={followUp} onChange={event => { setConfirming(false); setFollowUp(event.target.value); }} rows={2}
					placeholder="Would this work for adults learning a language?"
					className="mt-2 block w-full resize-y rounded-md border bg-background p-2 font-normal" />
			</label>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="max-w-sm text-xs text-muted-foreground">Check up to <input type="number" required min={1} max={40} className="w-16 rounded border bg-background p-1" value={limit}
					onChange={event => { setConfirming(false); setLimit(event.target.value); }} /> papers. Review additions before they change your plan. Model charges may apply.</p>
				{confirming ? <ConfirmSearch limit={Number(limit)} cancel={() => setConfirming(false)}
					confirm={() => { setConfirming(false); submit({ action: "expand", question: followUp.trim(), ...(Number(limit) !== course.limit && { limit: Number(limit) }) }); }} /> :
					<Button type="submit" disabled={!followUp.trim()} variant="outline" size="sm">Search for papers</Button>}
			</div>
		</form></details>}
		<form key={course.note} className="space-y-2" onSubmit={event => {
			event.preventDefault();
			const data = new FormData(event.currentTarget);
			submit({ action: "note", note: String(data.get("note") ?? "").trim() });
		}}>
			<label className="block font-medium">Course note
				<textarea name="note" maxLength={2000} defaultValue={course.note} rows={2}
					placeholder="What do you want to remember?"
					className="mt-2 block w-full resize-y rounded-md border bg-background p-2 font-normal" />
			</label>
			<Button type="submit" size="sm">Save note</Button>
		</form>
		{history.length > 0 && <details className="rounded-lg border p-3">
			<summary className="cursor-pointer font-medium">Course history · Read only</summary>
			{history.map(({ topic, entry }) => {
				return <div key={topic.id} className="mt-3 border-t pt-3">
					<a className="font-medium text-primary underline" href={"/chat/" + encodeURIComponent(entry.chatId)}>{topic.title}</a>
					{entry.done && <span className="text-xs text-muted-foreground"> · Completed</span>}
					{entry.note && <p className="whitespace-pre-line text-sm">{entry.note}</p>}
				</div>;
			})}
		</details>}
		<details className="rounded-lg border p-3">
			<summary className="cursor-pointer font-medium">Approved papers and gaps ({edition.brief.papers.length}) · Version {edition.version}</summary>
			<div className="mt-3"><Evidence brief={edition.brief} course={course} check={confirming ? undefined : submit} /></div>
		</details>
	</>;
}
