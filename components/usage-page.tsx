"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRightIcon, FolderIcon, RefreshCwIcon } from "lucide-react";
import {
	addApiTotals, emptyApiTotals, groupUsage, usageAmount, usageBuckets, usageDays, usageFolderPaths,
	type ApiTotals, type UsageReport, type UsageRow,
} from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { formatTokens, formatUsd } from "@/components/usage-format";

const tabs = ["Models", "Activity", "Folders", "Sessions"] as const;
type Tab = typeof tabs[number];
type Metric = "dollars" | "tokens";
const buckets = { input: "Input", output: "Output", cacheRead: "Cache read", cacheWrite: "Cache write" };
const colors = ["#6489ee", "#20baa5", "#e7a54b", "#bb89e5", "#df7486", "#8994a4"];
const control = "rounded-md px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground";
const dateLabel = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const amount = (t: ApiTotals, metric: Metric) => usageAmount(t[metric]);
const format = (n: number, metric: Metric) => metric === "tokens" ? formatTokens(n) : formatUsd(n);
function display(t: ApiTotals, metric: Metric) {
	if (metric === "dollars" && !t.priced && t.unpriced) return "—";
	return format(amount(t, metric), metric);
}

export function UsagePage({ embedded = false, sidebar }: { embedded?: boolean; sidebar?: ReactNode }) {
	const [report, setReport] = useState<UsageReport>();
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(true);
	const pending = useRef<AbortController | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const refresh = useCallback(async () => {
		pending.current?.abort();
		const request = new AbortController();
		pending.current = request;
		setLoading(true);
		try {
			const res = await fetch("/api/usage", { cache: "no-store", signal: request.signal });
			if (res.status === 403 && embedded) {
				if (!request.signal.aborted) {
					setReport(undefined);
					setError("Reopen All settings to reconnect.");
				}
				return;
			}
			if (!res.ok) throw new Error();
			const next = await res.json();
			if (!request.signal.aborted) { setReport(next); setError(""); }
		} catch {
			if (!request.signal.aborted) setError("Couldn’t refresh usage.");
		} finally {
			if (!request.signal.aborted) setLoading(false);
		}
	}, [embedded]);
	function schedule() {
		clearTimeout(timer.current);
		timer.current = setTimeout(refresh, 800);
	}
	useServerEvent("turn-settled", schedule);
	useServerEvent("jobs-changed", schedule);
	useServerEvent("side-chats-changed", schedule);
	useServerEvent("compaction-changed", schedule);
	useServerEvent("activity-changed", schedule);
	useServerEvent("sources-changed", schedule);
	useServerEvent("chats-changed", schedule);
	useServerResync(schedule);
	useEffect(() => {
		void refresh();
		window.addEventListener("focus", schedule);
		return () => {
			window.removeEventListener("focus", schedule);
			pending.current?.abort();
			clearTimeout(timer.current);
		};
	}, [refresh]);

	const Container = embedded ? "section" : "main";
	return (
		<Container className={embedded ? "px-5 py-4" : "h-dvh overflow-y-auto"}>
			<header className={embedded ? "mb-4 flex items-center gap-3" : "lh-drag sticky top-0 z-10 flex items-center gap-3 border-b bg-background px-4 py-2"}>
				{sidebar}
				<h1 className="flex-1 text-sm font-medium">Usage</h1>
				<button type="button" className={control + " lh-no-drag"} aria-label="Refresh usage" onClick={refresh} disabled={loading}>
					<RefreshCwIcon className={loading ? "size-4 animate-spin" : "size-4"} />
				</button>
			</header>
			<div className={embedded ? "text-xs tabular-nums" : "mx-auto max-w-5xl px-4 py-7 text-xs tabular-nums sm:px-8"}>
				{error && <p role="alert" className="mb-4 text-error">{error} <button className="underline" onClick={refresh}>Retry</button></p>}
				{!report && loading && <p role="status">Reading saved usage…</p>}
				{report && <UsageDashboard report={report} embedded={embedded} />}
			</div>
		</Container>
	);
}

export function UsageDashboard({ report, embedded = false }: { report: UsageReport; embedded?: boolean }) {
	const [expanded, setExpanded] = useState<string>();
	const [period, setPeriod] = useState(30);
	const [metric, setMetric] = useState<Metric>("dollars");
	const [tab, setTab] = useState<Tab>("Models");
	const [path, setPath] = useState<string[]>([]);
	const days = usageDays(report.today, period);
	const lifetime = useMemo(() => embedded ? groupUsage(report.rows, row => row.source) : null, [embedded, report]);
	const paths = useMemo(() => usageFolderPaths(report), [report]);
	const folders = new Map(report.folders.map(f => [f.id, f.name]));
	const rows = report.rows.filter(row => row.day >= days[0]! && row.day <= report.today);
	const total = rows.reduce(addApiTotals, emptyApiTotals());
	const modelId = (row: UsageRow) => report.models[row.model]?.id ?? row.model;
	const models = [...groupUsage(rows, modelId)].sort((a, b) => amount(b[1], metric) - amount(a[1], metric));
	const name = (id: string) => id.split(":").slice(1).join(":") || id;
	const selected = tab === "Folders" ? rows.filter(row => path.every((id, i) => (paths.get(row.source)?.[i] ?? "") === id)) : rows;
	const groups = groupUsage(selected, row => {
		if (tab === "Models") return modelId(row);
		if (tab === "Activity") return row.activity;
		if (tab === "Folders") {
			const child = paths.get(row.source)?.[path.length];
			if (child || !path.length) return "folder:" + (child ?? "");
		}
		return row.source;
	});
	const sorted = [...groups].sort((a, b) => amount(b[1], metric) - amount(a[1], metric));
	const selectedTotals = selected.reduce(addApiTotals, emptyApiTotals());
	const denominator = amount(selectedTotals, metric);
	const folderName = (id: string) => id ? folders.get(id) ?? "Removed folder" : "Unfiled";
	const tokenTotal = amount(total, "tokens");

	return (
		<>
			<div className="flex flex-wrap items-start justify-between gap-4">
				<div>
					<div className="text-muted-foreground">{metric === "dollars" ? "API estimate · USD" : "Processed tokens"}</div>
					<div className="my-1 text-3xl font-semibold tracking-tight" data-testid="usage-total">
						{!rows.length ? "—" : metric === "dollars" ? display(total, metric) : tokenTotal.toLocaleString("en-US")}
					</div>
					<div className="text-muted-foreground">{dateLabel(days[0]!)} – {dateLabel(report.today)} · {metric === "dollars" ? formatTokens(tokenTotal) + " tokens" : display(total, "dollars") + " API estimate"}</div>
				</div>
				<div className="flex flex-wrap items-center gap-3">
					<div className="flex rounded-lg border p-0.5">
						<button className={control} aria-pressed={metric === "dollars"} onClick={() => setMetric("dollars")}>Cost</button>
						<button className={control} aria-pressed={metric === "tokens"} onClick={() => setMetric("tokens")}>Tokens</button>
					</div>
					<select className="rounded-lg border bg-background px-2 py-2" aria-label="Usage period" value={period} onChange={e => setPeriod(Number(e.target.value))}>
						{[7, 30, 90].map(n => <option key={n} value={n}>Last {n} days</option>)}
					</select>
				</div>
			</div>
			<p className="mt-4 leading-relaxed text-muted-foreground">Estimated at current catalog rates, including subscriptions and CLI usage. Excludes subscription fees and hosting.</p>
			{(total.unpriced > 0 || report.skipped > 0) && <p className="mt-2 text-warning" role="status">
				Partial estimate. {total.unpriced} entries with missing rates or usage in this period. {report.skipped} unreadable or undated records across the library.
			</p>}
			{!rows.length ? <p className="my-12 text-center text-muted-foreground">No recorded usage in this period.</p> : <>
				<UsageChart days={days} rows={rows} metric={metric} models={models.map(([id]) => id)} modelId={modelId} />
				<div className="mb-7 grid grid-cols-2 gap-3 rounded-xl border bg-card p-4 sm:grid-cols-4">
					{usageBuckets.map(key => <div key={key} title={total.tokens[key].toLocaleString("en-US") + " tokens"}>
						<div className="text-muted-foreground">{buckets[key]}</div>
						<div className="mt-1 text-base font-medium">{metric === "dollars" && !total.priced ? "—" : format(total[metric][key], metric)}</div>
					</div>)}
				</div>
				<nav aria-label="Usage breakdown" className="mb-3 flex flex-wrap gap-1">
					{tabs.map(t => <button key={t} className={control} aria-pressed={t === tab} onClick={() => { setTab(t); setPath([]); setExpanded(undefined); }}>{t}</button>)}
				</nav>
				{tab === "Folders" && path.length > 0 && <div className="mb-3 flex flex-wrap items-center gap-2">
					<button className="text-muted-foreground hover:underline" onClick={() => setPath([])}>All folders</button>
					{path.map((id, i) => <button key={id} className="flex items-center gap-1 hover:underline" onClick={() => setPath(path.slice(0, i + 1))}><ChevronRightIcon className="size-3" />{folderName(id)}</button>)}
					<span className="ml-auto">{display(selectedTotals, metric)}</span>
				</div>}
				{(tab === "Sessions" || tab === "Folders") && <p className="mb-3 text-muted-foreground">Totals cover the selected period. Open a session for its lifetime estimate.</p>}
				{!sorted.length && <p>No usage in this folder for the selected period.</p>}
				{sorted.map(([id, t]) => {
					const share = denominator ? amount(t, metric) / denominator : 0;
					const source = report.sources[id];
					const folder = tab === "Folders" && id.startsWith("folder:");
					const session = (tab === "Sessions" || tab === "Folders") && !folder && source?.session;
					const allTime = session && lifetime?.get(id);
					const open = expanded === id;
					const index = models.findIndex(([model]) => model === id);
					const color = colors[tab === "Models" ? Math.min(index, colors.length - 1) : 0];
					return <div key={id} className="grid grid-cols-[minmax(0,1fr)_6rem_3.5rem] items-center gap-2 border-t py-3 sm:grid-cols-[minmax(0,1.4fr)_1fr_6rem_4rem]">
						<div className="min-w-0 break-words">
							{folder ? <button className="flex w-full items-center gap-2 text-left hover:underline" onClick={() => setPath([...path, id.slice(7)])}>
								<FolderIcon className="size-4 shrink-0 text-muted-foreground" />{folderName(id.slice(7))}<ChevronRightIcon className="size-3 shrink-0" />
							</button> : tab === "Models" ? <span title={id}>{name(id)}</span> : tab === "Activity" ? id :
								allTime ? <button className="flex w-full items-center gap-1 text-left" aria-expanded={open}
									onClick={() => setExpanded(open ? undefined : id)}>
									{source.title}<ChevronRightIcon className={open ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"} />
								</button> : source?.session && !embedded ? <Link className="hover:underline" href={"/chat/" + encodeURIComponent(id)}>{source.title}</Link> : source?.title}
							{t.unpriced > 0 && <div className="mt-1 text-warning">{t.unpriced} unpriced</div>}
						</div>
						<div className="hidden h-1.5 rounded-full bg-accent sm:block"><div className="h-full rounded-full" style={{ backgroundColor: color, width: (100 * share) + "%" }} /></div>
						<span className="text-right">{display(t, metric)}</span>
						<span className="text-right text-muted-foreground">{denominator && (metric === "tokens" || t.priced) ? (100 * share).toFixed(1) + "%" : "—"}</span>
						{allTime && open && <div className="col-span-full rounded-lg bg-card p-3">
							<div className="flex flex-wrap justify-between gap-2">
								<span>API estimate · all time</span><strong>{display(allTime, "dollars")}</strong>
							</div>
							<div className="mt-1 text-muted-foreground">{amount(allTime, "tokens").toLocaleString("en-US")} tokens</div>
							{allTime.unpriced > 0 && <div className="mt-1 text-warning">{allTime.unpriced} unpriced</div>}
						</div>}
					</div>;
				})}
				<RateDetails rows={rows} report={report} />
			</>}
		</>
	);
}

function UsageChart({ days, rows, models, metric, modelId }: {
	days: string[]; rows: UsageRow[]; models: string[]; metric: Metric; modelId: (row: UsageRow) => string;
}) {
	const [active, setActive] = useState("");
	const [focused, setFocused] = useState("");
	const tabStop = days.includes(focused) ? focused : days.at(-1);
	const daily = groupUsage(rows, r => r.day);
	const peak = Math.max(...[...daily.values()].map(t => amount(t, metric)));
	const series = models.length > colors.length ? [...models.slice(0, colors.length - 1), "Other"] : models;
	const segments = groupUsage(rows, r => r.day + "/" + (series.includes(modelId(r)) ? modelId(r) : "Other"));
	const label = (day: string) => dateLabel(day) + " · " + (daily.has(day) ? display(daily.get(day)!, metric) : "No usage");
	return (
		<figure className="my-6">
			<figcaption className="flex flex-wrap justify-between gap-2 text-muted-foreground">
				<span>Daily {metric === "dollars" ? "cost" : "tokens"}</span>
				<span>{days.includes(active) ? label(active) : peak ? "Peak " + format(peak, metric) : "—"}</span>
			</figcaption>
			<div className="relative my-2 flex h-40 items-stretch justify-between gap-px border-b sm:gap-0.5" onMouseLeave={() => setActive("")}>
				{[0, 25, 50, 75].map(top => <div key={top} className="pointer-events-none absolute inset-x-0 border-t border-dashed opacity-50" style={{ top: top + "%" }} />)}
				{days.map(day => <button key={day} type="button" className="relative flex min-w-0 flex-1 flex-col-reverse items-center rounded-sm hover:bg-accent focus-visible:bg-accent"
					aria-label={label(day)} title={label(day)} tabIndex={day === tabStop ? 0 : -1}
					onKeyDown={event => {
						const button = event.currentTarget;
						if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
							event.preventDefault();
							const next = event.key === "ArrowLeft" ? button.previousElementSibling : button.nextElementSibling;
							if (next instanceof HTMLButtonElement) next.focus();
						}
					}}
					onMouseEnter={() => setActive(day)} onFocus={() => { setActive(day); setFocused(day); }}
					onBlur={() => setActive("")} onClick={() => setActive(day)}>
					{series.map((model, i) => {
						const part = segments.get(day + "/" + model);
						if (!peak || !part || !amount(part, metric)) return null;
						return <span key={model} className="w-full max-w-12 rounded-t-[2px]" style={{ height: 100 * amount(part, metric) / peak + "%", backgroundColor: colors[i] }} />;
					})}
				</button>)}
			</div>
			<div className="flex justify-between text-[11px] text-muted-foreground">
				{[days[0]!, days[Math.floor(days.length / 2)]!, days.at(-1)!].map(day => <span key={day}>{dateLabel(day)}</span>)}
			</div>
			<div className="mt-4 flex flex-wrap gap-x-4 gap-y-1">
				{series.map((id, i) => <span key={id} className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ backgroundColor: colors[i] }} />{id.split(":").at(-1)}</span>)}
			</div>
		</figure>
	);
}

function RateDetails({ rows, report }: { rows: UsageRow[]; report: UsageReport }) {
	const byRoute = groupUsage(rows, r => r.model);
	return (
		<details className="mt-5 border-t py-4">
			<summary className="cursor-pointer font-medium">Model prices and assumptions</summary>
			<p className="my-3 leading-relaxed text-muted-foreground">
				USD per million tokens. Each call uses its own prompt size and recorded cache usage.
				CLI aliases use the API model shown below. Catalog updates can change past estimates.
				Jobs count on their start date. Folder totals use current locations and include subfolders.
			</p>
			<div className="overflow-x-auto">
				<table className="w-full whitespace-nowrap text-right text-xs">
					<thead className="text-muted-foreground"><tr>
						<th className="py-2 text-left font-normal">Recorded → API model</th>
						{Object.values(buckets).map(label => <th className="pl-4 font-normal" key={label}>{label}</th>)}
					</tr></thead>
					<tbody>{[...byRoute].flatMap(([model, total]) => {
						const mapped = report.models[model];
						return (mapped?.rates ?? [null]).map((rate, index) => (
							<tr key={model + "/" + index} className={index === 0 ? "border-t align-top" : "align-top"}>
								<td className="py-2 text-left">
									{index === 0 ? <>
										{model}
										<div className="text-muted-foreground">{mapped ? "→ " + mapped.id : "No matching price"}</div>
										{total.unpriced > 0 && <div className="text-warning">{total.unpriced} unpriced</div>}
									</> : <>Above {rate?.inputTokensAbove?.toLocaleString("en-US")} prompt tokens</>}
								</td>
								{usageBuckets.map(key => <td key={key} className="py-2 pl-4">{rate ? "$" + rate[key] : "—"}</td>)}
							</tr>
						));
					})}</tbody>
				</table>
			</div>
			<p className="mt-2 leading-relaxed text-muted-foreground">Cache write rates show short retention. The catalog calculator charges twice the input rate for one-hour writes. Reasoning tokens are already included in output. Only saved usage is counted.</p>
		</details>
	);
}
