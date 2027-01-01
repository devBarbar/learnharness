import { markdown } from "./markdown.mjs";
import { INITIAL_DEMO_BRIDGE_STATE, reduceDemoBridgeState } from "../../src/core/demo-bridge.ts";

const root = document.querySelector("main");
let reported, rendered = 0, preservePosition = false;
// The lesson follows new content to its end. Local interactions resize the page in place.
const measure = (preserve = preservePosition) => {
	const height = Math.ceil(root.getBoundingClientRect().height);
	if (height === reported) return;
	reported = height;
	window.webkit.messageHandlers.height.postMessage(preserve ? { height, preservePosition: true } : height);
};
new ResizeObserver(() => measure()).observe(root);

const frames = new Map();
window.addEventListener("message", event => {
	for (const [frame, state] of frames) {
		if (!frame.isConnected) { frames.delete(frame); continue; }
		if (event.source !== frame.contentWindow) continue;
		const next = reduceDemoBridgeState(state, event.data);
		frames.set(frame, next);
		if (next.height) frame.style.height = next.height + "px";
		if (next.error) frame.nextElementSibling.hidden = false;
		measure(performance.now() - rendered > 5000);
	}
});

// A demo is a page the AI wrote. It runs in its own frame, apart from the lesson and the app.
function demoFrame(demo, title) {
	const frame = document.createElement("iframe");
	frame.title = title;
	frame.setAttribute("sandbox", "allow-scripts");
	frame.setAttribute("scrolling", "no");
	frame.src = "lh-demo://lesson/" + encodeURIComponent(demo.id);
	frames.set(frame, INITIAL_DEMO_BRIDGE_STATE);
	const problem = document.createElement("p");
	problem.textContent = "Part of this demo isn’t working. Ask your tutor for a new version.";
	problem.hidden = true;
	const enlarge = document.createElement("button");
	enlarge.className = "enlarge";
	enlarge.type = "button";
	enlarge.textContent = "Full screen";
	enlarge.setAttribute("aria-label", "Open " + title + " full screen");
	enlarge.addEventListener("click", event => {
		if (event.isTrusted) window.webkit.messageHandlers.demo.postMessage(demo.id);
	});
	return [frame, problem, enlarge];
}

// A score can arrive later and shift the answer to a different transcript index.
const overrides = new Map();
let feedbackDefault;
function feedbackToggle(section, feedback, text) {
	const why = feedback.kind === "why";
	const button = document.createElement("button");
	button.type = "button";
	const body = document.createElement("div");
	function show(open) {
		button.textContent = why ? (open ? "Hide why" : "Why") : (open ? "Hide model answer" : "Model answer");
		button.setAttribute("aria-expanded", String(open));
		if (open && !body.hasChildNodes()) body.innerHTML = markdown(text);
		body.hidden = !open;
	}
	show(overrides.get(feedback.id) ?? feedbackDefault);
	button.addEventListener("click", () => {
		const open = body.hidden;
		overrides.set(feedback.id, open);
		show(open);
		preservePosition = true;
		measure();
	});
	section.dataset.disclosure = feedback.kind;
	section.append(button, body);
}

// Keep unchanged transcript nodes when a new message arrives.
window.render = (entries, size, _compact, expandFeedback) => {
	preservePosition = feedbackDefault !== undefined && feedbackDefault !== expandFeedback;
	if (feedbackDefault !== expandFeedback) overrides.clear();
	feedbackDefault = expandFeedback;
	document.documentElement.style.fontSize = size + "px";
	rendered = performance.now();
	entries.forEach(({ role, text, image, speechKey, demo, feedback }, index) => {
		const old = root.children[index];
		const detail = typeof expandFeedback === "boolean" ? feedback : undefined;
		if (old?.source === text && old.figure === image && old.className === role && old.speechKey === speechKey && old.demo === demo?.id &&
			old.feedbackId === detail?.id && (!detail || (old.dataset.disclosure === detail.kind && old.expandFeedback === expandFeedback))) return;
		const section = document.createElement("section");
		section.className = role;
		if ((role === "prompt" || role === "card") && text.length <= 160 && !text.includes("\n")) section.dataset.short = "";
		section.source = text;
		section.figure = image;
		section.demo = demo?.id;
		if (old) old.replaceWith(section);
		else root.append(section);
		if (detail) {
			section.feedbackId = detail.id;
			section.expandFeedback = expandFeedback;
			feedbackToggle(section, detail, text);
			return;
		}
		if (role === "demo" && demo) {
			const title = document.createElement("header");
			title.textContent = text;
			section.append(title, ...demoFrame(demo, text));
			return;
		}
		if (role === "figure" && /^data:image\/(?:(?:png|jpeg);base64|svg\+xml;charset=utf-8),/.test(image)) {
			const img = document.createElement("img");
			img.className = image.startsWith("data:image/svg") ? "drawing" : "";
			img.src = image;
			img.alt = text || "Lesson figure";
			section.append(img);
		}
		if (!["assistant", "user", "prompt", "detail", "card", "figure"].includes(role)) {
			const label = document.createElement("header");
			label.textContent = role;
			section.append(label);
		}
		const body = document.createElement("div");
		body.innerHTML = markdown(text);
		section.append(body);
		section.speechKey = speechKey;
		if (role === "assistant" && speechKey && window.webkit.messageHandlers.listen) {
			const button = document.createElement("button");
			button.className = "listen";
			button.type = "button";
			button.textContent = "Listen";
			button.setAttribute("aria-label", "Listen to tutor reply");
			button.addEventListener("click", event => {
				if (event.isTrusted) window.webkit.messageHandlers.listen.postMessage(speechKey);
			});
			section.append(button);
		}
	});
	while (root.children.length > entries.length) root.lastChild.remove();
	measure();
	document.fonts.ready.then(() => measure());
};
