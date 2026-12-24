import { useState } from "react";
import { ReadinessPanel, gradeLabel } from "../../components/plan-readiness.tsx";
import { createRoot } from "react-dom/client";
import { blockLayout } from "../../components/plan-layout.ts";
import { PlanDiagram, GLOW_REACH } from "../../components/plan-diagram.tsx";
import { fitGraphView, fitZoomFor, zoomedGraphView } from "../../components/pan-zoom.ts";

const main = document.querySelector("main");
main.innerHTML = '<header></header><div id="summary"></div><div id="viewport"><div id="graph"></div></div>' +
	'<nav><button aria-label="Zoom out">−</button><button>Fit</button><button aria-label="Zoom in">+</button><button id="focus">Full map</button></nav>';
const viewport = document.querySelector("#viewport");
const graph = document.querySelector("#graph");
const root = createRoot(graph);
const panel = createRoot(document.querySelector("#summary"));
let view, box, size, floor;
function draw() {
	if (!view) return;
	graph.style.transform = "translate(" + view.x + "px," + view.y + "px) scale(" + view.zoom + ")";
}
function fit() {
	if (!graph.clientWidth || !graph.clientHeight) return;
	box = { w: graph.clientWidth, h: graph.clientHeight };
	size = { w: viewport.clientWidth, h: viewport.clientHeight };
	floor = fitZoomFor(box, size);
	view = fitGraphView(box, size, floor);
	draw();
}
function zoom(factor, point) {
	if (!view) return;
	view = zoomedGraphView(view, factor, floor, point ?? { x: size.w / 2, y: size.h / 2 }, box, size);
	draw();
}
const [minus, reset, plus, focus] = document.querySelectorAll("button");
minus.onclick = () => zoom(1 / 1.6);
reset.onclick = fit;
plus.onclick = () => zoom(1.6);
const resize = new ResizeObserver(fit);
resize.observe(viewport);
resize.observe(graph);

const pointers = new Map();
let pressed, dragged = false;
function gesture() {
	const [a, b = a] = pointers.values();
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(b.x - a.x, b.y - a.y) };
}
function remember(event) {
	const rect = viewport.getBoundingClientRect();
	pointers.set(event.pointerId, { x: event.clientX - rect.left, y: event.clientY - rect.top });
}
viewport.onpointerdown = event => {
	if (!pointers.size) {
		pressed = { x: event.clientX, y: event.clientY };
		dragged = false;
	} else dragged = true;
	(event.target.closest("a") ?? viewport).setPointerCapture(event.pointerId);
	remember(event);
};
viewport.onpointerup = viewport.onpointercancel = viewport.onlostpointercapture = event => pointers.delete(event.pointerId);
viewport.onpointermove = event => {
	if (!pointers.has(event.pointerId) || !view) return;
	if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 6) dragged = true;
	const before = gesture();
	remember(event);
	const after = gesture();
	if (before.span && after.span) zoom(after.span / before.span, before);
	if (view.zoom <= floor) return;
	const clamp = (p, length, extent) => Math.min(length - 32, Math.max(32 - extent * view.zoom, p));
	view.x = clamp(view.x + after.x - before.x, size.w, box.w);
	view.y = clamp(view.y + after.y - before.y, size.h, box.h);
	draw();
};

function Summary({ report, current, study, select, stale }) {
	const [page, change] = useState({ list: false });
	select.current = change;
	return <ReadinessPanel report={report} current={current} page={page} change={change} study={study} stale={stale} />;
}
// On a phone the complete graph can shrink to a few pixels per title.
// Keep the immediate dependencies legible and preserve the full DAG on demand.
const measure = document.createElement("canvas").getContext("2d");
measure.font = "600 12px " + getComputedStyle(document.body).fontFamily;
const mobileMeasure = {
	fontSize: 12,
	width: text => measure.measureText(text).width,
	lines(title, width) {
		const lines = [];
		for (const word of title.trim().split(/\s+/)) {
			const end = lines.length - 1;
			const joined = lines[end] + " " + word;
			if (end >= 0 && this.width(joined) <= width) lines[end] = joined;
			else lines.push(word);
		}
		return lines;
	},
};
let showAll = false;
function branch(nodes, edges, current) {
	const related = new Set([current]);
	for (const dir of ["from", "to"]) {
		const adjacent = edges.filter(e => e[dir] === current);
		for (const edge of adjacent.slice(0, 2)) related.add(dir === "from" ? edge.to : edge.from);
	}
	if (related.size === 1) return;
	return { nodes: nodes.filter(n => related.has(n.id)), edges: edges.filter(e => related.has(e.from) && related.has(e.to)) };
}
const selection = {};
window.render = ({ nodes, edges, readiness, canStudy, readinessFailed }, fontSize, compact) => {
	document.querySelector("nav").hidden = compact;
	document.documentElement.style.fontSize = fontSize + "px";
	const current = nodes.find(n => n.status === "current");
	const statuses = new Map(nodes.map(n => [n.id, n.status]));
	const report = !compact && readiness;
	const header = document.querySelector("header");
	header.hidden = !!report;
	header.textContent = readinessFailed ? "Grades unavailable or out of date. Retrying…"
		: current ? "Current · " + current.title : "No current topic yet";
	const grades = report ? new Map(report.topics.map(t => [t.id, t])) : undefined;
	panel.render(report ? <Summary report={report} current={current?.id} select={selection} stale={readinessFailed}
		study={canStudy ? () => window.webkit.messageHandlers.studyWeakest.postMessage(report.weakest) : undefined} /> : null);
	const anchor = current?.id ?? report?.weakest ?? nodes[0]?.id;
	const local = report && anchor && nodes.length > 6 && branch(nodes, edges, anchor);
	focus.hidden = !local;
	focus.textContent = showAll ? "Branch" : "Full map";
	focus.onclick = () => {
		showAll = !showAll;
		window.render({ nodes, edges, readiness, canStudy, readinessFailed }, fontSize, compact);
	};
	const visible = local && !showAll ? local : { nodes, edges };
	root.render(<PlanDiagram layout={blockLayout(visible.nodes, visible.edges, mobileMeasure, !!report)} nodes={visible.nodes} edges={visible.edges}
		markerId="live" pad={GLOW_REACH} naturalSize grades={grades} nodeLink={grades ? id => {
			const topic = grades.get(id);
			return topic && { href: "#" + encodeURIComponent(id), label: gradeLabel(topic) + ". Show evidence" };
		} : undefined}
		onNodeClick={(href, event) => {
			event.preventDefault();
			if (event.detail === 0 || !dragged) selection.current?.({ list: false, id: decodeURIComponent(href.slice(1)) });
		}}
		statusOf={id => statuses.get(id) ?? "upcoming"} glowId={current?.id} />);
};
