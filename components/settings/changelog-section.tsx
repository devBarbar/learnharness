import { changelog, formatChangelogDate } from "@/src/core";

/** Every released version, newest first, so the running one leads. The
 *  list is part of the build: it always matches the code being served. */
export function ChangelogSection() {
	return (
		<ol className="flex flex-col gap-6" data-testid="changelog">
			{changelog.map(entry => (
				<li key={entry.version} data-testid={`changelog-${entry.version}`}>
					<h3 className="flex flex-wrap items-baseline gap-x-2">
						<span className="font-prose text-(length:--lh-prose-size) text-foreground">Version {entry.version}</span>
						<time dateTime={entry.date} className="text-xs text-muted-foreground">{formatChangelogDate(entry.date)}</time>
					</h3>
					<ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 font-prose text-(length:--lh-prose-size) text-muted-foreground marker:text-muted-foreground/60">
						{entry.points.map(point => <li key={point}>{point}</li>)}
					</ul>
				</li>
			))}
		</ol>
	);
}
