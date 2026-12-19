"use client";

import { useState } from "react";
import type { Brief, Course, CourseAction, Lesson, Paper } from "@/src/core";
import { PaperCitation } from "./paper-citation";
import { Button } from "./ui/button";

export type CourseSubmit = (action: CourseAction) => void;

function Citation({ course, paper, draft, title }: { course: Course; paper: Paper; draft: boolean; title?: boolean }) {
	const version = draft ? "draft=" + course.revision : "v=" + course.current!.version;
	const href = `/api/research/${course.id}/papers/${paper.id}?${version}&page=${paper.page}`;
	return <PaperCitation href={href}>
		{title && paper.title + " · "}{paper.format === "pdf" ? "Page" : "Section"} {paper.page}
	</PaperCitation>;
}

function Publication({ url, label }: { url?: string; label: string }) {
	if (!url || !/^https?:\/\//i.test(url)) return <>{label}</>;
	return <a className="underline underline-offset-2" href={url} target="_blank" rel="noopener noreferrer">{label}</a>;
}

export function Evidence({ course, brief, draft = false, exclude, toggle }: {
	course: Course; brief: Brief; draft?: boolean; exclude?: string[]; toggle?: (id: string) => void;
}) {
	return <div className="space-y-4">
		{brief.summary && <p className="whitespace-pre-line">{brief.summary}</p>}
		{brief.conflicts.length > 0 && <section>
			<h4 className="font-semibold">Where findings disagree</h4>
			<ul className="list-disc space-y-1 pl-5">{brief.conflicts.map((item, i) => <li key={i}>{item}</li>)}</ul>
		</section>}
		{brief.gaps.length > 0 && <section className="space-y-1 rounded-lg bg-muted/60 p-3">
			<h4 className="font-semibold">Gaps and exclusions</h4>
			<ul className="space-y-2">{brief.gaps.map((gap, i) => <li key={i}>
				<strong className="font-medium"><Publication url={gap.url} label={gap.title} /></strong>
				<p className="text-muted-foreground">{gap.reason}</p>
			</li>)}</ul>
		</section>}
		{brief.papers.length === 0 && <p role="status" className="rounded-lg border p-3">
			{course.current ? "No new papers met the criteria. Your course hasn’t changed." : "No eligible full texts yet. Adjust the question to search again."}
		</p>}
		<ol className="divide-y">
			{brief.papers.map((paper, i) => <li key={paper.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
				<div className="flex items-start gap-3">
					<div className="mr-auto">
						<h4 className="font-semibold">{i + 1}. {paper.title}</h4>
						<p className="text-xs text-muted-foreground">{paper.kind === "review" ? "Review" : "Study"} · {paper.journal} · {paper.year}</p>
					</div>
					{toggle && <label className="flex cursor-pointer items-center gap-1.5 text-xs">
						<input type="checkbox" checked={exclude?.includes(paper.id)} onChange={() => toggle(paper.id)} aria-label={"Exclude " + paper.title} />
						Exclude
					</label>}
				</div>
				<p>{paper.finding}</p>
				<p className="text-muted-foreground"><strong className="font-medium text-foreground">Limitations</strong> · {paper.limitations}</p>
				<blockquote className="border-l-2 pl-3 text-muted-foreground">“{paper.quote}”{" "}
					<Citation course={course} paper={paper} draft={draft} />
				</blockquote>
				<details className="text-xs">
					<summary className="cursor-pointer font-medium">Methods and publication details</summary>
					<div className="mt-2 space-y-1">
						<p>{paper.population} · {paper.design}</p>
						<p>{paper.reviewEvidence}</p>
						<p><Publication url={paper.url} label={paper.doi || "Publisher"} /> · Accessed {paper.accessed}</p>
					</div>
				</details>
			</li>)}
		</ol>
		{brief.searches.length > 0 && <details className="text-xs">
			<summary className="cursor-pointer font-medium">Search history ({brief.searches.length})</summary>
			<ul className="mt-2 list-disc space-y-1 pl-5">{brief.searches.map((item, i) => <li key={i}>{item}</li>)}</ul>
		</details>}
	</div>;
}

export function Roadmap({ course, lessons, submit, activeId }: {
	course: Course; lessons: Lesson[]; submit?: CourseSubmit; activeId?: string;
}) {
	return <ol className="divide-y">
		{lessons.map((lesson, i) => {
			const progress = course.progress[lesson.id];
			const active = activeId === lesson.id;
			const sources = lesson.paperIds.map(id => course.current?.brief.papers.find(p => p.id === id) ?? (submit ? undefined : course.draft?.papers.find(p => p.id === id)));
			return <li key={lesson.id} aria-current={active ? "step" : undefined} className="flex flex-wrap items-start gap-3 py-4">
				<div className="min-w-[12rem] flex-1 space-y-1.5">
					<div className="text-xs text-muted-foreground">
						Lesson {i + 1}{active ? " · Here now" : lesson.id === course.lastLesson ? " · Last opened" : ""}
						{progress?.done && " · Completed"}
					</div>
					<h4 className="font-semibold">{lesson.title}</h4>
					<p>{lesson.goal}</p>
					{lesson.requires.length > 0 && <p className="text-xs text-muted-foreground">
						First study {lesson.requires.map(id => lessons.find(l => l.id === id)?.title ?? id).join(", ")}
					</p>}
					{sources.map(paper => paper && <p key={paper.id} className="text-xs">
						<Citation course={course} paper={paper} title draft={!course.current?.brief.papers.includes(paper)} />
					</p>)}
					{progress?.note && <p className="whitespace-pre-line text-xs text-muted-foreground">Your note · {progress.note}</p>}
				</div>
				{submit && !active && <Button variant={progress?.done ? "outline" : "default"} size="sm"
					onClick={() => submit({ action: "open", lessonId: lesson.id })}>{progress?.chatId ? "Resume" : "Start lesson"}</Button>}
			</li>;
		})}
	</ol>;
}

export function ReviewBrief({ course, submit }: { course: Course; submit: CourseSubmit }) {
	const [exclude, setExclude] = useState<string[]>([]);
	const [question, setQuestion] = useState("");
	const draft = course.draft;
	if (!draft) return <p role="alert">This brief is unavailable. Reload the course.</p>;
	const changed = !!(exclude.length || question.trim());
	const preview = !!course.current;
	const sameRoadmap = course.proposed?.length === course.current?.lessons.length && course.proposed?.every((lesson, i) => {
		const old = course.current?.lessons[i];
		return old && old.id === lesson.id && old.title === lesson.title && old.goal === lesson.goal
			&& old.requires.join() === lesson.requires.join() && old.paperIds.join() === lesson.paperIds.join();
	});
	return <section className="space-y-4">
		<h3 className="text-lg font-semibold">{preview ? "Proposed additions" : "Review the research brief"}</h3>
		<Evidence course={course} brief={draft} draft exclude={exclude}
			toggle={preview ? undefined : id => setExclude(ids => ids.includes(id) ? ids.filter(p => p !== id) : [...ids, id])} />
		{preview ? <>
			{course.changes && <p className="whitespace-pre-line">{course.changes}</p>}
			{!course.proposed?.length && draft.papers.length > 0 && <p role="alert">The updated roadmap is unavailable. Reload the course.</p>}
			{sameRoadmap && <p>The roadmap would stay the same.</p>}
			{!!course.proposed?.length && !sameRoadmap && <>
				<h4 className="font-semibold">Proposed roadmap</h4>
				<Roadmap course={course} lessons={course.proposed} />
			</>}
		</> : <form className="space-y-2 rounded-lg border p-3" onSubmit={event => {
			event.preventDefault();
			if (changed) submit({ action: "adjust", question: question.trim(), exclude });
		}}>
			<label className="block font-medium">Narrow the scope or ask for another search
				<textarea maxLength={2000} className="mt-2 block w-full resize-y rounded-md border bg-background p-2 font-normal"
					placeholder="Focus on children and recall after five weeks" rows={2}
					value={question} onChange={event => setQuestion(event.target.value)} />
			</label>
			<Button type="submit" variant="outline" size="sm" disabled={!changed}>
				{question.trim() ? "Update and search" : "Apply exclusions"}{exclude.length > 0 && " (" + exclude.length + ")"}
			</Button>
		</form>}
		{changed && <p role="status">Apply your edits before approving this brief.</p>}
		{!preview && draft.gaps.length > 0 && draft.papers.length > 0 && <p>Only topics supported by these papers will become lessons.</p>}
		<div className="flex flex-wrap gap-2">
			<Button disabled={!draft.papers.length || changed || (preview && !course.proposed?.length)} onClick={() => submit({ action: "approve" })}>
				{preview ? "Approve changes" : "Approve and build roadmap"}
			</Button>
			{preview && <Button variant="outline" onClick={() => submit({ action: "decline" })}>Keep current course</Button>}
		</div>
	</section>;
}
