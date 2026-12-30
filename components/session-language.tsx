"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isDictationLanguage, isSpokenLanguage, spokenLanguageSwitch, type DictationLanguage, type SpokenLanguage } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { Hint } from "@/components/ui/hint";

const NAMES: Record<SpokenLanguage, string> = { de: "German", en: "English" };

/** The language dictated in one session. The server decides what an untouched
 * session starts with (src/server/session-language.ts). */
export function useSessionLanguage(chatId: string) {
	const [language, setLanguage] = useState<DictationLanguage>();
	const [error, setError] = useState<string | null>(null);
	const shown = useRef<DictationLanguage | undefined>(undefined);
	const writing = useRef<Promise<void> | null>(null);
	const version = useRef(0);
	const show = useCallback((next: DictationLanguage | undefined) => { shown.current = next; setLanguage(next); }, []);
	const put = useCallback((body: { language: SpokenLanguage; recording?: true }) => fetch(`/api/chats/${chatId}/dictation-language`, {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
	}), [chatId]);

	const read = useCallback(async () => {
		const mine = ++version.current;
		try {
			const response = await fetch(`/api/chats/${chatId}/dictation-language`, { cache: "no-store" });
			const next = response.ok ? (await response.json() as { language?: unknown }).language : undefined;
			// A tap made meanwhile is newer than this answer.
			if (mine === version.current && isDictationLanguage(next)) show(next);
		} catch { /* The next change or recording reads again. */ }
	}, [chatId, show]);
	useEffect(() => { show(undefined); setError(null); void read(); return () => { version.current++; }; }, [read, show]);
	const refresh = useCallback(() => { if (!writing.current) void read(); }, [read]);
	useServerEvent("chats-changed", refresh);
	useServerEvent("settings-changed", refresh);
	useServerResync(refresh);

	const choose = useCallback((next: SpokenLanguage) => {
		const previous = shown.current;
		const mine = ++version.current;
		show(next); setError(null);
		// One after the other, so the last tap also arrives last.
		const write = Promise.resolve(writing.current).then(() => put({ language: next })).then(response => { if (!response.ok) throw new Error(); }).catch(() => {
			if (mine !== version.current) return;
			show(previous); setError("Could not save the dictation language. Try again.");
		}).finally(() => { if (writing.current === write) writing.current = null; });
		writing.current = write;
	}, [put, show]);

	/** What the learner sees on the switch is what the recording uses. */
	const forRecording = useCallback(async () => {
		await writing.current;
		if (!shown.current) await read();
		const spoken = shown.current;
		if (isSpokenLanguage(spoken)) void put({ language: spoken, recording: true }).catch(() => undefined);
		return spoken;
	}, [put, read]);
	return { language, error, choose, forRecording };
}

/** Sits beside the microphone of a session. */
export function SessionLanguageSwitch({ spoken, disabled = false }: { spoken: ReturnType<typeof useSessionLanguage>; disabled?: boolean }) {
	const { selectedEngine } = useDictationLanguage();
	const { language, error, choose } = spoken;
	// Parakeet finds the language itself.
	if (!language || !selectedEngine || selectedEngine === "parakeet") return null;
	const { label, next } = spokenLanguageSwitch(language);
	const hint = error ?? `Dictation language. Switch to ${NAMES[next]}.`;
	return <Hint label={hint} side="top">
		<button type="button" onClick={() => choose(next)} disabled={disabled} data-testid="session-language" aria-label={`Dictation language: ${label}. Switch to ${NAMES[next]}.`}
			className={`flex h-7 min-w-9 shrink-0 items-center justify-center rounded-md border border-border/50 bg-card/50 px-1.5 text-xs font-medium shadow-lg backdrop-blur transition-colors hover:border-border hover:text-foreground disabled:opacity-40 ${error ? "text-destructive" : "text-muted-foreground"}`}>
			{label}
		</button>
	</Hint>;
}
