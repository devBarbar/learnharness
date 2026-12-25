import { useState, type ReactNode } from "react";
import { Check, Plus } from "lucide-react";
import type { Chapter, NotebookPage } from "@/src/core";
import styles from "./book.module.css";
import { NAME_FONT, NAME_LABEL, NAME_LINE, nameInk, nameSize, splitName } from "./chapter-name.ts";
import type { Stroke } from "./ink.ts";

export const CHAPTER_COLORS: Record<Chapter["color"], string> = {
	Blue: "#315e99", Green: "#387361", Amber: "#a45620",
	Rose: "#a1445a", Violet: "#705496", Teal: "#166b7a",
};

type Leaf = Pick<NotebookPage, "id" | "chapter" | "kind">;
const colors = Object.keys(CHAPTER_COLORS) as Chapter["color"][];

/** The chapters in the order of Contents ("": earlier notes), each with its pages. */
export function chaptersOf<T extends Leaf>(pages: readonly T[]): Map<string, T[]> {
	const chapters = new Map<string, T[]>();
	for (const p of pages) {
		const id = p.chapter?.id ?? "";
		if (!chapters.has(id)) chapters.set(id, []);
		chapters.get(id)!.push(p);
	}
	return chapters;
}

/** The color of the next new chapter. */
export function nextColor(pages: readonly Leaf[]): Chapter["color"] {
	const chapters = chaptersOf(pages);
	return colors[(chapters.size - Number(chapters.has(""))) % colors.length]!;
}

export function Contents<T extends Leaf>({ pages, title, busy, onCreate, onOpen, changed }: {
	pages: T[];
	title: string;
	busy: boolean;
	onCreate: (chapter: Omit<Chapter, "id">) => void;
	onOpen: (page: T) => void;
	changed: (page: T) => boolean;
}) {
	const [editing, setEditing] = useState(!pages.length);
	const [name, setName] = useState("");
	const [color, setColor] = useState(nextColor(pages));
	return (
		<div className={styles.desk}>
			<section className={styles.contents} aria-label="Table of contents">
				<p className="truncate text-sm text-stone-600">{title}</p>
				<h1 className="mt-1 mb-6 font-serif text-4xl tracking-tight sm:text-5xl">Contents</h1>
				{[...chaptersOf(pages)].map(([id, group]) => {
					const first = group[0]!;
					const chapter = first.chapter;
					const title = chapter ? chapter.title || "Untitled" : "Earlier notes";
					const accent = chapter ? CHAPTER_COLORS[chapter.color] : "#68645f";
					return (
						<div key={id} className="relative border-t border-stone-300 py-3">
							<button type="button" className="flex min-h-11 w-full items-center gap-3 text-left" onClick={() => onOpen(first)}>
								<span className="h-7 w-2.5 shrink-0 rounded-r-sm" style={{ background: accent }} />
								<span className="flex-1 font-serif text-xl [overflow-wrap:anywhere] sm:text-2xl">{title}</span>
								<span className="text-sm text-stone-600">{group.length} {group.length === 1 ? "page" : "pages"}</span>
							</button>
							<div className="ml-4 flex flex-wrap">
								{group.map((p, i) => {
									const number = p.chapter?.number ?? i + 1;
									return (
										<button key={p.id} type="button" onClick={() => onOpen(p)} className="relative flex h-11 min-w-11 items-center justify-center rounded text-sm tabular-nums hover:bg-black/5"
											aria-label={`${title}, ${p.kind === "photo" ? "photo" : "page"} ${number}`}>
											<span className="border-b-2 px-2" style={{ borderColor: accent }}>{number}</span>
											{changed(p) && <span aria-label="Changed since your last answer" className="absolute top-1 right-1 size-2 rounded-full bg-blue-500" />}
										</button>
									);
								})}
							</div>
						</div>
					);
				})}
				{pages.some(changed) && <p className="my-3 flex items-center gap-2 text-sm text-stone-600"><span className="size-2 rounded-full bg-blue-500" />Sent with your next answer</p>}
				{editing || !pages.length ? (
					<form className="border-t border-stone-300 pt-5" onSubmit={e => {
						e.preventDefault();
						if (name.trim() && !busy) onCreate({ title: name.trim(), color });
					}}>
						<label className="block font-serif text-xl">New chapter
							<input className="mt-3 block h-12 w-full rounded-md border border-stone-300 bg-white px-3 font-prose text-lg select-text" placeholder="Chapter name" value={name} onChange={e => setName(e.target.value)} maxLength={80} required />
						</label>
						<div role="group" aria-label="Chapter color" className="my-3 flex flex-wrap">
							{colors.map(c => <button key={c} type="button" aria-label={c} aria-pressed={c === color} className="grid size-11 place-items-center" onClick={() => setColor(c)}>
								<span className="grid size-8 place-items-center rounded-full text-white" style={{ background: CHAPTER_COLORS[c] }}>{c === color && <Check size={18} />}</span>
							</button>)}
						</div>
						<button className="h-11 rounded-md px-5 font-medium text-white disabled:opacity-50" style={{ background: CHAPTER_COLORS[color] }} disabled={busy || !name.trim()}>Create chapter</button>
						{pages.length > 0 && <button className="ml-3 h-11 px-2" disabled={busy} type="button" onClick={() => setEditing(false)}>Cancel</button>}
					</form>
				) : (
					<button className="mt-3 flex min-h-11 w-full items-center gap-2 border-t border-stone-300 pt-3 font-medium" onClick={() => setEditing(true)}><Plus size={18} />New chapter</button>
				)}
			</section>
		</div>
	);
}

/** One page, or two facing pages. A missing one is a gap (a deleted page) or the place for the next page. */
export function Book<T extends Leaf>({ leaves, active, last, choose, render, add, changed }: {
	leaves: Array<T | undefined>;
	active: T;
	/** The last page of the active chapter. */
	last: T;
	choose: (page: T) => void;
	render: (page: T) => ReactNode;
	add: () => void;
	changed: (page: T) => boolean;
}) {
	return (
		<div className={styles.book}>
			{leaves.map((p, i) => {
				if (!p) return (
					<div key={i} className={styles.leaf}>
						{i > 0 && leaves[i - 1] === last && <button type="button" className="m-auto flex min-h-12 items-center gap-2 rounded-lg px-4 text-stone-600 hover:bg-black/5" onClick={add}><Plus size={18} />New page</button>}
					</div>
				);
				const { title, color, number } = p.chapter!;
				const accent = CHAPTER_COLORS[color];
				return (
					<section key={p.id} className={styles.leaf} aria-label={`${title || "Untitled"}, page ${number}`}
						onPointerDownCapture={e => { if (e.pointerType !== "touch" && p !== active) choose(p); }}>
						<button type="button" className={`${styles.heading} flex h-10 shrink-0 items-center gap-2 px-3 text-sm`} style={{ color: accent }}
							aria-current={p === active ? "page" : undefined} onClick={() => choose(p)}>
							<span className="h-6 w-3 shrink-0 self-start rounded-b-sm" style={{ background: accent }} />
							<span className="truncate font-serif text-base">{title || "Untitled"}</span>
							{changed(p) && <span className="size-2 shrink-0 rounded-full bg-blue-500" aria-label="Changed since your last answer" />}
							<span className="ml-auto tabular-nums">{number}</span>
						</button>
						<div className="relative min-h-0 flex-1 overflow-hidden">{render(p)}</div>
						<span className={`${styles.mark} h-1 shrink-0`} style={{ background: p === active ? accent : "transparent" }} />
					</section>
				);
			})}
		</div>
	);
}

/** The strip at the top of a page that takes the chapter's name.
 *  Words under fresh writing disappear, because the writing is about to replace them. */
export function NameLine({ name, color, written }: { name: string; color: string; written: readonly Stroke[] }) {
	const ink = nameInk(written);
	const size = name ? nameSize(name) : 44;
	const { before, under, after } = splitName(name, ink);
	return (
		<div className={styles.nameLine} style={{ height: NAME_LINE, fontFamily: NAME_FONT }}>
			{(name || ink.length === 0) && (
				<p style={{ top: 84 - size / 2, fontSize: size, ...(name && { color }) }}>
					{name ? <>{before} <span className={under ? "invisible" : ""}>{under}</span> {after}</> : NAME_LABEL}
				</p>
			)}
		</div>
	);
}
