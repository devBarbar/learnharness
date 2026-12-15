"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RouteIcon } from "lucide-react";
import type { ReasoningStatus } from "@/src/core";
import { useNotifyHub } from "./server-events";

export function SpacedReasoning({ disabled, onSetup }: { disabled?: boolean; onSetup?: () => void }) {
	const router = useRouter();
	const hub = useNotifyHub();
	const [queue, setQueue] = useState<ReasoningStatus>();
	const [error, setError] = useState("");
	const [loadFailed, setLoadFailed] = useState(false);
	const [starting, setStarting] = useState(false);
	const [refresh, setRefresh] = useState(0);
	const lock = useRef(false);
	useEffect(() => {
		let cancelled = false;
		let sequence = 0;
		async function load() {
			if (document.hidden || lock.current) return;
			const request = ++sequence;
			try {
				const response = await fetch("/api/spaced-reasoning", { cache: "no-store" });
				if (!response.ok) throw new Error();
				const result = await response.json();
				if (!cancelled && request === sequence) {
					setQueue(result);
					setLoadFailed(false);
				}
			} catch {
				if (!cancelled && request === sequence) setLoadFailed(true);
			}
		}
		void load();
		let debounce: ReturnType<typeof setTimeout>;
		function changed() {
			sequence++;
			clearTimeout(debounce);
			debounce = setTimeout(load, 120);
		}
		const unsubscribe = hub ? [
			hub.subscribe("record-changed", changed), hub.subscribe("turn-settled", changed),
			hub.subscribe("chats-changed", changed), hub.subscribe("sources-changed", changed),
			hub.onResync(changed),
		] : [];
		const timer = setInterval(load, 60_000);
		window.addEventListener("focus", load);
		return () => {
			cancelled = true;
			clearInterval(timer);
			clearTimeout(debounce);
			for (const off of unsubscribe) off();
			window.removeEventListener("focus", load);
		};
	}, [refresh, hub]);

	async function start(defer = false) {
		if (!queue?.token || lock.current || disabled) return;
		if (!defer && onSetup) return onSetup();
		lock.current = true;
		setStarting(true);
		setError("");
		try {
			const response = await fetch("/api/spaced-reasoning", {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: queue.token, defer }),
			});
			const result = await response.json().catch(() => null);
			if (!response.ok || !/^chat_[\w-]+$/.test(result?.id)) throw new Error(result?.error || "Couldn’t open the review.");
			const path = "/chat/" + result.id;
			if (defer || window.location.pathname === path) {
				lock.current = false;
				setStarting(false);
				setRefresh(v => v + 1);
				router.refresh();
			} else router.push(path);
		} catch (e) {
			lock.current = false;
			setStarting(false);
			setError(e instanceof Error ? e.message : "Couldn’t open the review.");
			setRefresh(v => v + 1);
		}
	}

	const label = starting ? "Opening…" : queue?.resume ? "Resume" : queue?.token ? "Start" : "";
	return (
		<div className="pointer-events-auto mb-2 flex flex-col items-center gap-1 font-ui text-xs">
			{queue && (
				<button type="button" onClick={() => start()} disabled={!queue.token || disabled || starting}
					title="Apply reasoning from earlier lessons in new situations. Up to five new chains per day."
					className="flex flex-wrap items-center justify-center gap-2 rounded-full border bg-card px-3 py-2 shadow-sm enabled:cursor-pointer enabled:hover:bg-accent">
					<RouteIcon className="size-4" />
					<span className="font-medium">Spaced reasoning</span>
					<span className="text-muted-foreground">{queue.token ? `${queue.due} due · ${queue.fresh} new`
						: queue.nextDate ? "Next " + queue.nextDate : "Available after lessons with reasoning chains"}</span>
					{label && <span className="font-medium">{label} →</span>}
				</button>
			)}
			{queue?.canDefer && <button type="button" className="rounded bg-card px-2 py-1 underline"
				disabled={disabled || starting} onClick={() => start(true)}>Skip until tomorrow</button>}
			{(error || loadFailed) && <button type="button" className="rounded bg-card px-2 py-1 text-destructive"
				onClick={() => { setError(""); setRefresh(v => v + 1); }}>{error || "Couldn’t load spaced reasoning."} Refresh</button>}
		</div>
	);
}
