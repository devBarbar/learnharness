import React, { act } from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { SpacedReasoning } from "../components/spaced-reasoning.tsx";

test("desktop queue refreshes a stale reservation and opens a resumed review once on double click", async t => {
	const { window, document } = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, { window, document, React, IS_REACT_ACT_ENVIRONMENT: true });
	Object.defineProperty(window, "location", { value: { pathname: "/" }, configurable: true });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.body as unknown as HTMLElement);
	t.after(() => act(() => root.unmount()));
	const paths: string[] = [];
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {},
		push(path: string) { paths.push(path); }, replace() {}, async prefetch() {} };
	const sent: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
		assert.equal(url, "/api/spaced-reasoning");
		if (!init?.body) return Response.json(sent.length
			? { due: 1, fresh: 1, resume: true, token: "current" }
			: { due: 0, fresh: 2, resume: false, token: "stale" });
		const { token } = JSON.parse(String(init.body));
		sent.push(token);
		return token === "current" ? Response.json({ id: "chat_review" })
			: Response.json({ error: "Queue changed." }, { status: 409 });
	});
	await act(async () => root.render(<AppRouterContext.Provider value={router}><SpacedReasoning /></AppRouterContext.Provider>));
	assert.match(document.body.textContent!, /0 due · 2 new/);
	await act(async () => document.querySelector("button")!.click());
	assert.match(document.body.textContent!, /1 due · 1 new.*Resume/);
	await act(async () => {
		document.querySelector("button")!.click();
		document.querySelector("button")!.click();
	});
	assert.deepEqual(sent, ["stale", "current"]);
	assert.deepEqual(paths, ["/chat/chat_review"]);
});
