"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Play } from "lucide-react";
import { dialPosition, levelAt, replayAt, sessionLabel, skyCounts, skyEnd, slotDate, type Sky, type SkySubject } from "@/src/core";
import { gradeLabel } from "@/components/plan-readiness";
import { dateText } from "./dates";
import { Mark } from "./progress-charts";
import { closeUp, readTones, SkyPainter, stageFor, subjectView, wide, type Frame, type Hit } from "./sky-paint";

/** What the sky shows up close: a subject, or a lesson and something in it. */
export type SkyFocus = { subject: string } | { lesson: string; topic?: string; idea?: string };
type Tween = { start: number; length: number };
type Tip = { x: number; y: number; title: string; note?: string };

export const count = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);
const long = (date: Date) => dateText(date, { day: "numeric", month: "long" });

/** The time-lapse opens the view once per visit to the app. */
let played = false;

export function SkyChart({ sky, names, folder, focus, found, pick, out }: {
	sky: Sky; names: ReadonlyMap<string, string>; folder: (id: string) => string | undefined; focus?: SkyFocus; found?: ReadonlySet<string>;
	pick: (next: SkyFocus) => void;
	/** The way back to where the sky showed more. */
	out: { to: string; go: () => void };
}) {
	const end = skyEnd(sky);
	const root = useRef<HTMLElement>(null), canvas = useRef<HTMLCanvasElement>(null), painter = useRef<SkyPainter>(undefined);
	const frame = useRef<Frame>({ at: end, from: wide, to: wide, flight: 1, flare: false });
	const motion = useRef<{ id: number; time?: Tween; flight?: Tween }>({ id: 0 });
	const [size, setSize] = useState<{ width: number; height: number }>();
	const [look, setLook] = useState(0);
	const [at, setAt] = useState(end);
	const [playing, setPlaying] = useState(false);
	const [tip, setTip] = useState<Tip>();
	const [cursor, setCursor] = useState("default");

	const close = focus && "lesson" in focus ? focus : undefined;
	const idea = close?.idea === undefined ? -1 : sky.ideas.findIndex(i => i.id === close.idea);
	const index = sky.lessons.findIndex(l => l.id === close?.lesson), lesson = sky.lessons[index];
	const topic = lesson?.topics.findIndex(t => t.id === close?.topic) ?? -1;
	const subject = focus && "subject" in focus ? sky.subjects.find(s => s.id === focus.subject) : undefined;
	const camera = useMemo(() => index >= 0 ? closeUp(sky, index) : subject ? subjectView(sky, subject) : wide, [sky, index, subject]);
	const stage = useMemo(() => size && stageFor(size.width, size.height), [size]), corner = !!stage?.corner;

	const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	const wake = useCallback(() => {
		const tick = (now: number) => {
			const m = motion.current, f = frame.current;
			const step = (tween: Tween) => Math.min(1, Math.max(0, (now - tween.start) / tween.length));
			if (m.time) {
				const t = step(m.time);
				f.at = replayAt(sky, t);
				f.flare = t < 1;
				if (t === 1) { m.time = undefined; setPlaying(false); }
				setAt(f.at);
			}
			if (m.flight) {
				f.flight = step(m.flight);
				if (f.flight === 1) m.flight = undefined;
			}
			painter.current?.draw(f);
			m.id = m.time || m.flight ? requestAnimationFrame(tick) : 0;
		};
		if (!motion.current.id) motion.current.id = requestAnimationFrame(tick);
	}, [sky]);
	const seek = useCallback((to: number, flare = false) => {
		motion.current.time = undefined;
		setPlaying(false);
		frame.current.at = to;
		frame.current.flare = flare;
		setAt(to);
		wake();
	}, [wake]);
	const replay = useCallback((length = 3400) => {
		motion.current.time = { start: performance.now(), length };
		setPlaying(true);
		wake();
	}, [wake]);

	useEffect(() => {
		const resize = new ResizeObserver(([entry]) => {
			const { width, height } = entry!.contentRect;
			if (width && height) setSize({ width: Math.round(width), height: Math.round(height) });
		});
		resize.observe(root.current!);
		const recolour = new MutationObserver(() => setLook(n => n + 1));
		recolour.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
		const state = motion.current;
		return () => { resize.disconnect(); recolour.disconnect(); cancelAnimationFrame(state.id); state.id = 0; };
	}, []);

	// Moving the window to another display changes the pixel density only.
	useEffect(() => {
		const display = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`), redraw = () => setLook(n => n + 1);
		display.addEventListener("change", redraw);
		return () => display.removeEventListener("change", redraw);
	}, [look]);

	useLayoutEffect(() => {
		const surface = canvas.current, ctx = surface?.getContext("2d");
		if (!surface || !ctx || !size || !stage) return;
		const scale = window.devicePixelRatio || 1, style = getComputedStyle(root.current!);
		surface.width = Math.round(size.width * scale);
		surface.height = Math.round(size.height * scale);
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		// Constellation names follow the title setting in Appearance.
		const serif = style.getPropertyValue("--font-title").includes("lh-cmu") ? style.getPropertyValue("--sky-serif") : style.fontFamily;
		painter.current = new SkyPainter(ctx, sky, stage, readTones(root.current!, ctx), { sans: style.fontFamily, serif });
		painter.current.draw(frame.current);
	}, [sky, size, stage, look]);

	const first = useRef(true);
	useEffect(() => {
		const f = frame.current;
		if (first.current || String(f.to.lessons) === String(camera.lessons)) { f.from = f.to = camera; f.flight = 1; }
		else {
			f.from = painter.current?.camera(f) ?? f.to;
			f.to = camera;
			f.hover = undefined;
			setTip(undefined);
			if (still()) f.flight = 1;
			else { f.flight = 0; motion.current.flight = { start: performance.now(), length: f.to.zoom < f.from.zoom ? 620 : 780 }; }
		}
		first.current = false;
		wake();
	}, [camera, wake]);
	useEffect(() => {
		frame.current.topic = topic < 0 ? undefined : topic;
		frame.current.idea = idea < 0 ? undefined : idea;
		frame.current.found = found && new Set(sky.ideas.flatMap((i, n) => found.has(i.id) ? [n] : []));
		wake();
	}, [sky, topic, idea, found, wake]);
	useEffect(() => {
		if (!size || played) return;
		played = true;
		if (!still()) replay(2600);
	}, [size, replay]);

	const counts = skyCounts(sky, at, camera.lessons.length ? camera.lessons : undefined), slot = Math.max(0, Math.ceil(at - 0.001) - 1);
	const day = slotDate(sky, slot + 1);
	day.setDate(day.getDate() - 1);
	const past = at < end - 0.001 && !playing, date = past || playing ? "by " + long(slot >= sky.today ? new Date() : day) : "";

	function point(e: React.PointerEvent | React.MouseEvent): [number, number] {
		const box = canvas.current!.getBoundingClientRect(), zoom = box.width / (size?.width || box.width);
		return [(e.clientX - box.left) / zoom, (e.clientY - box.top) / zoom];
	}
	const area = (lesson: number): SkySubject => sky.subjects.find(s => s.lessons.includes(lesson))!;
	/** A session's name, with its folder while the sky shows other subjects. */
	const named = (l: Sky["lessons"][number]) => sessionLabel(l.title, camera.lessons.length ? undefined : folder(l.id));
	function describe(hit: Hit): Omit<Tip, "x" | "y"> {
		const l = sky.lessons[hit.lesson]!;
		if (hit.idea !== undefined) return { title: names.get(sky.ideas[hit.idea]!.id) ?? "Idea", note: camera.lessons.length === 1 ? undefined : named(l) };
		if (hit.topic !== undefined) {
			const t = l.topics[hit.topic]!;
			return { title: t.title, note: !levelAt(t, at) ? "Not started" : t.level === "unscored" ? "Started, not scored yet" : gradeLabel(t) };
		}
		const { name, lessons } = camera.lessons.length ? { name: l.title, lessons: [hit.lesson] } : area(hit.lesson), { started, topics, ideas } = skyCounts(sky, end, lessons);
		return { title: name, note: [lessons.length > 1 ? count(lessons.length, "session") : l.title !== name && l.title,
			topics && `${started} of ${count(topics, "topic")} started`, (ideas || !topics) && count(ideas, "idea")].filter(Boolean).join(", ") };
	}
	function hover(e: React.PointerEvent) {
		const p = painter.current, f = frame.current;
		if (!p || motion.current.flight) return;
		const [x, y] = point(e), hit = p.hit(x, y, f.to, f.at), star = hit === "dial" ? undefined : hit;
		if (JSON.stringify(star) !== JSON.stringify(f.hover)) { f.hover = star; wake(); }
		setCursor(hit === "dial" ? "grab" : hit ? "pointer" : focus ? "zoom-out" : "default");
		if (star) {
			const [px, py] = star.idea === undefined && star.topic === undefined ? [x, y] : p.place(star, f.to);
			setTip({ x: px, y: py, ...describe(star) });
		} else if (hit) {
			const over = Math.floor(dialPosition({ ...sky, today: sky.size }, x - p.stage.x, y - p.stage.y)), [ideas, answers] = sky.slots[over] ?? [0, 0];
			const goals = sky.marks.filter(m => m.slot === over).flatMap(m => m.lessons.map(id => named(sky.lessons.find(l => l.id === id)!)));
			if (over >= sky.size) return setTip(undefined);
			setTip({ x, y, title: (sky.unit > 1 ? "From " : "") + long(slotDate(sky, over)),
				note: goals.length ? "Target for " + goals.join(", ") : over > sky.today ? undefined : ideas + answers ? [ideas && count(ideas, "idea"), answers && count(answers, "answer")].filter(Boolean).join(", ") : "No saved work" });
		} else setTip(undefined);
	}
	function press(e: React.PointerEvent<HTMLCanvasElement>) {
		const p = painter.current, f = frame.current;
		if (!p || e.button) return;
		const [x, y] = point(e), hit = p.hit(x, y, f.to, f.at);
		if (hit === "dial") {
			e.currentTarget.setPointerCapture(e.pointerId);
			f.held = true;
			setTip(undefined);
			setCursor("grabbing");
			return seek(dialPosition(sky, x - p.stage.x, y - p.stage.y), true);
		}
		if (motion.current.flight) return;
		// From afar a tap opens the subject, in there the lesson, and up close
		// what it touches.
		if (hit) {
			const l = sky.lessons[hit.lesson]!, topic = l.topics[hit.topic ?? -1]?.id, idea = sky.ideas[hit.idea ?? -1]?.id;
			pick(!camera.lessons.length ? { subject: area(hit.lesson).id } : { lesson: l.id, ...(camera.lessons.length === 1 && { topic, idea }) });
		} else if (focus && Math.hypot(x - p.stage.x, y - p.stage.y) < p.stage.r) out.go();
	}
	function drag(e: React.PointerEvent) {
		const p = painter.current;
		if (!p || !frame.current.held) return hover(e);
		const [x, y] = point(e);
		let to = dialPosition(sky, x - p.stage.x, y - p.stage.y);
		// Crossing the gap at twelve must not jump from today to the first day.
		if (Math.abs(to - frame.current.at) > sky.size / 2) to = frame.current.at > sky.size / 2 ? end : 0;
		seek(to, true);
	}
	function release() {
		if (!frame.current.held) return;
		frame.current.held = false;
		setCursor("grab");
		seek(frame.current.at > end - 0.4 ? end : frame.current.at);
	}
	function keys(e: React.KeyboardEvent) {
		const now = frame.current.at, next = { ArrowRight: Math.floor(now + 0.001) + 1, ArrowUp: Math.floor(now + 0.001) + 1, ArrowLeft: Math.ceil(now - 0.001) - 1, ArrowDown: Math.ceil(now - 0.001) - 1, Home: 0, End: end }[e.key];
		if (next === undefined) return;
		e.preventDefault();
		seek(Math.min(end, Math.max(0, next)));
	}

	const planned = (camera.lessons.length ? camera.lessons.map(i => sky.lessons[i]!) : sky.lessons).some(l => l.topics.length);
	const heading = lesson?.title ?? subject?.name, place = lesson && folder(lesson.id);
	const about = lesson && { lesson: "", practice: "Practice session", notes: "Imported notes", other: "From notes and sessions you no longer keep" }[lesson.kind];
	return <section ref={root} aria-label="Everything you have learned" className="relative h-full min-h-0 w-full overflow-hidden select-none" style={{ touchAction: "pan-y" }}>
		<canvas ref={canvas} tabIndex={0} role="slider" aria-label="Show progress by date" aria-valuemin={0} aria-valuemax={end} aria-valuenow={Math.round(at)}
			aria-valuetext={count(counts.ideas, "idea") + (counts.topics ? `, ${counts.started} of ${count(counts.topics, "topic")} started` : "") + " " + (date || "so far")}
			className="absolute inset-0 h-full w-full" style={{ cursor }} onPointerDown={press} onPointerMove={drag} onPointerUp={release} onPointerCancel={release}
			onPointerLeave={() => { if (frame.current.held) return; frame.current.hover = undefined; setTip(undefined); wake(); }} onKeyDown={keys} />
		<div className={"pointer-events-none absolute left-7 top-5 " + (corner ? "w-52" : "right-7")}>
			{heading && <button type="button" onClick={out.go} className="pointer-events-auto -ml-2 mb-1.5 flex items-center gap-1 rounded-md py-1 pl-1 pr-2 font-ui text-sm text-muted-foreground hover:bg-accent hover:text-foreground min-[900px]:hidden">
				<ChevronLeft className="size-4 shrink-0" aria-hidden /> <span className="truncate">{out.to}</span></button>}
			{heading ? <h2 className="line-clamp-4 font-title text-xl leading-tight text-balance" title={heading}>{heading}</h2>
				: <h2 className="font-title text-3xl tabular-nums">{count(counts.ideas, "idea")}</h2>}
			{place && <p className="mt-1 text-base text-muted-foreground">{place}</p>}
			<p className={(place ? "" : "mt-1 ") + "text-base text-muted-foreground tabular-nums"}>
				{[counts.topics ? `${counts.started} of ${count(counts.topics, heading ? "topic" : "planned topic")} started` : about, heading && (counts.ideas || !counts.topics) && count(counts.ideas, "idea")].filter(Boolean).join(", ")}
			</p>
			<p className="text-base text-muted-foreground tabular-nums">{date}</p>
		</div>
		<div className={"pointer-events-none absolute bottom-6 left-7 text-sm text-muted-foreground " + (corner ? "w-52 space-y-1.5" : "right-32 flex flex-wrap gap-x-4 gap-y-1")}>
			{corner && <p className="pb-1.5 text-pretty">{lesson && planned ? "Numbers follow the plan beside the sky." : "Small lights are ideas, coloured by the day you learned them."}</p>}
			{planned && ([[undefined, "Not started"], ["unscored", "Started"], ["weak", "Needs work"], ["recheck", "Recheck"], ["confirmed", "Confirmed"]] as const).map(([level, name]) =>
				<span key={name} className="flex items-center gap-2"><Mark level={level} />{name}</span>)}
			{lesson?.next && <span className="flex items-center gap-2"><Mark level="unscored" next />Next check</span>}
		</div>
		<button type="button" onClick={() => past || playing ? seek(end) : replay()}
			className="absolute bottom-5 right-6 flex h-9 items-center gap-2 rounded-lg border bg-card px-3 font-ui text-sm hover:bg-accent">
			{past || playing ? playing ? "Skip" : "Back to today" : <><Play className="size-3.5 fill-current" aria-hidden /> Replay</>}
		</button>
		{tip && size && <div aria-hidden="true" className="pointer-events-none absolute z-10 w-max max-w-64 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg"
			style={{ left: Math.min(size.width - 268, Math.max(8, tip.x + 14)), top: tip.y > size.height - 110 ? tip.y - 14 : tip.y + 14, transform: tip.y > size.height - 110 ? "translateY(-100%)" : undefined }}>
			<p className="font-semibold text-pretty">{tip.title}</p>
			{tip.note && <p className="text-muted-foreground">{tip.note}</p>}
		</div>}
	</section>;
}
