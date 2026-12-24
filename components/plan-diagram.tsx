"use client";

import { gradeLabel } from "./plan-readiness.tsx";
import type { TopicReadiness } from "@/src/core";
import { cn } from "@/lib/utils";
import { edgePathD, HEAD_H, HEAD_W, NODE_W_MIN, STROKE_W, type LayoutNode, type PlanLayout } from "./plan-layout.ts";
import type { PlanNodeStatus } from "@/src/core";

/** The label type every plan view draws its titles in. Width-relevant
 *  classes only (size + weight) — the probe measures with exactly these.
 *  font-medium is the HEAVIEST weight any status draws (the current node,
 *  TEXT.current below), so every box fits its text at any status and the
 *  layout never shifts when the current step moves (owner, #671 design). */
export const LABEL_TYPE = "text-xs";

/** SVG-unit padding around the layout extent: strokes are centered on the
 *  geometry (half bleeds outside the extent) and the glow halo reaches −4 —
 *  without this pad the outermost node borders clip at the svg edge. */
export const GRAPH_PAD = 8;
/** The current node's yellow glow: a fill blurred so it bleeds over the
 *  node's edges (owner). A Gaussian's visible spread is ≈3σ, so the glow
 *  reaches GLOW_MARGIN + 3·GLOW_BLUR past the node — any surface that
 *  shows the glow must pad its viewBox by GLOW_REACH or the blur clips
 *  at the frame edge (owner: extend the container padding to fit it). */
export const GLOW_MARGIN = 8;
export const GLOW_BLUR = 5;
export const GLOW_REACH = GLOW_MARGIN + 3 * GLOW_BLUR;

// ─── The owner's arrowhead (plan-graph round 5) ──────────────────────────────

/** Baked from arrowhead_1.svg (the CM/MJX long-arrow head), transform chain
 *  collapsed: viewBox 0 0 50.2 104, tip at (50.2, 52), notch mouth at
 *  x 27.2 with a 9.6-tall opening — at full height 104 the tail opening
 *  is ≈10, per the owner's spec. Solid strong-ink fill, no padding. */
export const ARROW_HEAD = "M48,55.2C49.4,54.6 50.2,53.4 50.2,52C50.2,50.6 49.4,49.4 48,48.8C38.2,45.6 29.2,38.8 21,28.4C15.2,21.4 11.4,13.2 9.6,3.8C9,1.2 7.4,0 4.8,0C1.6,0 0,1.6 0,5L0.2,5.6C3.6,23 12.6,36.8 27.2,47.2L27.2,56.8C12.6,67.2 3.6,81 0.2,98.4L0,99C0,102.4 1.6,104 4.8,104C7.4,104 9,102.8 9.6,100.2C11.4,90.8 15.2,82.6 21,75.6C29.2,65.2 38.2,58.4 48,55.2Z";

// ─── Status styling (the retired panel's color language, unchanged) ──────────

// The simple look (owner, plan-graph round 4): rectangular boxes,
// outlines/arrows/text in the strong line ink (white in dark, the
// foreground in light); no fill on visited, today's gray look on upcoming,
// and the current node carries a faint yellow glow (a blurred yellow fill
// bleeding over the edges). The IN-CHAT block is monochrome instead — no
// status language; the popup/window show the progression.
const BOX: Record<PlanNodeStatus, string> = {
	// 50%-opacity app background instead of true transparency: a routed
	// edge passing behind the box composites UNDER the fill — dimmed to
	// half, not shown straight through (owner, round 9).
	visited: "fill-background/50 stroke-line-strong",
	current: "fill-background/50 stroke-line-strong",
	// The grayed-out not-yet-visited look stays as-is (owner).
	upcoming: "fill-card stroke-border",
};
// Every label's size + weight must stay within PROBE_TYPE (the probe
// measures the heaviest of them), or boxes stop fitting their text.
const TEXT: Record<PlanNodeStatus, string> = {
	visited: `fill-line-strong ${LABEL_TYPE}`,
	current: `fill-line-strong ${LABEL_TYPE} font-medium`,
	upcoming: `fill-muted-foreground/80 ${LABEL_TYPE}`,
};
// The in-chat block speaks the dock language now (owner, plan-hug
// round 2026-10-07): boxes in the lighter background variant like
// the composer/dock shells — but the outlines STAY the strong line ink,
// white in dark (owner follow-up: the gray fill is good, white box edges).
const MONO_BOX = "fill-card stroke-line-strong";
const MONO_TEXT = `fill-foreground ${LABEL_TYPE}`;

/** The diagram itself: positioned nodes + bezier edges, drawn from the
 *  layout usePlanLayout hands it (`plan`) — every input is data, so SSR
 *  render tests pin the whole thing. The root sets font-family
 *  var(--font-prose): node titles render in the READING font, not the mono
 *  UI font (owner, 2026-09-26) — and the runtime var rides the Appearance
 *  reading-font override (the utility can't: @theme inline bakes literals —
 *  the --font-title trap). Its hidden sibling probe uses the same token. */
export function PlanDiagram({
	layout,
	nodes,
	edges,
	statusOf,
	glowId,
	markerId,
	viewBoxOverride,
	pad: padUnits,
	textCap,
	naturalSize,
	monochrome,
	fill,
	nodeLink,
	onNodeClick,
	grades,
}: {
	grades?: ReadonlyMap<string, TopicReadiness>;
	/** usePlanLayout's result for these same nodes + edges. */
	layout: PlanLayout;
	nodes: readonly LayoutNode[];
	edges: ReadonlyArray<{ from: string; to: string }>;
	statusOf: (id: string) => PlanNodeStatus;
	glowId?: string | null;
	markerId: string;
	/** A windowed viewBox (the plan window) instead of the full extent. */
	viewBoxOverride?: string;
	/** Pads the viewBox by this many svg units so centered strokes and the
	 *  glow halo never clip at the extent edges (full-extent renders only). */
	pad?: number;
	/** The largest on-screen label size (px): the diagram fills its column
	 *  but never scales labels past this. Callers pass the chat's reading
	 *  size (Appearance proseFontSize), so plan text never outgrows prose. */
	textCap?: number;
	/** Renders at the viewBox width in px (1 svg unit = 1 px at zoom 1) —
	 *  the popup's transform math depends on it; w-full inside the popup's
	 *  shrink-to-fit wrapper resolved to the popup width and broke fit. */
	naturalSize?: boolean;
	/** The in-chat block's mode: every node in the strong line ink (stroke
	 *  and text, no glow) — statuses never show in the transcript (owner). */
	monochrome?: boolean;
	/** Meet-fits the diagram inside a fixed box (h-full w-full — the svg's
	 *  default preserveAspectRatio centers + contains the viewBox): the
	 *  dock band's marginalia mode, where the diagram must fit BOTH the
	 *  flank's width and the band's height rather than run width-first. */
	fill?: boolean;
	/** Only the live popup provides navigation; frozen plan blocks stay diagrams. */
	nodeLink?: (id: string) => { href: string; label: string } | undefined;
	onNodeClick?: (href: string, event: React.MouseEvent<Element>) => void;
}) {
	// Pad only the full-extent render — the plan window's override viewBox is
	// a deliberate viewport crop, and the popup keeps its own fit margins.
	const pad = viewBoxOverride ? 0 : (padUnits ?? 0);
	const w = Math.max(layout.width, 1);
	const h = Math.max(layout.height, 1);
	const vbW = w + 2 * pad;
	const vbH = h + 2 * pad;
	// The origin rides the ink extent (owner, 2026-10-10): an arrow
	// bulging past zero shifts the viewBox with it instead of clipping.
	// Zero-origin plans (the ordinary case) render exactly as before.
	const ox = viewBoxOverride ? 0 : (layout.originX ?? 0);
	const oy = viewBoxOverride ? 0 : (layout.originY ?? 0);
	return (
		<svg
			viewBox={viewBoxOverride ?? `${ox - pad} ${oy - pad} ${vbW} ${vbH}`}
			className={`block ${fill ? "h-full w-full" : `h-auto${naturalSize ? "" : " w-full"}`}${textCap ? " mx-auto" : ""}`}
			style={{
				// The READING font (owner, 2026-09-26) — the same runtime token
				// consumed by font-prose, so Appearance changes reach SVG text.
				fontFamily: "var(--font-prose)",
				...(textCap
					? { maxWidth: `${Math.round(((vbW * textCap) / layout.fontSize) * 100) / 100}px` }
					: naturalSize
						? { width: `${vbW}px` }
						: {}),
			}}
			role={nodeLink ? "group" : "img"}
			aria-label="Plan diagram"
		>
			<defs>
				<marker
					id={markerId}
					viewBox="0 0 50.2 104"
					refX={27.2}
					refY={52}
					markerWidth={HEAD_W}
					markerHeight={HEAD_H}
					markerUnits="userSpaceOnUse"
					orient="auto"
				>
					{/* The owner's arrowhead. The mouth (x 27.2) sits at refX so the
					    line ends AT the notch — the tip beyond it is solid fill. */}
					<path d={ARROW_HEAD} className="fill-line-strong" />
				</marker>
				{/* Same head, grayed — arrows into not-yet-visited nodes are
				    grayed out like the nodes themselves (owner, round 6). */}
				<marker
					id={`${markerId}-dim`}
					viewBox="0 0 50.2 104"
					refX={27.2}
					refY={52}
					markerWidth={HEAD_W}
					markerHeight={HEAD_H}
					markerUnits="userSpaceOnUse"
					orient="auto"
				>
					<path d={ARROW_HEAD} className="fill-border" />
				</marker>
				{/* The current node's highlight: a faint yellow fill BLURRED so it
				    bleeds out over the node's edges (owner). Generous filter region
				    so the blur never clips at its own bounds. */}
				<filter id={`${markerId}-glow`} x="-60%" y="-60%" width="220%" height="220%">
					<feGaussianBlur stdDeviation={GLOW_BLUR} />
				</filter>
			</defs>
			{edges.map((e) => {
				// Dagre's route for this edge: border-intersected waypoints —
				// the line leaves/enters nodes on whatever side dagre chose
				// (mermaid's drawing, owner round 11). Unroutable edges
				// (dangling endpoints) draw nothing.
				const pts = layout.edgePts.get(`${e.from}->${e.to}`);
				if (!pts) return null;
				// The target's box — drives the docking gap + entry-angle clamp.
				const tx = layout.x.get(e.to);
				const ty = layout.y.get(e.to);
				const target =
					tx !== undefined && ty !== undefined
						? { x: tx, y: ty, w: layout.nodeW.get(e.to) ?? NODE_W_MIN, h: layout.nodeH.get(e.to) ?? 0 }
						: undefined;
				// An arrow is white only when BOTH its ends are white (owner,
				// 2026-09-26): origin AND terminal covered — a gray box's outgoing
				// arrows stay gray even when they point into covered territory
				// (supersedes round 6's target-only rule); the in-chat block
				// stays all-white.
				const dim =
					!monochrome &&
					(statusOf(e.from) === "upcoming" || statusOf(e.to) === "upcoming");
				return (
					<path
						key={`${e.from}->${e.to}`}
						d={edgePathD(pts, target)}
						className={dim ? "fill-none stroke-border" : "fill-none stroke-line-strong"}
						strokeWidth={STROKE_W}
						markerEnd={`url(#${markerId}${dim ? "-dim" : ""})`}
					/>
				);
			})}
			{nodes.map((n) => {
				const status = statusOf(n.id);
				const grade = grades?.get(n.id);
				const glow = n.id === glowId && !monochrome && !grade;
				const lines = layout.lines.get(n.id) ?? [n.title];
				// The box hugs its measured, wrapped lines; text centers in it
				// both ways — each line's middle sits on its own row's middle
				// (dominant-baseline central), so no font-specific baseline
				// offset is needed.
				const h = layout.nodeH.get(n.id) ?? 0;
				const w = layout.nodeW.get(n.id) ?? NODE_W_MIN;
				const y0 = (h - (grade ? 20 : 0) - lines.length * layout.lineH) / 2 + layout.lineH / 2;
				const link = nodeLink?.(n.id);
				const node = (
					<g
						key={n.id}
						transform={`translate(${layout.x.get(n.id) ?? 0}, ${layout.y.get(n.id) ?? 0})`}
						data-testid={`plan-node-${n.id}`}
						data-status={status}
						className={grade ? "rn-node" : undefined}
						data-grade={grade?.level}
					>
						{/* Rectangular — no corner rounding (owner). */}
						<rect
							width={w}
							height={h}
							className={grade ? undefined : cn(monochrome ? MONO_BOX : BOX[status], link && "transition-colors group-hover/plan-node:fill-accent group-focus-visible/plan-node:stroke-ring group-focus-visible/plan-node:stroke-2")}
							strokeWidth={STROKE_W}
						/>
						{glow && (
							// The current node's highlight: faint yellow, blurred so it
							// bleeds over the edges — static, no pulse (owner, round 6).
							// Paints ABOVE the box fill (owner, round 10): the round-9
							// background fill no longer dims the glow inside the box,
							// while edges behind the box still dim under that fill.
							<rect
								x={-GLOW_MARGIN}
								y={-GLOW_MARGIN}
								width={w + 2 * GLOW_MARGIN}
								height={h + 2 * GLOW_MARGIN}
								className="fill-yellow-400/25"
								filter={`url(#${markerId}-glow)`}
							/>
						)}
						{lines.map((line, i) => (
							<text
								key={i}
								x={w / 2}
								y={y0 + i * layout.lineH}
								textAnchor="middle"
								dominantBaseline="central"
								className={grade ? LABEL_TYPE : monochrome ? MONO_TEXT : TEXT[status]}
							>
								{line}
							</text>
						))}
						{grade && <text className="rn-score" x={w/2} y={h - 12} textAnchor="middle" dominantBaseline="central">
							{gradeLabel(grade)}
						</text>}
					</g>
				);
				return link ? <a key={n.id} href={link.href} aria-label={`${n.title}: ${link.label}`} className="group/plan-node cursor-pointer"
					onClick={event => onNodeClick?.(link.href, event)}>{node}</a> : node;
			})}
		</svg>
	);
}
