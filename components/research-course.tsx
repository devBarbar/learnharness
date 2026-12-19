"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, BookOpenIcon, LibraryBigIcon, XIcon } from "lucide-react";
import type { Course, CourseAction, CourseBinding, CourseResponse } from "@/src/core";
import { HostDialog } from "./host-dialog";
import { stashOpeningPrompt } from "./opening-prompt";
import { Evidence, ReviewBrief, Roadmap, type CourseSubmit } from "./research-brief";
import { Button } from "./ui/button";

const statusTitle = {
	searching: "Searching papers",
	planning: "Building roadmap",
	review: "Ready for review",
	ready: "Ready to study",
	stopped: "Stopped",
	failed: "Needs attention",
};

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
		<div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-5 [overflow-wrap:anywhere] sm:px-7">{children}</div>
	</HostDialog>;
}

export function ResearchCourses({ topic, disabled, onSetup }: { topic: string; disabled: boolean; onSetup?: () => void }) {
	const [open, setOpen] = useState(false);
	return <>
		<button type="button" className="flex items-center gap-2 rounded-full border bg-card px-3 py-2 font-ui text-xs font-medium shadow-sm enabled:cursor-pointer enabled:hover:bg-accent"
			disabled={disabled} onClick={() => setOpen(true)} aria-haspopup="dialog">
			<LibraryBigIcon className="size-4" aria-hidden /> Research courses
		</button>
		{open && <Library topic={topic} close={() => setOpen(false)} onSetup={onSetup} />}
	</>;
}

function Library({ topic, close, onSetup }: { topic: string; close: () => void; onSetup?: () => void }) {
	const [goal, setGoal] = useState(topic);
	const [limit, setLimit] = useState("6");
	const [courses, setCourses] = useState<Course[]>();
	const [selected, setSelected] = useState<Course>();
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
		<form className="space-y-4" onSubmit={event => { event.preventDefault(); void start(); }}>
			<label className="block text-lg font-semibold">What do you want to understand?
				<textarea value={goal} onChange={event => setGoal(event.target.value)} required maxLength={2000}
					className="mt-2 block w-full resize-y rounded-md border bg-background p-3 text-sm font-normal"
					placeholder="How long do the benefits of retrieval practice last?" rows={3} />
			</label>
			<p>Search selected PLOS and Frontiers journals for peer-reviewed studies and reviews. Check the full texts and gaps before building your roadmap.</p>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<label className="flex items-center gap-2">Candidate limit per search
					<input type="number" min={1} max={20} step={1} required value={limit} onChange={event => setLimit(event.target.value)}
						className="w-16 rounded border bg-background px-2 py-1" />
				</label>
				<Button type="submit" disabled={!goal.trim() || goal.length > 2000 || pending}>
					{pending ? "Starting…" : onSetup ? "Set up models" : "Start research"}
				</Button>
			</div>
			<p className="text-xs text-muted-foreground">Searches share your topic with scholarly services and your configured model provider. Provider charges may apply. The limit applies to candidate downloads. Costs vary by provider.</p>
		</form>
		{error && <Failure error={error} reload={() => { setError(""); setRefresh(v => v + 1); }} />}
		<section className="mt-6 border-t pt-4">
			<h3 className="mb-2 font-medium">Saved courses</h3>
			{!courses && !error && <p role="status">Loading…</p>}
			{courses?.length === 0 && <p className="text-muted-foreground">Your briefs and lessons will appear here.</p>}
			{courses?.map(course => <button key={course.id} disabled={pending} onClick={() => setSelected(course)}
				className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-3 text-left hover:bg-accent">
				<span className="line-clamp-2">{course.goal}</span>
				<span className="shrink-0 text-xs text-muted-foreground">{statusTitle[course.status]}</span>
			</button>)}
		</section>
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
}

export function CoursePanel({ id, initial, back, close, lesson, question, show }: PanelProps) {
	const router = useRouter();
	const [course, setCourse] = useState(initial);
	const [notice, setNotice] = useState("");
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
				setCourse(result.course);
				if (result.course.status === "searching" || result.course.status === "planning") timer = setTimeout(load, 1500);
			} catch (e) {
				if (!cancelled && !lock.current) setError(message(e));
			}
		}
		void load();
		return () => { cancelled = true; clearTimeout(timer); };
	}, [id, pending, refresh, visible]);

	async function submit(action: CourseAction) {
		if (!course || lock.current) return;
		lock.current = true;
		setPending(true);
		setNotice("");
		setError("");
		try {
			const result = await request<CourseResponse>("/" + id, { ...action, revision: course.revision });
			setCourse(result.course);
			if (action.action === "progress") setNotice("Progress saved.");
			if (action.action === "decline") setNotice("Kept your current course and progress.");
			if (action.action === "approve" && course.current) setNotice(lesson ? "Papers and roadmap updated. You can ask the question again in this lesson." : "Papers and roadmap updated.");
			if (action.action === "open") {
				if (!result.chatId || !/^[\w-]+$/.test(result.chatId)) throw new Error("Couldn’t open the lesson.");
				if (result.opening && !stashOpeningPrompt(result.chatId, result.opening)) throw new Error("Couldn’t save the opening prompt. Reopen this lesson to retry.");
				router.push("/chat/" + result.chatId);
			}
		} catch (e) {
			setError(message(e));
		} finally {
			lock.current = false;
			setPending(false);
		}
	}

	return <>
		{lesson && <button type="button" onClick={show} aria-haspopup="dialog" title="Roadmap, papers and progress"
			className="lh-no-drag flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium uppercase tracking-wide hover:bg-accent">
			<BookOpenIcon aria-hidden className="size-3.5 text-primary" />
			{error || course?.status === "failed" || course?.status === "stopped" ? "Check course" : busy ? "Researching…" : course?.status === "review" ? "Review papers" : "Course"}
		</button>}
		{visible && <CourseDialog title={lesson ? "Lesson and course" : "Research course"} close={close} back={back}>
			{notice && <p role="status" className="mb-3 rounded-md bg-muted px-3 py-2">{notice}</p>}
			{error && <div className="sticky top-0 bg-card"><Failure error={error} reload={() => { setError(""); setRefresh(v => v + 1); }} /></div>}
			{!course && !error && <p role="status">Loading course…</p>}
			{course && <fieldset disabled={pending || !!error} className="min-w-0 space-y-5">
				<div className="space-y-1">
					<h3 className="text-lg font-semibold">{course.goal}</h3>
					<p role="status" className="text-xs text-muted-foreground">{statusTitle[course.status]} · Up to {course.limit} candidates per search · {course.usage.tokens.toLocaleString()} tokens · ${course.usage.cost.toFixed(4)} estimated</p>
					{course.question && course.status !== "ready" && <p>{course.question}</p>}
				</div>
				{busy && <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 p-3">
					<div role="status"><p>{course.activity || statusTitle[course.status]}</p>
						<p className="text-xs text-muted-foreground">You can close this window while work continues.</p></div>
					<Button variant="outline" onClick={() => submit({ action: "stop" })}>Stop</Button>
				</div>}
				{(course.status === "failed" || course.status === "stopped") && <section className="space-y-3">
					<p role="alert">{course.error || course.activity || "Research stopped."}</p>
					<div className="flex flex-wrap gap-2">
						<Button onClick={() => submit({ action: "retry" })}>Retry</Button>
						{course.current && <Button variant="outline" onClick={() => submit({ action: "decline" })}>Keep current course</Button>}
					</div>
				</section>}
				{(course.status === "failed" || course.status === "stopped") && course.draft && <details className="rounded-lg border p-3">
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
	const progress = lesson && course.progress[lesson.lessonId];
	const complete = edition.lessons.filter(l => course.progress[l.id]?.done).length;
	return <>
		{course.status !== "ready" && <p className="rounded-md border p-3">Lessons still use the approved papers from version {edition.version}. Your progress is saved separately.</p>}
		{course.status === "ready" && <details open={!!lesson} className="rounded-lg border p-3">
			<summary className="cursor-pointer font-medium">Research this question</summary>
			<form className="mt-2 space-y-2" onSubmit={event => {
			event.preventDefault();
			if (followUp.trim()) submit({ action: "expand", question: followUp.trim() });
		}}>
			<label className="block font-medium"><span className="sr-only">Follow-up question</span>
				<textarea name="question" required maxLength={2000} value={followUp} onChange={event => setFollowUp(event.target.value)} rows={2}
					placeholder="Would this work for adults learning a language?"
					className="mt-2 block w-full resize-y rounded-md border bg-background p-2 font-normal" />
			</label>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="max-w-sm text-xs text-muted-foreground">Review additions before they affect lessons. Provider charges may apply.</p>
				<Button type="submit" disabled={!followUp.trim()} variant="outline" size="sm">Search for papers</Button>
			</div>
		</form></details>}
		{lesson && <form key={JSON.stringify([progress?.note, progress?.done])} className="space-y-2" onSubmit={event => {
			event.preventDefault();
			const data = new FormData(event.currentTarget);
			submit({ action: "progress", lessonId: lesson.lessonId, note: String(data.get("note") ?? "").trim(), done: data.has("done") });
		}}>
			<label className="block font-medium">Your progress in this lesson
				<textarea name="note" maxLength={2000} defaultValue={progress?.note} rows={2}
					placeholder="What can you explain? What is still unclear?"
					className="mt-2 block w-full resize-y rounded-md border bg-background p-2 font-normal" />
			</label>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<label className="flex items-center gap-2"><input name="done" type="checkbox" defaultChecked={progress?.done} /> Lesson complete</label>
				<Button type="submit" size="sm">Save progress</Button>
			</div>
		</form>}
		<section className="border-t pt-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-lg font-semibold">Roadmap</h3>
				<span className="text-xs text-muted-foreground">Version {edition.version} · {complete} of {edition.lessons.length} complete</span>
			</div>
			<Roadmap course={course} lessons={edition.lessons} submit={submit} activeId={lesson?.lessonId} />
		</section>
		<details className="rounded-lg border p-3">
			<summary className="cursor-pointer font-medium">Approved papers and gaps ({edition.brief.papers.length})</summary>
			<div className="mt-3"><Evidence brief={edition.brief} course={course} /></div>
		</details>
	</>;
}
