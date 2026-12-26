import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { UsageDashboard } from "../components/usage-page.tsx";
import { emptyApiTotals, type UsageReport, type UsageRow } from "../src/core/api-usage.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, self: dom.window, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

function row(source: string, cost: number, day = "2026-12-26"): UsageRow {
	const totals = emptyApiTotals();
	totals.dollars.input = cost;
	totals.tokens.input = 100;
	return { ...totals, source, activity: "Chat", model: "test:model", day, priced: 1 };
}

test("usage defaults to 30 days, drills into only one folder level at a time and shows missing prices", async () => {
	const report: UsageReport = {
		today: "2026-12-26", skipped: 0, models: {},
		sources: {
			a: { title: "Nested session", session: true, folder: "child" },
			b: { title: "Loose session", session: true, folder: null },
		},
		folders: [{ id: "parent", name: "Science", parentId: null }, { id: "child", name: "Physics", parentId: "parent" }],
		rows: [row("a", 9), row("b", 1), row("b", 100, "2026-11-26")],
	};
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const total = () => host.querySelector('[data-testid="usage-total"]')?.textContent;
	const click = async (label: string) => {
		const button = [...host.querySelectorAll("button")].find(b => b.textContent === label);
		assert.ok(button, label);
		await act(async () => button.click());
	};
	try {
		await act(async () => root.render(<UsageDashboard report={report} />));
		assert.equal(total(), "$10.00");
		await click("Tokens");
		assert.equal(total(), "200");
		await click("Cost");
		await click("Folders");
		assert.match(host.textContent!, /Unfiled/);
		assert.doesNotMatch(host.textContent!, /Nested session|Physics/);
		await click("Science");
		assert.match(host.textContent!, /Physics/);
		assert.doesNotMatch(host.textContent!, /Unfiled|Nested session/);
		await click("Physics");
		assert.equal(host.querySelector('a[href="/chat/a"]')?.textContent, "Nested session");
		assert.doesNotMatch(host.textContent!, /Loose session/);
		await click("Sessions");
		assert.match(host.textContent!, /Loose session/);
		// The iOS settings WebView cannot navigate to the desktop chat.
		await act(async () => root.render(<UsageDashboard embedded report={report} />));
		assert.equal(host.querySelector('a[href^="/chat/"]'), null);
		await click("Loose session");
		assert.match(host.textContent!, /API estimate · all time\$101\.00/);
		assert.equal(total(), "$10.00");
		await click("Loose session");
		assert.doesNotMatch(host.textContent!, /API estimate · all time/);
		const missing = { ...row("b", 0), unpriced: 1, priced: 0 };
		await act(async () => root.render(<UsageDashboard report={{ ...report, rows: [missing] }} />));
		assert.equal(total(), "—");
		assert.match(host.textContent!, /Partial estimate/);
		await act(async () => root.render(<UsageDashboard report={{ ...report, rows: [] }} />));
		assert.match(host.textContent!, /No recorded usage/);
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});
