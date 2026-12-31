"use client";

import { useEffect } from "react";
import { isDictationActive } from "./dictation-state";
import { speechPlayer } from "./speech-player";

const beat = 5_000;
/** Reading needs no input for a while. Without any for longer, nobody may be there. */
const idle = 3 * 60_000;
const report = 60_000;

/** Adds up active time from regular beats and sends it about once a minute. */
export function studyClock(send: (seconds: number) => void) {
	// Unlike the time of day, this can't be set back.
	const now = () => performance.now();
	let active = 0, touched = now(), before = now();
	const flush = () => {
		const seconds = Math.min(120, Math.round(active / 1000));
		active = 0;
		if (seconds >= 5) send(seconds);
	};
	return {
		touch() { touched = now(); },
		/** `busy` while something is read aloud or dictated, which needs no input either. */
		beat(watching: boolean, busy: boolean) {
			const at = now(), step = at - before;
			before = at;
			// A late beat means the computer slept.
			const counts = watching && step <= 3 * beat && (busy || at - touched < idle);
			if (counts) active += step;
			// The server takes a report as one stretch that ends now, so a pause ends it.
			if (!counts || active >= report) flush();
		},
		flush,
	};
}

/** Records how long the learner really works here. Only the time and the session id leave the page. */
export function useStudyTime(where: "session" | "cards" | undefined, chat?: string) {
	useEffect(() => {
		if (!where) return;
		const clock = studyClock(seconds => void fetch("/api/learning", { method: "POST", keepalive: true, headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "study-time", seconds, where, chat, device: "desktop" }) }).catch(() => {}));
		const events = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
		for (const name of events) window.addEventListener(name, clock.touch, { passive: true, capture: true });
		window.addEventListener("pagehide", clock.flush);
		const timer = setInterval(() => clock.beat(document.visibilityState === "visible" && document.hasFocus(),
			isDictationActive() || speechPlayer.getSnapshot().phase === "playing"), beat);
		return () => {
			clearInterval(timer);
			for (const name of events) window.removeEventListener(name, clock.touch, { capture: true });
			window.removeEventListener("pagehide", clock.flush);
			clock.flush();
		};
	}, [where, chat]);
}
