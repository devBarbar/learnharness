import { KEYBOARD_ACTIONS, type KeymapOverrides } from "./keyboard.ts";
import type { UserSettings } from "./settings.ts";

export interface ReadingSettings {
	paperStyle?: "system" | "dark" | "light";
	readSize?: number;
	showConfidence?: boolean;
}

export function validReading(value: unknown): value is ReadingSettings {
	return object(value) && Object.entries(value).every(([key, item]) => {
		switch (key) {
			case "paperStyle": return item === "system" || item === "dark" || item === "light";
			case "readSize": return typeof item === "number" && item >= 0.85 && item <= 1.5;
			case "showConfidence": return typeof item === "boolean";
			default: return false;
		}
	});
}

function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validKeymap(value: unknown): value is KeymapOverrides {
	return object(value) && Object.keys(value).length <= 1000 && Object.entries(value).every(([key, binding]) =>
		(KEYBOARD_ACTIONS.some(action => !action.displayOnly && action.id === key) || /^plugin:[\w.-]+:[\w.-]+$/.test(key))
		&& typeof binding === "string" && binding.length <= 100);
}

// Apply only the edited preference to the current disk record. On first
// connection a legacy device may seed a missing value, never replace one.
export function patchPreferences(record: UserSettings, patch: unknown): UserSettings | null {
	if (!object(patch) || !Object.keys(patch).length || Object.keys(patch).some(k => !["reading", "autoRead", "keyboard", "seed"].includes(k))) return null;
	const next = { ...record };
	if (patch.seed !== undefined && patch.seed !== true) return null;
	if ("reading" in patch) {
		if (!validReading(patch.reading)) return null;
		next.reading = patch.seed ? { ...patch.reading, ...record.reading } : { ...record.reading, ...patch.reading };
	}
	if ("autoRead" in patch) {
		if (typeof patch.autoRead !== "boolean") return null;
		if (!patch.seed || record.speech?.autoRead === undefined) next.speech = { ...record.speech, autoRead: patch.autoRead };
	}
	if ("keyboard" in patch) {
		if (!validKeymap(patch.keyboard)) return null;
		if (!patch.seed || !record.keyboard) next.keyboard = patch.keyboard;
	}
	return next;
}
