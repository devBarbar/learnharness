import type { SessionProgress } from "@/src/core";

const points = (n: number) => (n > 0 ? "+" : "") + n + (Math.abs(n) === 1 ? " point" : " points");

export function LearningEfficiency({ value: v, compact = false }: { value: SessionProgress["efficiency"]; compact?: boolean }) {
	if (!v.topics || v.perTen == null) return <p className="text-sm text-muted-foreground">
		Try a starting check before practice, then return for an unaided check after 24+ hours to measure your gain.
	</p>;
	return <div className="space-y-1 text-xs tabular-nums">
		<p><strong>{points(v.perTen)}</strong> per 10 answered checks</p>
		<p>{v.perHour == null ? "Hourly rate needs a fully timed topic and at least one minute."
			: <><strong>{points(v.perHour)}</strong> per estimated answering hour</>}</p>
		<p className="text-muted-foreground">{points(v.gain)} across {v.topics} {v.topics === 1 ? "topic" : "topics"} · {v.timedAnswers}/{v.answers} answers timed · {v.timedTopics}/{v.topics} topics fully timed{v.timedMs > 0 && " (" + (v.timedMs < 60_000 ? "<1" : Math.round(v.timedMs / 6000) / 10) + " min)"}</p>
		{!compact && <details>
			<summary className="cursor-pointer font-medium">How this is measured</summary>
			<p className="mt-1 text-muted-foreground">We add up score changes from before practice to the first unaided check after 24+ hours. We count every answered check on those topics up to that result. The hourly rate uses only topics where every answer took up to 10 minutes. Timing runs from question to answer and may include breaks. Rates from a few topics can vary widely.</p>
		</details>}
	</div>;
}
