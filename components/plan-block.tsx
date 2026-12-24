"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { fitGraphView, fitZoomFor, zoomedGraphView, type Viewport } from "@/components/pan-zoom";
import { blockLayout, chartMeasure, type LabelMeasure, type LayoutNode, type PlanLayout } from "@/components/plan-layout";
import type { PlanBlockData, PlanNodeStatus, PopupMessage } from "@/src/core";
import { derivedNodeStatus, derivePlanStatuses, latestTree } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { useAppearance } from "@/components/settings/appearance";
import { InteractionLayerOwner } from "./interaction-layers";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";
import { ReadinessPanel, gradeLabel, type PlanPage } from "./plan-readiness";
import type { PlanReadiness } from "@/src/core";
import { PlanDiagram, GRAPH_PAD, GLOW_REACH, LABEL_TYPE } from "./plan-diagram";
export { latestTree, type PopupMessage };
export * from "./plan-diagram";

/**
 * PLAN BLOCKS — the plan lives in the chat (wave 4): persisted
 * `data-plan-block` parts render as DAG blocks in the transcript flow, and
 * the right sidebar is retired.
 *
 * - kind "full": the whole DAG, BORDERLESS — no wrapping chrome, the SVG
 *   scales to the full column width (viewBox = layout extent + GRAPH_PAD,
 *   so strokes/glow never clip), natural height, labels capped at the
 *   chat's reading size (textCap: fills the column, never oversizes text).
 * - Clicking opens the full plan in a session-scoped focus overlay
 *   (absolute inside the session area, below the drag bar — chrome-melt
 *   wave, 2026-09-19; was a fixed inset-0 full-screen popup) —
 *   the LIVE plan: the latest tree from the transcript with statuses
 *   derived at click time (contracts/plan.ts derivePlanStatuses). Blocks
 *   are frozen snapshots rendered exactly as carried (never re-derived);
 *   the popup is the live view (user decision, 2026-09).
 *
 * Hand-built SVG everywhere (user decision): placement runs on dagre
 * (mermaid's engine) in components/plan-layout.ts; the skin is ours — no
 * coupling to the graph stream's internals. Box sizes come from the real
 * label text measured in the real font (usePlanLayout below, #671). Pan/zoom
 * in the popup is harvested from the retired tree panel's graph (fit-floor
 * semantics: fully zoomed out IS the fit; panning locks at the floor).
 */

// ─── Measuring the labels (#671) ──────────────────────────────────────────────

const PROBE_TYPE = `${LABEL_TYPE} font-medium`;
/** A fixed sample for size/visibility changes. It cannot represent every
 *  title's glyphs: font settings and completed font loads also invalidate
 *  measurement, even when this sample keeps exactly the same dimensions. */
const SENTINEL_TEXT = "Hamburgefonstiv 0123 漢字";

/** The hidden probe a diagram carries in a fixed-size sibling SVG. It
 *  inherits the same reading font (including subtree --font-prose overrides)
 *  without inheriting the diagram's changing viewBox scale:
 *  - sentinel: fixed text the ResizeObserver watches;
 *  - measurer: SVG <text> whose width answers `width(line)`;
 *  - breaker: HTML block where the browser's own line breaker lays out each
 *    title, answering `lines(title)`. */
interface PlanProbe {
	sentinel: RefObject<SVGTextElement | null>;
	measurer: RefObject<SVGTextElement | null>;
	breaker: RefObject<HTMLDivElement | null>;
}

/** Keep this outside the drawing's viewBox and any pan/zoom transform.
 * It shares the reading-font cascade and display:none ancestors. */
export function PlanLayoutProbe({ probe }: { probe: PlanProbe }) {
	return (
		<svg aria-hidden="true" visibility="hidden" data-plan-probe="" width={1} height={1}
			className="pointer-events-none absolute top-0 left-0 overflow-hidden"
			style={{ fontFamily: "var(--font-prose)" }}
		>
			<text ref={probe.sentinel} className={PROBE_TYPE}>{SENTINEL_TEXT}</text>
			<text ref={probe.measurer} className={PROBE_TYPE} />
			<foreignObject width={1} height={1} overflow="visible">
				<div
					ref={probe.breaker}
					className={PROBE_TYPE}
					style={{ width: "max-content", whiteSpace: "normal", overflowWrap: "normal", wordBreak: "normal", hyphens: "none" }}
				/>
			</foreignObject>
		</svg>
	);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const HANGUL = /\p{Script=Hangul}/u;

/** The lines the browser itself broke `title` into, read back from where
 *  each grapheme landed: a grapheme on a new row starts a new line. The
 *  breaker never splits words or hyphenates (CSS on the element), so this
 *  is the browser's word-level line breaking, every script's rules
 *  included. */
function browserLines(box: HTMLDivElement, title: string, maxWidth: number): string[] {
	box.style.maxWidth = `${maxWidth}px`;
	// Korean separates words with spaces, but browsers break Hangul between
	// any two syllables by default; keep-all keeps its words whole. Chinese
	// and Japanese have no spaces and break between characters by their own
	// rules, so they keep the default.
	box.style.wordBreak = HANGUL.test(title) ? "keep-all" : "normal";
	box.textContent = title;
	const text = box.firstChild;
	if (!text) return [""];
	const range = document.createRange();
	const lines: string[] = [];
	let line = "";
	let top: number | null = null;
	for (const { segment, index } of graphemes.segment(title)) {
		range.setStart(text, index);
		range.setEnd(text, index + segment.length);
		const rect = [...range.getClientRects()].find((r) => r.width > 0);
		if (rect && top !== null && Math.abs(rect.top - top) > rect.height / 2) {
			lines.push(line.trim());
			line = "";
		}
		if (rect) top = rect.top;
		line += segment;
	}
	lines.push(line.trim());
	const kept = lines.filter((l) => l !== "");
	return kept.length > 0 ? kept : [""];
}

/** The real-font measure: the breaker answers line breaks, the SVG
 *  measurer answers widths (PROBE_TYPE on both). Answers are cached per
 *  measure — a new measure is made whenever the font may have changed. */
function probeMeasure(el: SVGTextElement, box: HTMLDivElement): LabelMeasure {
	const widths = new Map<string, number>();
	const breaks = new Map<string, string[]>();
	return {
		fontSize: parseFloat(getComputedStyle(el).fontSize),
		width(text) {
			let w = widths.get(text);
			if (w === undefined) {
				el.textContent = text;
				w = el.getComputedTextLength();
				widths.set(text, w);
			}
			return w;
		},
		lines(title, maxWidth) {
			const key = `${maxWidth}\n${title}`;
			let lines = breaks.get(key);
			if (lines === undefined) {
				lines = browserLines(box, title, maxWidth);
				breaks.set(key, lines);
			}
			return lines;
		},
	};
}

/** Stable empties for "no plan yet" (the layout keys on identity). */
const NO_NODES: readonly LayoutNode[] = [];
const NO_EDGES: ReadonlyArray<{ from: string; to: string }> = [];

/**
 * One plan's layout, measured in the real font (null plan = empty layout).
 * Pass the result to the PlanDiagram that draws this plan.
 *
 * - Server render and the first client render lay out with `chartMeasure`
 *   (the Source Sans estimate), so the server HTML and hydration agree.
 * - Right after mount (layout effect, before paint) the real labels are
 *   measured and the layout is replaced.
 * - Reading-font changes and completed font loads invalidate measurement
 *   directly: a font can change a title without changing the sentinel.
 *   The scheduled frame reads AFTER the Appearance provider's layout
 *   effect applies the font variables (its effect runs after ours).
 * - A ResizeObserver covers changes to the sentinel's actual font metrics
 *   and hidden-to-visible transitions. The sentinel is never rewritten and
 *   its SVG is not scaled by the diagram's viewBox, so measuring and width
 *   drags don't retrigger it.
 *
 * Does NOT measure while the diagram has no layout box (an ancestor with
 * display:none reads 0 widths); the chart layout stays until it shows.
 */
export function usePlanLayout(plan: { nodes: readonly LayoutNode[]; edges: ReadonlyArray<{ from: string; to: string }> } | null, grades = false) {
	// Canonical reads can recreate the same plan, and status changes do not
	// move its boxes. Key the chart and real-font probe on ordered geometry
	// inputs, not the identities of the record's arrays or view objects.
	const geometryKey = plan?.nodes.length ? JSON.stringify([
		plan.nodes.map(({ id, title }) => ({ id, title })),
		plan.edges.map(({ from, to }) => ({ from, to })),
	]) : "";
	const [nodes, edges] = useMemo((): readonly [readonly LayoutNode[], ReadonlyArray<{ from: string; to: string }>] => (
		geometryKey ? JSON.parse(geometryKey) : [NO_NODES, NO_EDGES]
	), [geometryKey]);
	const { appearance: { fontFamily } } = useAppearance();
	const sentinel = useRef<SVGTextElement>(null);
	const measurer = useRef<SVGTextElement>(null);
	const breaker = useRef<HTMLDivElement>(null);
	const chart = useMemo(() => blockLayout(nodes, edges, chartMeasure, grades), [nodes, edges, grades]);
	const [measured, setMeasured] = useState<{ nodes: typeof nodes; edges: typeof edges; layout: PlanLayout; grades: boolean } | null>(null);
	useLayoutEffect(() => {
		const watch = sentinel.current;
		const el = measurer.current;
		const box = breaker.current;
		if (nodes.length === 0 || !watch || !el || !box || typeof el.getComputedTextLength !== "function") return;
		const measure = () => {
			if (watch.getComputedTextLength() === 0) return; // not rendered yet
			setMeasured({ nodes, edges, grades, layout: blockLayout(nodes, edges, probeMeasure(el, box), grades) });
		};
		measure();
		const remeasure = () => flushSync(measure);
		const frame = requestAnimationFrame(remeasure);
		// A loaded subset may affect only glyphs absent from SENTINEL_TEXT.
		// Do not gate these notifications on the sentinel's dimensions.
		const fonts = document.fonts;
		fonts?.addEventListener("loadingdone", remeasure);
		let active = true;
		void fonts?.ready.then(() => { if (active) remeasure(); });
		let observer: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			let seen = watch.getBBox();
			observer = new ResizeObserver(() => {
				const now = watch.getBBox();
				if (now.width === seen.width && now.height === seen.height) return;
				seen = now;
				remeasure();
			});
			observer.observe(watch);
		}
		return () => {
			active = false;
			cancelAnimationFrame(frame);
			fonts?.removeEventListener("loadingdone", remeasure);
			observer?.disconnect();
		};
	}, [nodes, edges, fontFamily, grades]);
	const layout = measured && measured.nodes === nodes && measured.edges === edges && measured.grades === grades ? measured.layout : chart;
	const probe: PlanProbe = { sentinel, measurer, breaker };
	return { layout, probe };
}

// ─── The transcript block ─────────────────────────────────────────────────────

/**
 * A persisted plan-block part, rendered as carried (snapshot statuses,
 * never re-derived): borderless and column-filling, it opens the live plan
 * popup. Full-only by design since the 2026-09-11 pivot (the neighborhood
 * fragments are retired — position derives live in the popup and the
 * future DAG window).
 */
export function PlanBlock({ data, onOpen }: { data: PlanBlockData; onOpen: () => void }) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const statusMap = useMemo(() => new Map(data.nodes.map((n) => [n.id, n.status] as const)), [data]);
	const statusOf = (id: string): PlanNodeStatus => statusMap.get(id) ?? "upcoming";
	const plan = usePlanLayout(data);
	const { appearance } = useAppearance();
	return (
		<Hint label="Open the full plan" side="bottom">
<button
			type="button"
			data-testid="plan-block-full"
			aria-label="Open the full plan"
			onClick={onOpen}
			className="block w-full text-left"
		>
			{/* pad keeps centered strokes + the glow halo inside the frame; the
		    cap keeps node text at or below chat prose size while still filling
		    the column when it can (owner, plan-graph refinement round 1). */}
		<PlanDiagram
			layout={plan.layout}
			nodes={data.nodes}
			edges={data.edges}
			statusOf={statusOf}
			markerId={markerId}
			pad={GRAPH_PAD}
			textCap={appearance.proseFontSize}
			monochrome
		/>
		<PlanLayoutProbe probe={plan.probe} />
		</button>
</Hint>
	);
}

// ─── The live plan popup ──────────────────────────────────────────────────────


/** The popup shows the glow, so its frame pads by the glow's reach —
 *  the in-chat block (monochrome, no glow) stays tight at GRAPH_PAD. */
const POPUP_PAD = GLOW_REACH;

// The pan/zoom math now lives in components/pan-zoom.ts (shared with the
// mermaid focus overlay since the session-overlay wave, 2026-09-19) — same
// fit-floor semantics: fully zoomed out IS the fit, panning locks at the
// floor, zoom ceiling 4× for reading node titles closely.

/**
 * The full plan, live: latest tree + statuses derived at click time. Esc
 * or the X closes it; drag pans, wheel zooms to the cursor,
 * the zoom floor is the fit (panning locks at it — nothing to move).
 *
 * SESSION-SCOPED since the chrome-melt wave (2026-09-19): it mounts
 * ABSOLUTE inside the chat page's session-area div (chat.tsx) — below the
 * 60px drag bar, right of the sidebar — instead of a fixed inset-0 overlay.
 * The top bar stays sharp and draggable, and the X can never land in drag
 * territory. Surface 80% + blur (owner decision): the transcript ghosts
 * through while the focus owns the session area.
 */
export function PlanPopup({ messages, onClose, nodeLink, onFollowNode, chatId, study }: {
	chatId?: string;
	study?: () => void;
	messages: readonly PopupMessage[];
	onClose: () => void;
	nodeLink?: (id: string) => { href: string; label: string } | undefined;
	onFollowNode?: (href: string) => void;
}) {
	const tree = useMemo(() => latestTree(messages), [messages]);
	const statuses = useMemo(
		() => (tree ? derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1]) : null),
		[tree, messages],
	);
	const statusOf = (id: string): PlanNodeStatus => (statuses ? derivedNodeStatus(statuses, id) : "upcoming");

	const [saved, setSaved] = useState<{ chatId: string; treeKey: string; report: PlanReadiness }>();
	const [page, change] = useState<PlanPage>({ list: false });
	const [failed, setFailed] = useState(false);
	const [refresh, retry] = useState(0);
	const treeKey = JSON.stringify(tree?.nodes.map(n => [n.id, n.title]));
	const report = saved && saved.chatId === chatId && saved.treeKey === treeKey ? saved.report : undefined;
	useEffect(() => {
		if (!chatId || !treeKey) return;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		async function read(id: string) {
			try {
				const response = await fetch("/api/study?view=readiness&session=" + encodeURIComponent(id),
					{ cache: "no-store", signal: controller.signal });
				if (!response.ok) throw Error();
				const result: PlanReadiness = await response.json();
				if (JSON.stringify(result.topics.map(t => [t.id, t.title])) !== treeKey) throw Error();
				if (controller.signal.aborted) return;
				setSaved({ chatId: id, treeKey: treeKey!, report: result });
				setFailed(false);
			} catch {
				if (controller.signal.aborted) return;
				setFailed(true);
			}
			timer = setTimeout(() => read(id), 30_000);
		}
		void read(chatId);
		return () => { controller.abort(); clearTimeout(timer); };
	}, [chatId, treeKey, refresh, messages.length]);
	const grades = useMemo(() => report && new Map(report.topics.map(t => [t.id, t])), [report]);
	const rootRef = useRef<HTMLDivElement>(null);
	const layer = usePageSurfaceLayer({
		enabled: true, rootRef,
		onClose: () => { onClose(); return "closed"; },
	});

	// ── pan/zoom viewport (harvested semantics: fit floor = the default) ──
	// The full canvas owns pan and fit. The close and zoom overlays don't
	// take space from it.
	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useEffect(() => {
		const el = viewportRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	// ONE layout for both the fit math and the drawing — measured once, so
	// the zoom-to-fit frames exactly the boxes on screen.
	const plan = usePlanLayout(tree, !!grades);
	const { layout } = plan;
	// The fit box is the PADDED ink box — the diagram renders with POPUP_PAD
	// (= the glow's reach) so the blurred glow never clips at the frame, and
	// the fit must account for that padding.
	const box = useMemo(
		() => (tree ? { w: layout.width + 2 * POPUP_PAD, h: layout.height + 2 * POPUP_PAD } : { w: 0, h: 0 }),
		[tree, layout],
	);
	const fitZoom = useMemo(() => fitZoomFor(box, size), [box, size]);

	const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
	const userAdjustedRef = useRef(false);
	const atFloor = view.zoom <= fitZoom + 1e-9;
	// The transition stays off until the FIRST fit has been applied — the
	// popup paints at the fit directly instead of flying in from the initial
	// top-left zoom:1 state (owner, plan-graph round 4).
	const [settled, setSettled] = useState(false);

	useEffect(() => {
		if (atFloor) userAdjustedRef.current = false;
	}, [atFloor]);
	useEffect(() => {
		if (userAdjustedRef.current || !size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
		// Enable the transition only AFTER the fit has painted: flipping
		// settled in the SAME commit lets the browser animate from the
		// initial top-left zoom:1 state — the fly-in the owner keeps
		// seeing (round 4's gate wasn't enough; round 7 fix).
		const raf = requestAnimationFrame(() => setSettled(true));
		return () => cancelAnimationFrame(raf);
	}, [fitZoom, size, box]);

	useEffect(() => {
		// Listen on this frame to include the sibling corner X, without
		// receiving wheel from other covers or portals.
		const frame = rootRef.current;
		const viewport = viewportRef.current;
		if (!frame || !viewport) return;
		const onWheel = (e: WheelEvent) => {
			if ((e.target as Element).closest?.(".rn-panel")) return;
			e.preventDefault();
			const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
			const factor = Math.exp(-dy * 0.0015);
			const rect = viewport.getBoundingClientRect();
			setView((v) =>
				zoomedGraphView(v, factor, fitZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top }, box, size),
			);
			userAdjustedRef.current = true;
		};
		frame.addEventListener("wheel", onWheel, { passive: false });
		return () => frame.removeEventListener("wheel", onWheel);
	}, [fitZoom, box, size]);

	// Smooth zoom: the transform eases between states (CSS retargets from the
	// current computed value, so chained wheel ticks stay fluid). Panning is
	// per-frame — the transition is off while dragging or it rubber-bands.
	const [panning, setPanning] = useState(false);
	const dragRef = useRef<{ pointerId: number; px: number; py: number; x: number; y: number; link: Element | null; moved: boolean } | null>(null);
	const draggedLinkRef = useRef<Element | null>(null);
	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		const target = e.target as Element;
		if (target.closest("button")) return;
		draggedLinkRef.current = null;
		const link = target.closest("a");
		// At fit there is nothing to pan, but a drag still isn't a link click.
		if (atFloor && !link) return;
		dragRef.current = { pointerId: e.pointerId, px: e.clientX, py: e.clientY, x: view.x, y: view.y, link, moved: false };
		if (!atFloor) {
			setPanning(true);
			e.currentTarget.classList.add("cursor-grabbing");
		}
		// Capture on the link so a stationary click still targets it.
		// Its pointer events bubble to the viewport just like other pans.
		(link ?? e.currentTarget).setPointerCapture(e.pointerId);
	};
	const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d || d.pointerId !== e.pointerId) return;
		const dx = e.clientX - d.px, dy = e.clientY - d.py;
		if (d.link && !d.moved && Math.hypot(dx, dy) < 5) return;
		d.moved = true;
		setView((v) => v.zoom <= fitZoom + 1e-9 ? v : { ...v, x: d.x + dx, y: d.y + dy });
	};
	const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d || d.pointerId !== e.pointerId) return;
		dragRef.current = null;
		if (d.moved) {
			draggedLinkRef.current = d.link;
			if (!atFloor) userAdjustedRef.current = true;
		}
		setPanning(false);
		e.currentTarget.classList.remove("cursor-grabbing");
	};
	const clickNode = (href: string, e: React.MouseEvent<Element>) => {
		// Keyboard activation has no click count and is never part of a drag.
		if (e.detail !== 0 && draggedLinkRef.current === e.currentTarget) {
			draggedLinkRef.current = null;
			e.preventDefault();
			return;
		}
		if (grades) {
			e.preventDefault();
			change({ list: false, id: decodeURIComponent(href.slice(1)) });
			return;
		}
		if (!onFollowNode || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		e.preventDefault();
		onFollowNode(href);
	};
	const stepZoom = (factor: number) => {
		userAdjustedRef.current = true;
		setView((v) => zoomedGraphView(v, factor, fitZoom, { x: size.w / 2, y: size.h / 2 }, box, size));
	};
	const fitView = () => {
		userAdjustedRef.current = false;
		if (!size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
	};

	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");

	return (
		<InteractionLayerOwner.Provider value={layer.id}>
		<PageSurfaceFrame ref={rootRef} data-testid="plan-popup" zIndex={layer.zIndex}
			role="region" aria-label="The full plan"
			cornerClose={{ onClose, testId: "plan-popup-close", wrap: button => <Hint label="Close" binding="escape" side="left">{button}</Hint> }}>
			{chatId && failed && <button type="button" className="p-3 text-sm" onClick={() => retry(n => n + 1)}>
				Couldn’t refresh grades. Retry</button>}
			{report && <ReadinessPanel report={report} current={statuses?.current} page={page} change={change}
				stale={failed} study={!failed ? study : undefined} link={nodeLink} follow={onFollowNode} />}
			<div
				ref={viewportRef}
				data-plan-viewport=""
				className={cn(
					"relative min-h-0 flex-1 touch-none overflow-hidden select-none",
					atFloor ? "cursor-default" : "cursor-grab",
				)}
				onPointerDown={startDrag}
				onPointerMove={moveDrag}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
			>
				{tree ? (
					<>
						<div
							className="absolute top-0 left-0 origin-top-left"
							style={{
								transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
								// Hidden until the first fit has APPLIED — the fit runs in an
								// effect (after paint), so an opacity-gated chart can never flash
								// at the initial top-left zoom:1 state (same fix as the mermaid
								// overlay; transition-gating alone didn't hide the fly-in the
								// owner kept seeing in rounds 4–7).
								opacity: settled ? 1 : 0,
								transition:
									panning || !settled
										? "none"
										: "transform 180ms ease-out, opacity 160ms ease-out",
							}}
						>
							<PlanDiagram
								layout={plan.layout}
								nodes={tree.nodes}
								edges={tree.edges}
								statusOf={statusOf}
								glowId={statuses?.current ?? null}
								markerId={markerId}
								pad={POPUP_PAD}
								grades={grades}
								nodeLink={grades ? id => {
									const t = grades.get(id);
									return t && { href: "#" + encodeURIComponent(id), label: gradeLabel(t) + ". Show evidence" };
								} : nodeLink}
								onNodeClick={clickNode}
								naturalSize
							/>
						</div>
						<PlanLayoutProbe probe={plan.probe} />
						<div className="pointer-events-none absolute inset-x-2 bottom-2 flex flex-wrap items-end justify-between gap-2">
							<span className="min-w-0 text-xs text-muted-foreground/60">Drag to pan · scroll to zoom</span>
							<div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
								<Hint label="Zoom out" side="bottom">
									<button
										type="button"
										aria-label="Zoom out"
										onClick={() => stepZoom(1 / 1.25)}
										className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
									>
										<MinusIcon className="size-3.5" />
									</button>
								</Hint>
								<Hint label="Fit plan to screen" side="bottom">
									<button
										type="button"
										aria-label="Fit plan to screen"
										onClick={fitView}
										data-testid="plan-popup-fit"
										className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
									>
										<MaximizeIcon className="size-3.5" />
									</button>
								</Hint>
								<Hint label="Zoom in" side="bottom">
									<button
										type="button"
										aria-label="Zoom in"
										onClick={() => stepZoom(1.25)}
										className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
									>
										<PlusIcon className="size-3.5" />
									</button>
								</Hint>
							</div>
						</div>
					</>
				) : (
					<div className="flex h-full items-center justify-center text-sm text-muted-foreground">
						No plan in this session yet.
					</div>
				)}
			</div>
		</PageSurfaceFrame>
		</InteractionLayerOwner.Provider>
	);
}
