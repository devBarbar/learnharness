"use client";

import { useEffect, useRef } from "react";
import type { PlanReadiness, ReadinessLevel, TopicReadiness } from "@/src/core";

const labels = {
	confirmed: "Confirmed", recheck: "Recheck", weak: "Needs work", unscored: "Unscored",
} satisfies Record<ReadinessLevel, string>;

export function gradeLabel(topic: TopicReadiness) {
	return topic.score === undefined ? topic.practice ? "Practice only" : "Unscored"
		: topic.score + "% · " + labels[topic.level];
}

/** Say what a mark rests on, in the plan and in Progress alike. */
export function readinessNote({ struggling, level }: TopicReadiness) {
	return struggling ? "Recent difficulty or help recorded. Any score shown is from your last independent check."
		: level === "confirmed" ? "You solved a fresh problem without help after at least a day."
		: level === "recheck" ? "You solved it without help. Check again after a delay to confirm it."
		: level === "weak" ? "Your last independent answer was incomplete or incorrect."
		: "No scored independent check yet. Practice does not count towards readiness.";
}

export type PlanPage = { list: boolean; id?: string };
const format = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function TopicDetails({ topic }: { topic: TopicReadiness }) {
	const { level, change } = topic;
	return <div className="rn-detail">
		<h3>{topic.title}</h3>
		<div className="rn-grade" data-grade={level}>{gradeLabel(topic)}</div>
		{change !== undefined && <p>{change > 0 ? "+" : ""}{change} percentage points from the starting check</p>}
		<p>{readinessNote(topic)}</p>
		<div className="rn-next"><strong>Next · {topic.next}</strong>
			{topic.due !== undefined && <div>{topic.due <= Date.now() ? "Available now" : format(topic.due)}</div>}
			{topic.reason && <p>{topic.reason}</p>}
		</div>
		<h4>Evidence</h4>
		{topic.practice > 0 && <p>Practice answers · {topic.practice}{topic.latest && " · Latest " + topic.latest}</p>}
		{!topic.attempts.length && <p>No checkpoint results yet.</p>}
		{topic.attempts.map((a, i) => <div key={i} className="rn-row">
			<div><strong>{a.kind}</strong><small>{format(a.at)}</small></div>
			<div>{a.score !== undefined && <strong>{a.score}%</strong>}<small>{a.result}</small></div>
		</div>)}
	</div>;
}

export function ReadinessPanel({ report, current, page, change, study, link, follow, stale }: {
	report: PlanReadiness; current?: string | null; page: PlanPage; change: (next: PlanPage) => void;
	stale?: boolean; study?: () => void; link?: (id: string) => { href: string; label: string } | undefined; follow?: (href: string) => void;
}) {
	const topics = report.topics.filter(t => !t.mock);
	const selected = report.topics.find(t => t.id === page.id);
	const destination = selected && link?.(selected.id);
	const weak = report.topics.find(t => t.id === report.weakest);
	const active = report.topics.find(t => t.id === current);
	const back = useRef<HTMLButtonElement>(null);
	const open = page.list || !!selected;
	useEffect(() => {
		if (open && back.current) {
			back.current.closest(".rn-panel")?.scrollTo?.(0, 0);
			back.current.focus();
		}
	}, [open, page.id]);
	const confirmed = topics.filter(t => t.level === "confirmed").length;
	const scored = topics.filter(t => t.score !== undefined).length;
	const summary = <span><strong>{confirmed} of {topics.length} confirmed</strong> · {scored} scored</span>;
	return <div className="rn-panel" data-open={open}>
		<div className="rn-inner">
			<div className="rn-head">
				{open ? <button type="button" ref={back} onClick={() => change({ list: !!selected && page.list })}>
					‹ {selected && page.list ? "All topics" : "Map"}</button> : summary}
				{open ? summary : <button type="button" onClick={() => change({ list: true })}>All topics ›</button>}
			</div>
			{stale && <p role="status">Grades could be out of date. Reconnecting…</p>}
			{!selected && <>
				<div className="rn-strip" aria-hidden="true">{topics.map(t => <i key={t.id} data-grade={t.level} />)}</div>
				<div className="rn-key">{Object.entries(labels).map(([level, label]) =>
					<span key={level}><i data-grade={level} />{label}</span>)}</div>
			</>}
			{!open && active && <button type="button" className="rn-current" onClick={() => change({ list: false, id: active.id })}>
				<strong>Current</strong> · {active.title} ›</button>}
			{selected ? <>
				<TopicDetails topic={selected} />
				{destination && <a className="rn-jump" href={destination.href} onClick={e => {
					if (follow && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); follow(destination.href); }
				}}>{destination.label} →</a>}
			</> : page.list && <>
				<p>Confirmed means you solved a fresh problem without help after at least a day. Mock exams are separate.</p>
				{report.topics.map(t => <button type="button" key={t.id} className="rn-row"
					onClick={() => change({ list: true, id: t.id })}>
					<span>{t.id === current && <small className="rn-blue">Current</small>}{t.title}
						{t.mock && <small>Mock exam</small>}</span>
					<strong data-grade={t.level}>{gradeLabel(t)}</strong>
				</button>)}
			</>}
			{weak && (!selected || weak.id === selected.id) && <div className="rn-action">
				<button type="button" disabled={!study} onClick={study}>Study weakest topics</button>
				<small>{study ? (weak.due !== undefined && weak.due <= Date.now() ? "Check" : "Practice") + " · " + weak.title
					: stale ? "Waiting for updated grades." : "Finish any open task or draft in the lesson first."}</small>
			</div>}
			{report.ended && <p>Target date reached. Edit it in Progress to resume checks.</p>}
			{report.pending && <p>Waiting for the latest grade.</p>}
		</div>
	</div>;
}
