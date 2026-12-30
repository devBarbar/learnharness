"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import type { NextStep } from "@/src/core";
import { pluginViewPath } from "./plugin-manager";
import { unsentText } from "./question-drafts";
import { startNext } from "./start-next";
import { useFresh } from "./use-fresh";

export const cardsPath = pluginViewPath("flashcards", "library");

const card = "mb-2 rounded-2xl border bg-card font-ui shadow-sm";

const stepKey = (step: NextStep) => `${step.kind}:${step.id ?? ""}`;

/** What to do now, decided by the server. The first step is the obvious one. */
export function NextSteps({ disabled, onSetup, focusTopic }: { disabled?: boolean; onSetup?: () => void; focusTopic: () => void }) {
	const router = useRouter();
	const { value, failed, refresh, hold } = useFresh<{ next: NextStep[] }>("/api/study?view=next");
	const [error, setError] = useState("");
	const [starting, setStarting] = useState<string>();

	async function start(step: NextStep) {
		if (hold.current || disabled) return;
		if (step.kind === "start") return focusTopic();
		if (step.kind === "lesson") return router.push("/chat/" + step.id);
		if (step.kind === "cards") return router.push(cardsPath);
		if (onSetup) return onSetup();
		hold.current = true;
		setStarting(stepKey(step));
		setError("");
		try { router.push("/chat/" + await startNext(step, step.id && unsentText(step.id, step.question))); }
		catch (e) {
			hold.current = false;
			setStarting(undefined);
			setError((e as Error).message);
			refresh();
		}
	}

	const [first, ...others] = value?.next ?? [];
	if (!first) return failed ? <div className={card + " flex items-center justify-between gap-3 px-4 py-3 text-sm"}>
		<p role="status" className="text-muted-foreground">Couldn’t load what’s next.</p>
		<button type="button" className="rounded-md px-2 py-1 font-medium hover:bg-accent" onClick={refresh}>Retry</button>
	</div> : <div className={card} role="status" aria-label="Loading what’s next" data-testid="next-loading">
		<div className="space-y-2.5 px-4 py-4 motion-safe:animate-pulse">
			<div className="h-3 w-24 rounded bg-foreground/10" /><div className="h-6 w-56 rounded bg-foreground/10" /><div className="h-4 w-72 max-w-full rounded bg-foreground/10" /><div className="h-3.5 w-80 max-w-full rounded bg-foreground/10" />
		</div>
		{[0, 1].map(i => <div key={i} className="flex h-10 items-center border-t px-4 motion-safe:animate-pulse"><div className="h-3.5 w-64 max-w-full rounded bg-foreground/10" /></div>)}
	</div>;
	return <section aria-label="Next" className={card}>
		<div className="flex flex-wrap items-end gap-x-6 gap-y-3 px-4 py-3.5">
			<div className="min-w-0 flex-1 basis-72 break-words">
				<p className="text-xs text-muted-foreground">{first.label}</p>
				<h2 className="font-title text-xl/7 text-pretty">{first.title}</h2>
				{first.lesson && <p className="truncate font-prose" title={first.lesson}>{first.lesson}</p>}
				{first.reason && <p className="mt-1 font-prose text-[15px]/5 text-muted-foreground text-pretty">{first.reason}</p>}
				{first.note && <p className="mt-1 font-prose text-[15px]/5 text-muted-foreground text-pretty">{first.note}</p>}
			</div>
			<button type="button" disabled={disabled || !!starting} onClick={() => start(first)}
				className="shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50">
				{starting === stepKey(first) ? "Opening…" : first.action}
			</button>
		</div>
		{error && <p role="alert" className="px-4 pb-3 text-sm text-destructive">{error}</p>}
		{others.map(step => <button key={stepKey(step)} type="button" disabled={disabled || !!starting} onClick={() => start(step)} title={step.note ?? step.reason}
			className="flex w-full items-baseline gap-3 border-t px-4 py-2 text-left transition-colors last:rounded-b-2xl enabled:hover:bg-accent disabled:opacity-50">
			<span className="min-w-32 shrink-0 text-xs text-muted-foreground">{step.label}</span>
			<span className="min-w-0 flex-1 truncate font-prose">{step.title}</span>
			{starting === stepKey(step) ? <span className="text-xs text-muted-foreground">Opening…</span> : <><span className="sr-only">{step.action}</span><ChevronRight className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden /></>}
		</button>)}
	</section>;
}
