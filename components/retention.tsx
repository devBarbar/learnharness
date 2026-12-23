"use client";

import Link from "next/link";
import { useState } from "react";
import { recallAt, type RetentionReport } from "@/src/core";

function duration(ms: number) {
	const minutes = Math.round(ms / 60000);
	if (minutes < 60) return minutes + " min";
	return minutes < 1440 ? +(minutes / 60).toFixed(1) + " h" : +(minutes / 1440).toFixed(1) + " d";
}

function Bands({ title, stats }: { title: string; stats: RetentionReport["stats"] }) {
	if (!stats.count) return null;
	return <div className="space-y-1">
		<p className="font-medium">{title}</p>
		{stats.bands.map(b => <div key={b.label} className="flex items-center gap-2 text-xs tabular-nums">
			<span className="w-20">{b.label}</span>
			<div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
				<div className="h-full rounded-full bg-primary" style={{ width: b.held / b.total * 100 + "%" }} />
			</div>
			<span className="w-14 text-right">{b.held} / {b.total}</span>
		</div>)}
	</div>;
}

export function Retention({ report, titles }: { report: RetentionReport; titles: Record<string, string> }) {
	const [exam, setExam] = useState("");
	const forecast = exam ? new Date(exam + "T12:00:00").getTime() : 0;
	const { stats } = report;
	return <section className="space-y-3 rounded-xl border p-4">
		<h3 className="font-semibold">Your forgetting curve</h3>
		<p>Estimated first interval · <strong>{duration(report.personal)}</strong> at {report.target * 100}% independent success</p>
		<p className="text-xs text-muted-foreground">{stats.count
			? "Unaided successes out of scored reviews by time since the last check. Small samples and study outside the lesson make estimates uncertain."
			: "Starting estimate. As you revisit earlier topics in a lesson, your results will appear here."}</p>
		<Bands title="First review or after a setback" stats={report.first} />
		<Bands title="After an independent success" stats={report.repeated} />
		{stats.rated > 0 && <p>Average confidence {stats.confidence}% · {stats.held} of {stats.rated} rated reviews solved independently</p>}
		{report.topics.length > 0 && <details>
			<summary className="cursor-pointer font-medium">Topic estimates ({report.topics.length})</summary>
			<label className="my-3 flex flex-wrap items-center gap-2">Forecast date
				<input type="date" className="rounded border bg-background p-1" value={exam} onChange={e => setExam(e.target.value)} />
			</label>
			{forecast > 0 && <p className="mb-2 text-xs text-muted-foreground">Estimated recall at noon without further practice. Provisional until you have several reviews.</p>}
			<div className="max-h-80 overflow-y-auto">
				{report.topics.map(t => <details className="border-t py-2" key={JSON.stringify([t.chatId, t.nodeId])}>
					<summary className="cursor-pointer break-words">{t.title} · {duration(t.interval)}
						{forecast > t.last && " · " + Math.round(100 * recallAt(forecast - t.last, t.interval)) + "% on that date"}
						<div className="text-xs text-muted-foreground">Estimated interval ends {new Date(t.due).toLocaleString()} · {t.stats.count} scored</div>
					</summary>
					<Link className="underline" href={"/chat/" + t.chatId}>{titles[t.chatId] || "Resume lesson"}</Link>
					{t.attempts.toReversed().map((a,i) => <p className="mt-1 text-xs" key={i}>
						{new Date(a.at).toLocaleString()} · after {duration(a.gap)} · {a.task === "why" ? "Explanation" : "New problem"} · {a.grade}
						{a.confidence != null && " · " + a.confidence + "% confident"}
					</p>)}
				</details>)}
			</div>
		</details>}
	</section>;
}
