"use client";
import { useEffect, useState } from "react";
import { loadOverrides, saveOverrides, validKeymap, type ReadingSettings, type UserSettings } from "@/src/core";
import { useNotifyHub } from "../server-events";
import { notifySettingsSaved } from "../settings-signal";
import { useAppearance } from "./appearance";
import { SettingsGroup, SettingsRow, Toggle } from "./controls";

export async function savePreference(patch: object) {
	const res = await fetch("/api/settings/preferences", {
		method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
	});
	if (!res.ok) throw new Error("Could not save settings. Try again.");
	return await res.json() as Pick<UserSettings, "keyboard" | "reading">;
}

const sections = ["models", "agent", "general", "speech", "graph", "appearance", "dictation", "compaction", "claudeCode", "antigravity"] as const;
type Authority = {
	issued: number;
	pendingWrites: number;
	record?: UserSettings;
	fileAccessError?: string | null;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, error: string | null) => void>;
};

// The normal dialog GET still confirms state on every open. This subscription
// also runs with the dialog closed, so readers and keyboard dispatch stay live.
export function useSharedSettings(authority: React.RefObject<Authority>) {
	const hub = useNotifyHub();
	const { onAppearanceChange, refreshThemes } = useAppearance();
	useEffect(() => {
		if (!hub) return;
		let generation = 0;
		let previous: UserSettings | undefined;
		let retry: ReturnType<typeof setTimeout>;
		const refresh = async () => {
			const order = authority.current;
			const ticket = ++generation;
			const issued = order.issued;
			clearTimeout(retry);
			try {
				const response = await fetch("/api/settings", { cache: "no-store" });
				if (!response.ok) return;
				const data = await response.json() as { settings: UserSettings | null; fileAccessError?: string };
				if (ticket !== generation) return;
				if (order.pendingWrites || order.promptDeletion || issued !== order.issued) {
					retry = setTimeout(refresh, 200);
					return;
				}
				const record = data.settings ?? { version: 1 };
				const before = previous;
				previous = record;
				if (JSON.stringify(order.record) !== JSON.stringify(record) || order.fileAccessError !== (data.fileAccessError ?? null)) {
					order.fileAccessError = data.fileAccessError ?? null;
					order.record = record;
					for (const apply of order.listeners) apply(record, data.fileAccessError ?? null);
					onAppearanceChange(record.appearance);
				}
				for (const key of sections) {
					if (JSON.stringify(before?.[key]) !== JSON.stringify(record[key])) notifySettingsSaved(key);
				}
				if (JSON.stringify(before?.customProvider) !== JSON.stringify(record.customProvider)) notifySettingsSaved("keys");
				const local = loadOverrides();
				if (record.keyboard && JSON.stringify(record.keyboard) !== JSON.stringify(local)) saveOverrides(record.keyboard);
				else if (!record.keyboard && validKeymap(local) && Object.keys(local).length) {
					const saved = await savePreference({ keyboard: local, seed: true });
					if (ticket === generation && saved.keyboard) saveOverrides(saved.keyboard);
				}
			} catch { /* Reconnect and foreground both retry from disk. */ }
		};
		const off = hub.subscribe("settings-changed", ({ resource }) => {
			if (resource === "themes") void refreshThemes();
			else if (resource === "keys") notifySettingsSaved("keys");
			else if (resource === "prompts") notifySettingsSaved("agent");
			else if (resource === "record") void refresh();
		});
		const resume = () => {
			if (document.hidden) return;
			void refresh();
			void refreshThemes();
			notifySettingsSaved("keys");
			notifySettingsSaved("agent");
		};
		const reconnect = hub.onResync(resume);
		document.addEventListener("visibilitychange", resume);
		void refresh();
		return () => {
			generation++;
			clearTimeout(retry);
			off(); reconnect();
			document.removeEventListener("visibilitychange", resume);
		};
	}, [hub, authority, onAppearanceChange, refreshThemes]);
}

export function ReadingPreferences({ reading }: { reading?: ReadingSettings }) {
	const [error, setError] = useState(false);
	const [busy, setBusy] = useState(false);
	const save = async (patch: ReadingSettings) => {
		setBusy(true);
		setError(false);
		try { await savePreference({ reading: patch }); }
		catch { setError(true); }
		finally { setBusy(false); }
	};
	return <SettingsGroup label="iPhone and iPad">
		<SettingsRow label="Appearance">
			<select className="rounded border bg-background p-2" disabled={busy} aria-label="iPhone and iPad appearance"
				value={reading?.paperStyle ?? "system"} onChange={e => void save({ paperStyle: e.target.value as ReadingSettings["paperStyle"] })}>
				<option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
			</select>
		</SettingsRow>
		<SettingsRow label="Lesson text">
			<select className="rounded border bg-background p-2" disabled={busy} aria-label="Lesson text"
				value={Math.round((reading?.readSize ?? 1) * 100)} onChange={e => void save({ readSize: Number(e.target.value) / 100 })}>
				{Array.from({ length: 14 }, (_, i) => 85 + i * 5).map(n => <option key={n} value={n}>{n}%</option>)}
			</select>
		</SettingsRow>
		<SettingsRow label="Confidence summary on Today">
			<Toggle label="Confidence summary on Today" checked={reading?.showConfidence ?? true} disabled={busy} onChange={showConfidence => void save({ showConfidence })} />
		</SettingsRow>
		{error && <p role="alert">Could not save settings. Try again.</p>}
	</SettingsGroup>;
}
