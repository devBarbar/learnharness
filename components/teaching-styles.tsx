"use client";

import { useRef } from "react";
import { ArrowRight, BookOpen, Clock3, MessagesSquare, Pencil, Shuffle, Sparkles, X } from "lucide-react";
import type { TeachingMode } from "@/src/core";

export const teachingLabels = {
	usual: "Usual tutoring", compare: "Compare both", example: "Worked examples", guided: "Guided questions",
} satisfies Record<TeachingMode, string>;

const styles = [
	{
		mode: "example", icon: BookOpen,
		lead: "The tutor shows the steps.",
		quote: "“€6 ÷ 3 gives €2 per pencil. Five pencils cost 5 × €2 = €10.”",
		use: "Choose this when you’re unsure how to start. You’ll try a different problem next.",
	},
	{
		mode: "guided", icon: MessagesSquare,
		lead: "You work out the key step.",
		quote: "“If three pencils cost €6, how could you find the price of just one?”",
		use: "Choose this when you want a nudge. The tutor waits for your answer before explaining.",
	},
] as const;

const settings = [
	{ mode: "usual", icon: Sparkles, detail: "Let the tutor decide how to begin each topic. This is the default." },
	{ mode: "compare", icon: Shuffle, detail: "The tutor alternates styles across eligible topics in this session. Only this setting adds topics to your comparison." },
] as const;

function Pencils({ count, price }: { count: number; price: string }) {
	return <div className="flex items-center gap-2">
		<div className="flex -space-x-1 text-[var(--lh-ink-strong)]">
			{Array.from({ length: count }, (_, i) => <Pencil key={i} className="size-5 -rotate-45 fill-warning/35" />)}
		</div>
		<span className="text-xl font-semibold">{price}</span>
	</div>;
}

export function TeachingStyles({ mode }: { mode: TeachingMode }) {
	const dialog = useRef<HTMLDialogElement>(null);
	return <>
		<button type="button" aria-haspopup="dialog" className="mb-2 inline-flex items-center gap-2 rounded-md py-1 text-sm font-medium underline-offset-4 hover:underline focus-visible:underline"
			onClick={() => {
				const page = dialog.current;
				if (!page) return;
				page.showModal();
				page.scrollTop = 0;
			}}>
			<BookOpen aria-hidden="true" className="size-4" />Compare teaching styles
		</button>
		<dialog ref={dialog} aria-label="Compare teaching styles"
			className="lh-no-drag m-auto max-h-[90dvh] w-[42rem] max-w-[94vw] overscroll-contain rounded-2xl bg-background font-sans text-base text-foreground shadow-xl backdrop:bg-black/50">
			<header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-background px-5 py-3">
				<div>
					<h2 className="text-xl font-semibold">Compare teaching styles</h2>
					<p className="text-sm text-muted-foreground">Current setting · {teachingLabels[mode]}</p>
				</div>
				<button type="button" aria-label="Back to session progress" className="rounded-full p-2 hover:bg-accent focus-visible:bg-accent"
					onClick={() => dialog.current?.close()}><X className="size-5" /></button>
			</header>
			<div className="space-y-5 p-5 sm:p-6">
				<div className="text-center">
					<div aria-hidden="true" className="mb-2 flex flex-wrap items-center justify-center gap-3">
						<Pencils count={3} price="€6" /><ArrowRight className="size-4 text-muted-foreground" /><Pencils count={5} price="?" />
					</div>
					<p className="font-title text-xl text-balance">Three pencils cost €6. What do five cost?</p>
				</div>
				<div className="grid gap-3 sm:grid-cols-2">
					{styles.map(({ mode, icon: Icon, lead, quote, use }) => <section key={mode} className="flex flex-col rounded-xl bg-muted p-4">
						<h3 className="flex items-center gap-2 text-lg font-semibold"><Icon aria-hidden="true" className="size-5" />{teachingLabels[mode]}</h3>
						<p>{lead}</p>
						<blockquote className="my-4 grow border-l-2 border-line-strong pl-3 text-lg text-pretty">{quote}</blockquote>
						<p>{use}</p>
					</section>)}
				</div>
				<section>
					<h3 className="mb-1 text-lg font-semibold">When does the setting apply?</h3>
					<p>It affects only the first coaching step after the tutor grades your first written answer on a new topic. Skipped or assisted attempts don’t qualify.</p>
				</section>
				<div className="space-y-3 border-t pt-4">
					{settings.map(({ mode, icon: Icon, detail }) => <section key={mode} className="flex gap-3">
						<Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
						<div><h3 className="font-semibold">{teachingLabels[mode]}</h3><p>{detail}</p></div>
					</section>)}
					<section className="flex gap-3">
						<Clock3 aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
						<div><h3 className="font-semibold">Reading your results</h3>
							<p>Session progress counts the first eligible unaided check per topic after a gap of at least 24 hours. Untested topics stay out of the score. Different starting points and topic difficulty can affect the comparison.</p>
						</div>
					</section>
				</div>
			</div>
		</dialog>
	</>;
}
