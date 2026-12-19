import { createRoot } from "react-dom/client";
import { blockLayout, chartMeasure } from "../../components/plan-layout.ts";
import { PlanDiagram, GLOW_REACH } from "../../components/plan-diagram.tsx";
import { fitGraphView, fitZoomFor, zoomedGraphView } from "../../components/pan-zoom.ts";

const main = document.querySelector("main");
main.innerHTML = '<header></header><div id="viewport"><div id="graph"></div></div>' +
	'<nav><button aria-label="Zoom out">−</button><button>Fit</button><button aria-label="Zoom in">+</button></nav>';
const viewport = document.querySelector("#viewport");
const graph = document.querySelector("#graph");
const root = createRoot(graph);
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
const [minus, reset, plus] = document.querySelectorAll("button");
minus.onclick = () => zoom(1 / 1.6);
reset.onclick = fit;
plus.onclick = () => zoom(1.6);
const resize = new ResizeObserver(fit);
resize.observe(viewport);
resize.observe(graph);

const pointers = new Map();
function gesture() {
	const [a, b = a] = pointers.values();
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(b.x - a.x, b.y - a.y) };
}
function remember(event) {
	const rect = viewport.getBoundingClientRect();
	pointers.set(event.pointerId, { x: event.clientX - rect.left, y: event.clientY - rect.top });
}
viewport.onpointerdown = event => {
	viewport.setPointerCapture(event.pointerId);
	remember(event);
};
viewport.onpointerup = viewport.onpointercancel = viewport.onlostpointercapture = event => pointers.delete(event.pointerId);
viewport.onpointermove = event => {
	if (!pointers.has(event.pointerId) || !view) return;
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

window.render = ({ nodes, edges }, fontSize, compact) => {
	document.querySelector("nav").hidden = compact;
	document.documentElement.style.fontSize = fontSize + "px";
	const current = nodes.find(n => n.status === "current");
	const statuses = new Map(nodes.map(n => [n.id, n.status]));
	document.querySelector("header").textContent = current ? "Current · " + current.title : "No current topic yet";
	root.render(<PlanDiagram layout={blockLayout(nodes, edges, chartMeasure)} nodes={nodes} edges={edges} markerId="live" pad={GLOW_REACH} naturalSize
		statusOf={id => statuses.get(id) ?? "upcoming"} glowId={current?.id} />);
};
