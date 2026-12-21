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
		await f.click(dialog.querySelector("section button")!);
		assert.equal(started, true);
		assert.match(dialog.textContent!, /Goals changed/);
		await f.click(button("Refresh"));
		assert.equal(dialog.querySelector("a")?.getAttribute("href"), "/chat/chat_resume");
		assert.doesNotMatch(dialog.textContent!, /Goals changed/);
	} finally { await f.close(); }
});
