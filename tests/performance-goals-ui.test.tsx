import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PerformanceGoals } from "../components/performance-goals.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

test("the desktop goal dialog resumes the right chat and recovers after another device changes the goal", async () => {
	const goal = {
		id: "g", task: "Assess a trial", conditions: "No hints", criteria: "Cite the design", days: 7,
		sessions: [], attempts: [], comparison: [], next: "Try the whole task unaided",
	};
	let started = false;
	const f = await mountPluginChrome({ activate() {} }, <PerformanceGoals disabled={false} />, {
		pathname: "/",
		fetch: async (url, init) => {
			assert.equal(url, "/api/performance-goals");
			if (init?.method === "POST") {
				assert.deepEqual(JSON.parse(String(init.body)), { op: "start", kind: "attempt", strategy: "", focus: "", id: "g", revision: "a" });
				started = true;
				return Response.json({ error: "Goals changed. Refresh first." }, { status: 409 });
			}
			return Response.json({ revision: started ? "b" : "a", goals: [{ ...goal, pending: started ? "chat_resume" : undefined }] });
		},
	});
	try {
		const button = (label: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes(label))!;
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => { dialog.open = true; };
		await f.click(button("Performance goals"));
		await f.click(button("Assess a trial"));
		await f.click(Array.from(dialog.querySelectorAll<HTMLButtonElement>("section button")).find(b => b.textContent === "Try the whole task")!);
		assert.equal(started, true);
		assert.match(dialog.textContent!, /Goals changed/);
		await f.click(button("Refresh"));
		assert.equal(dialog.querySelector("a")?.getAttribute("href"), "/chat/chat_resume");
		assert.doesNotMatch(dialog.textContent!, /Goals changed/);
		dialog.close = () => { dialog.open = false; };
		await f.click(dialog.querySelector("a")!);
		assert.equal(dialog.open, false);
	} finally { await f.close(); }
});

test("desktop goal sources use the native picker and save only confirmed changes", async () => {
	const folder = { path: "/Study", directory: true };
	const file = { path: "/Paper.pdf", directory: false };
	const goal = { id: "g", task: "Assess a trial", conditions: "No hints", criteria: "Cite the design", days: 7,
		sessions: [], attempts: [], comparison: [], next: "Try the whole task unaided", sources: [file], unavailable: [file.path] };
	const saved: unknown[] = [];
	const f = await mountPluginChrome({ activate() {} }, <PerformanceGoals sidebar disabled={false} />, {
		pathname: "/chat/chat_open",
		prepareDom: ({ window }) => {
			Object.defineProperty(window, "lh", { configurable: true, value: { chooseAttachmentFolder: async () => folder.path } });
			return () => { Reflect.deleteProperty(window, "lh"); };
		},
		fetch: async (_url, init) => {
			if (!init?.body) return Response.json({ revision: "a", goals: [goal] });
			const body = JSON.parse(String(init.body));
			saved.push(body);
			return Response.json({ revision: "b", goals: [{ ...goal, sources: body.sources, unavailable: [] }], selected: goal.id });
		},
	});
	try {
		const button = (label: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === label)!;
		const dialog = document.querySelector("dialog")!;
		dialog.showModal = () => { dialog.open = true; };
		await f.click(button("Performance goals"));
		assert.equal(button("Performance goals").getAttribute("aria-haspopup"), "dialog");
		assert.ok(button("Add files") && button("Add folder"));
		await f.click(dialog.querySelector<HTMLButtonElement>("nav button[aria-pressed]")!);
		assert.match(dialog.textContent!, /Unavailable on this computer/);
		await f.click(button("Edit sources"));
		await f.click(button("Add folder"));
		await f.click(button("Cancel"));
		assert.doesNotMatch(dialog.textContent!, /\/Study/);
		assert.deepEqual(saved, []);
		await f.click(button("Edit sources"));
		await f.click(dialog.querySelector<HTMLButtonElement>('[aria-label="Remove Paper.pdf"]')!);
		await f.click(button("Add folder"));
		await f.click(button("Save defaults"));
		assert.deepEqual(saved, [{ op: "sources", sources: [folder], revision: "a", id: "g" }]);
		assert.match(dialog.textContent!, /\/Study/);
		assert.doesNotMatch(dialog.textContent!, /Paper.pdf/);
	} finally { await f.close(); }
});
