import { CONFIDENCE_STOPS, levelAt, recallAt, type CardProgress, type ReadinessLevel, type RetentionReport, type SkyLesson } from "@/src/core";

/** Every dot below is one saved answer, review or card. */
const width = 364;
const star = Array.from({ length: 8 }, (_, i) => {
	const a = i * Math.PI / 4 - Math.PI / 2, r = i % 2 ? 0.72 : 1.75;
	return (i ? "L" : "M") + (Math.cos(a) * r).toFixed(3) + " " + (Math.sin(a) * r).toFixed(3);
}).join("") + "Z";

function Shape({ level, next, r }: { level?: ReadinessLevel; next?: boolean; r: number }) {
	const tone = level === "unscored" ? "var(--sky-ink)" : `var(--sky-${level})`, edge = r * 0.29;
	return <>
		{next && <circle r={r * 1.85} fill="none" stroke="var(--sky-next)" strokeWidth={edge} />}
		{!level ? <circle r={r * 0.8} fill="none" stroke="var(--sky-hollow)" strokeWidth={edge} />
			: level === "confirmed" ? <path d={star} transform={`scale(${r})`} fill={tone} />
			: <circle r={r * (level === "unscored" ? 0.95 : 0.72)} fill={tone} />}
		{level === "weak" && <circle r={r * 1.35} fill="none" stroke={tone} strokeWidth={edge} />}
		{level === "recheck" && <path d={`M${r * 1.35} 0A${r * 1.35} ${r * 1.35} 0 1 1 0 ${-r * 1.35}`} fill="none" stroke={tone} strokeWidth={edge} />}
	</>;
}

/** The sky's marks, for lists and the legend. */
export function Mark({ level, next, size = 15 }: { level?: ReadinessLevel; next?: boolean; size?: number }) {
	return <svg width={size} height={size} viewBox="-8.1 -8.1 16.2 16.2" className="shrink-0" aria-hidden="true"><Shape level={level} next={next} r={4} /></svg>;
}

/** The plan in one line, in teaching order. */
export function Beads({ lesson, at }: { lesson: SkyLesson; at: number }) {
	const step = Math.min(14, (width - 14) / Math.max(1, lesson.topics.length - 1)), r = Math.min(3.7, step * 0.3);
	return <svg width={width} height="16" viewBox={`0 -8 ${width} 16`} className="mt-1 block max-w-full" aria-hidden="true">
		{lesson.topics.map((t, i) => <g key={t.id} transform={`translate(${7 + i * step} 0)`}><Shape level={levelAt(t, at)} r={levelAt(t, at) ? r : r * 0.86} /></g>)}
	</svg>;
}

export function Certainty({ answers }: { answers: { confidence: number; correct: boolean }[] }) {
	const at = (stop: number) => answers.filter(a => CONFIDENCE_STOPS.reduce((best, s) => Math.abs(s - a.confidence) < Math.abs(best - a.confidence) ? s : best) === stop);
	const stops = CONFIDENCE_STOPS.filter(stop => stop >= 50 || at(stop).length);
	const gutter = 44, column = (width - gutter) / stops.length;
	const groups = stops.map(stop => ({ stop, right: at(stop).filter(a => a.correct).length, wrong: at(stop).filter(a => !a.correct).length }));
	// Shrink the dots, never their number, until the fullest column fits.
	const most = Math.max(1, ...groups.flatMap(g => [g.right, g.wrong]));
	let pitch = 11, rows = 1;
	for (; pitch > 2; pitch -= 0.5) {
		rows = Math.ceil(most / Math.floor(column * 0.74 / pitch));
		if (rows * pitch <= 66) break;
	}
	const across = Math.floor(column * 0.74 / pitch), tall = (n: number) => Math.ceil(n / across) * pitch;
	const above = Math.max(24, ...groups.map(g => tall(g.right))), below = Math.max(24, ...groups.map(g => tall(g.wrong))), base = above + 8;
	const dots = (n: number, x: number, side: 1 | -1, tone: { fill: string; stroke?: string }) => Array.from({ length: n }, (_, i) => {
		const row = Math.floor(i / across), inRow = Math.min(across, n - row * across);
		return <circle key={side + "/" + i} cx={x + (i % across - (inRow - 1) / 2) * pitch} cy={base + side * (row + 0.5) * pitch + side * 4} r={pitch * 0.37} strokeWidth={pitch * 0.11} {...tone} />;
	});
	const name = (stop: number) => stop === 50 ? "Coin flip" : stop === 100 ? "Certain" : stop + "%";
	return <svg width={width} height={base + below + 30} viewBox={`0 0 ${width} ${base + below + 30}`} className="block max-w-full" role="img"
		aria-label={groups.map(g => `${g.stop}% sure: ${g.right} right, ${g.wrong} wrong`).join(". ")}>
		<line x1={gutter} x2={width} y1={base} y2={base} stroke="var(--sky-hair)" />
		<text x="0" y={base - 11} fontSize="12" fill="var(--muted-foreground)">Right</text>
		<text x="0" y={base + 19} fontSize="12" fill="var(--muted-foreground)">Wrong</text>
		{groups.map((g, i) => {
			const x = gutter + column * (i + 0.5), sure = g.stop >= 90;
			return <g key={g.stop}>
				<title>{`${g.stop}% sure: ${g.right} right, ${g.wrong} wrong`}</title>
				<rect x={x - column / 2} y="0" width={column} height={base + below + 30} fill="transparent" />
				{dots(g.right, x, -1, { fill: "var(--sky-ink)" })}
				{dots(g.wrong, x, 1, sure ? { fill: "var(--sky-weak)" } : { fill: "none", stroke: "var(--sky-hollow)" })}
				<text x={x} y={base + below + 25} fontSize="12" textAnchor="middle" fill="var(--muted-foreground)">{name(g.stop)}</text>
			</g>;
		})}
	</svg>;
}

const minute = 60_000;
export function span(ms: number) {
	const n = Math.round(ms / minute);
	if (n < 60) return n + " min";
	return n < 1440 ? +(n / 60).toFixed(1) + " h" : +(n / 1440).toFixed(1) + " d";
}

/** The estimated curve for new material, with every scored review on it. */
export function MemoryCurve({ report }: { report: RetentionReport }) {
	const height = 158, left = 40, top = 12, bottom = 26, reviews = report.topics.flatMap(t => t.attempts);
	const longest = Math.max(10_080 * minute * 1.4, ...reviews.map(a => a.gap * 1.2)), end = Math.log(longest / minute);
	const x = (ms: number) => left + Math.log(Math.max(1, ms / minute)) / end * (width - left - 6), y = (recall: number) => top + (1 - recall) * (height - top - bottom);
	const curve = Array.from({ length: 121 }, (_, i) => {
		const ms = Math.exp(end * i / 120) * minute;
		return (i ? "L" : "M") + x(ms).toFixed(1) + " " + y(recallAt(ms, report.personal)).toFixed(1);
	}).join("");
	// From the right. A label without room beside its neighbour is left out.
	let edge = width + 8;
	const ticks = ([[259_200, "6 months"], [43_200, "1 month"], [10_080, "1 week"], [1440, "1 day"], [60, "1 h"], [15, "15 min"], [1, "1 min"]] as const).flatMap(([n, name]) => {
		const half = name.length * 3.1, middle = Math.max(left + half, Math.min(width - half, x(n * minute)));
		if (n * minute > longest || middle + half + 8 > edge) return [];
		edge = middle - half;
		return [{ name, x: middle }];
	});
	// Stack reviews that would cover each other.
	const placed: { x: number; y: number; held: boolean }[] = [];
	for (const a of reviews.toSorted((a, b) => a.gap - b.gap)) {
		const held = a.grade === "independent", px = x(a.gap);
		let py = y(held ? 1 : 0);
		while (placed.some(p => Math.hypot(p.x - px, p.y - py) < 9)) py += held ? 9.5 : -9.5;
		placed.push({ x: px, y: py, held });
	}
	const held = reviews.filter(a => a.grade === "independent").length;
	return <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full" role="img"
		aria-label={`Estimated recall falls to ${report.target * 100}% after ${span(report.personal)}. ${held} of ${reviews.length} reviews solved without help.`}>
		{[0, 0.5, 1].map(v => <g key={v}><line x1={left} x2={width} y1={y(v)} y2={y(v)} stroke="var(--sky-hair)" />
			<text x={left - 8} y={y(v) + 4} fontSize="12" textAnchor="end" fill="var(--muted-foreground)">{v * 100}%</text></g>)}
		{ticks.map(t => <text key={t.name} x={t.x} y={height - 6} fontSize="12" textAnchor="middle" fill="var(--muted-foreground)">{t.name}</text>)}
		<path d={curve} fill="none" stroke="var(--sky-ink)" strokeWidth="2" />
		<circle cx={x(report.personal)} cy={y(report.target)} r="4.5" fill="var(--sky-ink)" />
		<text x={x(report.personal) + 10} y={y(report.target) - 3} fontSize="13" fontWeight="600" fill="var(--foreground)">{report.target * 100}% at {span(report.personal)}</text>
		{placed.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r="3.9" strokeWidth="1.5" fill={p.held ? "var(--sky-confirmed)" : "var(--background)"} stroke={p.held ? "var(--sky-confirmed)" : "var(--sky-weak)"} />)}
	</svg>;
}

/** One dot per card. Very large decks share a dot, and `CardField` says so. */
export function cardsPerDot(cards: CardProgress) { return Math.ceil(cards.active / 900); }
export function CardField({ cards }: { cards: CardProgress }) {
	const per = cardsPerDot(cards), count = Math.ceil(cards.active / per), pitch = 6.6, across = Math.floor(width / pitch), rows = Math.ceil(count / across);
	return <svg width={width} height={rows * pitch} viewBox={`0 0 ${width} ${rows * pitch}`} className="block max-w-full" role="img"
		aria-label={`${cards.rated} of ${cards.active} cards rated, ${cards.again} last rated Again`}>
		{Array.from({ length: count }, (_, i) => <circle key={i} cx={(i % across + 0.5) * pitch} cy={(Math.floor(i / across) + 0.5) * pitch}
			r={i * per < cards.rated ? 2.5 : 1.5} fill={i * per < cards.again ? "var(--sky-weak)" : i * per < cards.rated ? "var(--sky-ink)" : "var(--sky-quiet)"} />)}
	</svg>;
}
