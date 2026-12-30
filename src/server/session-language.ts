/**
 * The language dictated in one session (owner, 2026-12-30): a session is
 * usually spoken in German or in English, not both. The switch beside the
 * microphone picks it. A session without its own starts with the last pick in
 * any session, and before the first pick with the language in Settings.
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import { isCourseHistory } from "../core/contracts/research-course.ts";
import { isSpokenLanguage, type DictationLanguage, type SpokenLanguage } from "../core/dictation.ts";
import { resolveSettings } from "../core/settings-resolution.ts";
import { stores } from "./stores.ts";

export function sessionLanguage(chat: Pick<ChatRecord, "spokenLanguage">): DictationLanguage {
	if (chat.spokenLanguage) return chat.spokenLanguage;
	const settings = stores.settingsStore.readSettings();
	return settings?.spokenLanguage ?? resolveSettings(settings).dictation.language;
}

/** A tap on the switch. The next new session starts with it too. */
export function chooseSessionLanguage(id: string, language: SpokenLanguage): void {
	stores.chatStore.saveSpokenLanguage(id, language);
	const settings = stores.settingsStore.readSettings();
	if (settings?.spokenLanguage !== language) stores.settingsStore.writeSettings({ version: 1, ...settings, spokenLanguage: language });
}

/** The first recording settles the session's language, so a pick in another
 * session no longer changes it. An existing choice stays. */
export function keepSessionLanguage(id: string, language: DictationLanguage): void {
	const chat = stores.chatStore.getChat(id);
	if (!chat || chat.spokenLanguage || !isSpokenLanguage(language) || isCourseHistory(chat.course)) return;
	stores.chatStore.saveSpokenLanguage(id, language);
}
