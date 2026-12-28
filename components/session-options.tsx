"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { useSessionSources } from "./lesson-sources";
import { homeButton } from "./practice-menu";
import { dateText } from "./progress/dates";
import { SessionTarget } from "./session-target";

/** Target date, folder and sources of the next session. Closed, the button
 * says what is set. The panel opens above, so the button stays in place. */
export function SessionOptions({ date, setDate, dated, sources, disabled, children }: {
	date: string; setDate: (date: string) => void;
	/** Practice has no target date. */
	dated: boolean;
	sources: ReturnType<typeof useSessionSources>; disabled?: boolean; children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const panel = useId();
	const day = new Date(date + "T12:00:00");
	const set = [dated && date && dateText(day, { day: "numeric", month: "long", ...(day.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }), ...sources.summary].filter(Boolean);
	return <>
		{open && <div id={panel} className="mb-2 rounded-2xl border bg-card px-4 pt-3 pb-1 font-ui shadow-sm [&>div]:justify-start">
			{dated && <SessionTarget value={date} change={setDate} disabled={disabled} />}
			{sources.controls}
		</div>}
		{sources.notices}
		<div className="mb-2 flex flex-wrap items-center gap-2">
			{children}
			<button type="button" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => setOpen(v => !v)} className={homeButton + " ml-auto min-w-0"}>
				<span className="truncate">{["Options", ...set].join(" · ")}</span><ChevronDown className={"size-3.5 shrink-0 transition-transform" + (open ? " rotate-180" : "")} aria-hidden />
			</button>
		</div>
	</>;
}
