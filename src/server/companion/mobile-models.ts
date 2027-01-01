import { connectionBackgroundAllowed } from "../../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import type { ChatRecord, ChatSettings } from "../../core/contracts/chat.ts";
import { DEFAULT_THINKING_ORDER } from "../../core/settings.ts";
import { resolveConversationSpec } from "../../core/settings-resolution.ts";
import { antigravityEnabled, refreshAntigravityCatalog } from "../antigravity-config.ts";
import { clampChatLevel, modelCatalog, refreshConnectionCatalog, validateChatSettings } from "../model-catalog.ts";
import { effectiveSettings } from "../stores.ts";
import { mobileError } from "./mobile-pairing.ts";

export function tutorSelection(chat?: ChatRecord) {
	const current = resolveConversationSpec(chat?.settings, effectiveSettings().models.strong);
	return { tutorModel: current, modelVersion: JSON.stringify(current) };
}

// The native picker makes one request. It cannot run the desktop's follow-up
// discovery request. Share the server's cached check, but let a slow CLI finish
// in the background so the other tutors stay usable within iOS's 30s timeout.
export async function refreshTutorCatalog(includeAntigravity: boolean) {
	const connections = refreshConnectionCatalog(undefined, { notifyCatalogReaders: false });
	if (!includeAntigravity || !antigravityEnabled()) return connections;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000); });
		await Promise.all([connections, Promise.race([refreshAntigravityCatalog(), limit])]);
	} finally {
		clearTimeout(timer);
	}
}

// Expose only conversation choices. Provider configuration, account status,
// background role pins and diagnostics stay on the host.
export function tutorCatalog(chat?: ChatRecord) {
	const selection = tutorSelection(chat);
	const models = modelCatalog().models
		.filter(m => !chat?.course || (m.provider !== ANTIGRAVITY_PROVIDER && connectionBackgroundAllowed(m.provider)))
		.map(({ provider, id, name, supportedLevels }) => {
			const level = selection.tutorModel?.thinkingLevel;
			const preferredLevel = level
				? clampChatLevel({ model: { provider, id }, thinkingLevel: level }, null).thinkingLevel
				: DEFAULT_THINKING_ORDER.find(l => supportedLevels.includes(l)) ?? supportedLevels[0] ?? "off";
			return { provider, id, name, supportedLevels, preferredLevel };
		});
	return { ...selection, models };
}

export function parseTutorChoice(value: unknown, chat?: ChatRecord): ChatSettings | Response {
	const choice = value as { provider?: unknown; id?: unknown; thinkingLevel?: unknown } | null;
	const entry = tutorCatalog(chat).models.find(m => m.provider === choice?.provider && m.id === choice?.id);
	if (!entry) return mobileError("Model unavailable. Reopen the picker to see configured models.", 409);
	const level = entry.supportedLevels.find(l => l === choice?.thinkingLevel);
	if (!level) return mobileError("Choose a supported thinking level.");
	const settings = { model: { provider: entry.provider, id: entry.id }, thinkingLevel: level };
	if (!validateChatSettings(settings).ok) return mobileError("This model is no longer available.", 409);
	return settings;
}
