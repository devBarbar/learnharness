"use client";

import Link from "next/link";
import { useState } from "react";
import { recallAt, type RetentionReport } from "@/src/core";
import { dateText } from "@/components/progress/dates";
import { span } from "@/components/progress/progress-charts";

const when = (at: number) => dateText(at, { dateStyle: "medium", timeStyle: "short" });

function Bands({ title, stats }: { title: string; stats: RetentionReport["stats"] }) {
	if (!stats.count) return null;
	return <div className="space-y-1">
		<p className="font-medium">{title}</p>
		{stats.bands.map(b => <div key={b.label} className="flex items-center gap-2 text-sm tabular-nums">
			<span className="w-20 shrink-0">{b.label}</span>
			<div className="h-1.5 flex-1 rounded-[2px] bg-(--sky-quiet)">
				<div className="h-full rounded-[2px] bg-(--sky-ink)" style={{ width: b.held / b.total * 100 + "%" }} />
			</div>
			<span className="w-14 text-right">{b.held} of {b.total}</span>
		</div>)}
	</div>;
}

export function Retention({ report, titles }: { report: RetentionReport; titles: Record<string, string> }) {
	const [exam, setExam] = useState("");
	const forecast = exam ? new Date(exam + "T12:00:00").getTime() : 0;
	const { stats } = report;
	return <section className="space-y-3">
		<p>Estimated first interval: <strong>{span(report.personal)}</strong> at {report.target * 100}% independent success</p>
		<p className="text-sm text-muted-foreground">{stats.count
			? "Unaided successes out of scored reviews by time since the last check. Small samples and study outside the lesson make estimates uncertain."
			: "Starting estimate. As you revisit earlier topics in a lesson, your results will appear here."}</p>
		<Bands title="First review or after a setback" stats={report.first} />
		<Bands title="After an independent success" stats={report.repeated} />
		{stats.rated > 0 && <p>Average confidence {stats.confidence}% · {stats.held} of {stats.rated} rated reviews solved independently</p>}
		{report.topics.length > 0 && <div>
			<h3 className="mt-6 text-lg font-semibold">Topic estimates</h3>
			<label className="my-3 flex flex-wrap items-center gap-2">Forecast date
				<input type="date" className="rounded border bg-background p-1" value={exam} onChange={e => setExam(e.target.value)} />
			</label>
			{forecast > 0 && <p className="mb-2 text-sm text-muted-foreground">Estimated recall at noon without further practice. Provisional until you have several reviews.</p>}
			<div>
				{report.topics.map(t => <details className="border-t py-2" key={JSON.stringify([t.chatId, t.nodeId])}>
					<summary className="cursor-pointer break-words">{t.title} · {span(t.interval)}
						{forecast > t.last && " · " + Math.round(100 * recallAt(forecast - t.last, t.interval)) + "% on that date"}
						<div className="text-sm text-muted-foreground">Estimated interval ends {when(t.due)} · {t.stats.count} scored</div>
					</summary>
					<Link className="underline" href={"/chat/" + t.chatId}>{titles[t.chatId] || "Resume lesson"}</Link>
					{t.attempts.toReversed().map((a,i) => <p className="mt-1 text-sm" key={i}>
						{when(a.at)} · after {span(a.gap)} · {a.task === "why" ? "Explanation" : "New problem"} · {a.grade}
						{a.confidence != null && " · " + a.confidence + "% confident"}
					</p>)}
				</details>)}
			</div>
		</div>}
	</section>;
}
