import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

test("iPhone feedback opens independently in place and respects the shared default", async () => {
	const { window, document } = parseHTML("<html><body><main></main></body></html>");
	const main = document.querySelector("main")!;
	const heights: unknown[] = [];
	Object.assign(document, { compatMode: "CSS1Compat", fonts: { ready: Promise.resolve() } });
	Object.assign(main, { getBoundingClientRect: () => ({ height: main.querySelectorAll("div:not([hidden])").length * 100 }) });
	Object.assign(window, { webkit: { messageHandlers: { height: { postMessage: (value: unknown) => heights.push(value) } } } });
	Object.assign(globalThis, { document, window, ResizeObserver: class { observe() {} } });
	await import("../ios/web/prose.mjs");
	const entries = [
		{ role: "feedback", text: "Correct" },
		{ role: "feedback", text: "Because **this**", feedback: { id: "quiz", kind: "why" } },
		{ role: "feedback", text: "Grading details", feedback: { id: "written", kind: "answer" } },
	];
	assert.ok("render" in window && typeof window.render === "function");
	const { render: renderPage } = window;
	const render = (expanded: boolean | null) => renderPage(entries, 17, false, expanded);
	const buttons = () => [...main.querySelectorAll("button")];
	const states = () => buttons().map(button => button.getAttribute("aria-expanded"));
	render(false);
	assert.deepEqual(buttons().map(b => b.textContent), ["Why", "Model answer"]);
	assert.deepEqual(states(), ["false", "false"]);
	assert.equal(main.querySelector("div")?.textContent, "Correct");
	assert.doesNotMatch(main.textContent, /Because|Grading/);
	buttons()[1]!.click();
	assert.deepEqual(heights.at(-1), { height: 200, preservePosition: true });
	assert.deepEqual(states(), ["false", "true"]);
	entries.splice(2, 0, { role: "feedback", text: "Tutor score 50%" });
	render(false);
	assert.deepEqual(states(), ["false", "true"]);
	assert.match(main.textContent, /Tutor score 50%/);
	buttons()[1]!.click();
	assert.equal(buttons()[1]!.nextElementSibling?.hasAttribute("hidden"), true);
	buttons()[0]!.click();
	assert.equal(main.querySelector("strong")?.textContent, "this");
	assert.deepEqual(states(), ["true", "false"]);
	render(true);
	assert.deepEqual(states(), ["true", "true"]);
	buttons()[0]!.click();
	render(true);
	assert.deepEqual(states(), ["false", "true"]);
	render(null); // The iPad keeps full feedback.
	assert.equal(buttons().length, 0);
	assert.match(main.textContent, /Because this.*Grading details/);
});
