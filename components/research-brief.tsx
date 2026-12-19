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

function SavedTitles({ course, brief, submit }: { course: Course; brief: Brief; submit?: CourseSubmit }) {
	const available = brief.leads!.filter(p => p.availability !== "unavailable").length;
	const [count, setCount] = useState(String(Math.min(20, available)));
	const [confirm, setConfirm] = useState(false);
	if (!available) return <p>No more titles have a supported open copy. Try a new search.</p>;
	const n = Number(count);
	const valid = Number.isInteger(n) && n > 0 && n <= available;
	return <div className="my-3 space-y-2 rounded-lg border p-3">
		<p>Check saved titles without another search. We try likely open copies first. You review any additions.</p>
		<div className="flex flex-wrap items-center gap-2">
			<label>Titles to check <input type="number" min={1} max={available} value={count} className="w-20 rounded border bg-background p-1"
				onChange={event => { setConfirm(false); setCount(event.target.value); }} /></label>
			<Button type="button" variant="outline" size="sm" onClick={() => { setConfirm(false); setCount(String(available)); }}>Select all ({available})</Button>
		</div>
		<p className="text-sm text-muted-foreground">{valid && course.costPerCheck
			? "Rough estimate from past course costs · $" + (course.costPerCheck * n).toFixed(2) + ". Actual charges vary."
			: "Model use can cost money or use your plan quota. Larger batches can cost more."}</p>
		{!submit ? <p>Finish your edits or cancel the pending search first.</p>
			: confirm && valid ? <ConfirmSearch limit={n} cancel={() => setConfirm(false)} confirm={() => {
				setConfirm(false);
				submit({ action: "checkLeads", limit: n });
			}} /> : <Button type="button" disabled={!valid} onClick={() => setConfirm(true)}>Check saved titles</Button>}
	</div>;
}

export function Evidence({ course, brief, draft = false, exclude, toggle, check }: {
	check?: CourseSubmit;
	course: Course; brief: Brief; draft?: boolean; exclude?: string[]; toggle?: (id: string) => void;
}) {
	const [allLeads, setAllLeads] = useState(false);
	const comparison = brief.gaps.find(g => g.stage === "comparison");
	const coverage = brief.gaps.filter(g => g.stage === "coverage" && !g.reason.startsWith("No new verified"));
	const details = !brief.papers.length ? brief.gaps : brief.gaps.filter(g => g.stage !== "comparison" && !coverage.includes(g));
	return <div className="space-y-4">
		{brief.papers.length > 0 && brief.summary && <section>
			<h4 className="font-semibold">Summary</h4>
			<p className="whitespace-pre-line">{brief.summary}</p>
		</section>}
		{brief.conflicts.length > 0 && <section>
			<h4 className="font-semibold">Where findings disagree</h4>
			<ul className="list-disc space-y-1 pl-5">{brief.conflicts.map((item, i) => <li key={i}>{item}</li>)}</ul>
		</section>}
		{brief.papers.length > 0 && coverage.length > 0 && <section>
			<h4 className="font-semibold">{comparison ? "Earlier gaps to recheck" : draft && course.reviewNote ? "Earlier unanswered questions" : "Still unanswered"}</h4>
			<ul className="list-disc space-y-1 pl-5">{coverage.map((g, i) => <li key={i}>{g.reason}</li>)}</ul>
		</section>}
		{comparison && <p role="status">{comparison.reason}</p>}
		{draft && course.status !== "review" && brief.checkWarning && <p role="status">{brief.checkWarning}</p>}
		{draft && !!brief.unavailable?.length && <p role="status">Some searches couldn’t reach {brief.unavailable.join(", ")}.</p>}
		{brief.papers.length > 0 && <ol className="divide-y">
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
						<p><Publication url={paper.url} label={paper.doi || "Publisher"} /> · Accessed {paper.accessed.split("T")[0]}</p>
					</div>
				</details>
			</li>)}
		</ol>}
		{!!brief.leads?.length && <details>
			<summary className="cursor-pointer font-medium">Other possible sources ({brief.leads.length})</summary>
			<p className="text-sm text-muted-foreground">These titles are unverified. Lessons won’t use them. Search found these titles, but they haven’t passed full-text and evidence checks. Checked papers that didn’t qualify are listed under Gaps and exclusions.</p>
			{(draft ? course.status === "review" : course.status === "ready") && <SavedTitles key={course.revision} course={course} brief={brief} submit={check} />}
			<ul className="space-y-2 py-2">{brief.leads.slice(0, allLeads ? undefined : 10).map(item => <li key={item.doi}>
				<Publication url={"https://doi.org/" + item.doi} label={item.title} />
				<p className="text-xs text-muted-foreground">{item.availability === "ready" ? "Open copy likely · evidence unchecked" : item.availability === "unavailable" ? "No supported open copy found" : "Full-text access unchecked"}</p>
			</li>)}</ul>
			{brief.leads.length > 10 && <Button variant="outline" type="button" onClick={() => setAllLeads(!allLeads)}>
				{allLeads ? "Show fewer" : "Show all " + brief.leads.length}
			</Button>}
		</details>}
		{details.length > 0 && <details className="space-y-2">
			<summary className="cursor-pointer font-medium">Gaps and exclusions ({details.length})</summary>
			<ul className="space-y-2">{details.map((gap, i) => <li key={i}>
				<strong className="font-medium"><Publication url={gap.url} label={gap.title} /></strong>
				<p className="text-muted-foreground">{gap.reason}</p>
			</li>)}</ul>
		</details>}
		{brief.searches.length > 0 && <details>
			<summary className="cursor-pointer font-medium">Search history ({brief.searches.length})</summary>
			<ul className="mt-2 list-disc space-y-1 pl-5 text-xs">{brief.searches.map((item, i) => <li key={i}>{item}</li>)}</ul>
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

export function ConfirmSearch({ limit, cancel, confirm }: {
	limit: number; cancel: () => void; confirm: () => void;
}) {
	return <div className="flex flex-wrap items-center gap-2">
		<p role="status">Check up to {limit} papers? Model charges may apply.</p>
		<Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
		<Button type="button" onClick={confirm}>Confirm search</Button>
	</div>;
}

export function ReviewBrief({ course, submit }: { course: Course; submit: CourseSubmit }) {
	const [exclude, setExclude] = useState<string[]>([]);
	const [question, setQuestion] = useState("");
	const [limit, setLimit] = useState(String(course.limit));
	const [confirming, setConfirming] = useState(false);
	const [retrying, setRetrying] = useState(false);
	const draft = course.draft;
	if (!draft) return <p role="alert">This brief is unavailable. Reload the course.</p>;
	const changed = !!(exclude.length || question.trim());
	const preview = !!course.current;
	const confirmation = <ConfirmSearch limit={Number(limit)} cancel={() => setConfirming(false)} confirm={() => {
		setConfirming(false);
		submit(draft.papers.length ? { action: "adjust", question: question.trim(), exclude, ...(Number(limit) !== course.limit && { limit: Number(limit) }) }
			: { action: "retry", limit: Number(limit), question: question.trim() });
	}} />;
	if (!draft.papers.length) return <section className="space-y-4">
		<div role="status" className="space-y-1">
			<h3 className="text-lg font-semibold">{course.activity === "All papers excluded" ? "All papers excluded" : preview ? "No new verified papers" : "No verified papers yet"}</h3>
			<p>{course.emptyReason ?? "No eligible full texts yet. Try a broader question or search again."}</p>
			{draft.checked !== undefined && <p className="text-sm text-muted-foreground">{draft.checked} checked · {course.activity === "All papers excluded" ? "0 included" : "0 verified"}</p>}
			{preview && <p>Your lessons and progress are unchanged.</p>}
		</div>
		<form className="space-y-3" onSubmit={event => {
			event.preventDefault();
			setConfirming(true);
		}}>
			<label className="flex items-center gap-2">Check up to
				<input type="number" min={1} max={40} required value={limit} onChange={event => { setConfirming(false); setLimit(event.target.value); }}
					className="w-16 rounded border bg-background px-2 py-1" /> papers
			</label>
			<label className="block">Change the focus (optional)
				<textarea placeholder="Enter a new question" maxLength={2000} className="mt-2 block w-full rounded-md border bg-background p-2"
					value={question} onChange={event => { setConfirming(false); setRetrying(false); setQuestion(event.target.value); }} />
			</label>
			<p className="text-xs text-muted-foreground">More checks can increase model charges. Estimated cost so far · ${course.usage.cost.toFixed(course.usage.cost === 0 ? 2 : 4)}</p>
			<div className="flex flex-wrap gap-2">
				{confirming ? confirmation : <Button type="submit">Search again</Button>}
				{preview && <Button type="button" variant="outline" onClick={() => submit({ action: "decline" })}>Keep current course</Button>}
			</div>
		</form>
		<Evidence course={course} brief={draft} draft check={changed || confirming ? undefined : submit} />
	</section>;
	const sameRoadmap = course.proposed?.length === course.current?.lessons.length && course.proposed?.every((lesson, i) => {
		const old = course.current?.lessons[i];
		return old && old.id === lesson.id && old.title === lesson.title && old.goal === lesson.goal
			&& old.requires.join() === lesson.requires.join() && old.paperIds.join() === lesson.paperIds.join();
	});
	return <section className="space-y-4">
		<h3 className="text-lg font-semibold">{preview ? "Proposed additions" : "Review the research brief"}</h3>
		{course.reviewNote && <p role="status" className="rounded-md border p-3 font-medium">{course.reviewNote}</p>}
		<p>{draft.papers.length} verified {draft.papers.length === 1 ? "paper" : "papers"}{draft.checked !== undefined && " from " + draft.checked + " checked"}. Review the findings before approving.</p>
		{draft.checkWarning && <div className="space-y-2 rounded-lg border bg-muted/50 p-3">
			<p role="status">{draft.checkWarning}</p>
			{!!draft.retryCount && changed && <p className="text-sm">Apply or undo your edits before retrying.</p>}
			{!!draft.retryCount && (retrying ? <div className="flex flex-wrap items-center gap-2">
				<p>Retry up to {draft.retryCount} {draft.retryCount === 1 ? "paper" : "papers"}? Model charges may apply.</p>
				<Button variant="outline" onClick={() => setRetrying(false)}>Cancel</Button>
				<Button onClick={() => { setRetrying(false); submit({ action: "retryChecks" }); }}>Confirm retry</Button>
			</div> : <Button disabled={changed} variant="outline" onClick={() => setRetrying(true)}>Retry incomplete checks ({draft.retryCount})</Button>)}
		</div>}
		<Evidence course={course} brief={draft} draft check={changed || confirming || retrying ? undefined : submit} exclude={exclude}
			toggle={preview ? undefined : id => {
				setConfirming(false);
				setRetrying(false);
				setExclude(ids => ids.includes(id) ? ids.filter(p => p !== id) : [...ids, id]);
			}} />
		{preview ? <>
			{course.changes && <p className="whitespace-pre-line">{course.changes}</p>}
			{!course.proposed?.length && draft.papers.length > 0 && <p role="alert">The updated roadmap is unavailable. Reload the course.</p>}
			{sameRoadmap && <p>The roadmap would stay the same.</p>}
			{!!course.proposed?.length && !sameRoadmap && <>
				<h4 className="font-semibold">Proposed roadmap</h4>
				<Roadmap course={course} lessons={course.proposed} />
			</>}
		</> : <div className="space-y-2 rounded-lg border p-3">
			<label className="block font-medium">Narrow the scope or ask for another search
				<textarea maxLength={2000} className="mt-2 block w-full resize-y rounded-md border bg-background p-2 font-normal"
					placeholder="Focus on children and recall after five weeks" rows={2}
					value={question} onChange={event => { setConfirming(false); setRetrying(false); setQuestion(event.target.value); }} />
			</label>
			{question.trim() && <label>Check up to <input className="w-16 rounded border bg-background p-1" type="number" min={1} max={40} value={limit}
				onChange={event => { setConfirming(false); setLimit(event.target.value); }} /> more papers</label>}
			<p className="text-xs text-muted-foreground">A new search keeps selected papers and may incur model charges.</p>
		</div>}
		{!preview && draft.gaps.length > 0 && draft.papers.length > 0 && <p>Only topics supported by these papers will become lessons.</p>}
		<div className="sticky bottom-0 flex flex-wrap gap-2 border-t bg-card py-3">
			{!!draft.retryCount && !changed && <p className="w-full text-xs text-muted-foreground">Approving now ends the remaining checks. Only verified papers will be used.</p>}
			{changed && !confirming && <p className="w-full text-xs text-muted-foreground">Apply or undo your edits before approving.</p>}
			{confirming ? confirmation : changed ? <Button disabled={!!question.trim() && (!Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 40)} variant="outline" onClick={() => {
				if (question.trim()) setConfirming(true);
				else submit({ action: "adjust", question: "", exclude });
			}}>
				{question.trim() ? "Update and search" : "Apply exclusions"}{exclude.length > 0 && " (" + exclude.length + ")"}
			</Button> : <Button disabled={retrying || (preview && !course.proposed?.length)} onClick={() => submit({ action: "approve" })}>
				{preview ? "Approve changes" : "Approve and build roadmap"}
			</Button>}
			{preview && <Button variant="outline" onClick={() => submit({ action: "decline" })}>Keep current course</Button>}
		</div>
	</section>;
}
