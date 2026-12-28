import type { Stroke } from "./ink.ts";

// The native app owns the credential and pins every request to the open lesson.
// Safari has no bridge and continues to use its own focus-bound pairing.
type Reply = { status: number; body: string; image?: string };
type Bridge<T = Reply> = { postMessage: (request: unknown) => Promise<T> };

declare global {
	interface Window {
		prepareNotebook?: () => Promise<{ pageIds: string[]; changed: number }>;
		/** The open question, and when it was asked (ms) if it is a check. The app sets both, also while nothing is open, and sends "notebook-question". */
		notebookQuestion?: string;
		notebookCheck?: number;
	}
}

function handlers(): { notebook?: Bridge; handwriting?: Bridge<string> } | undefined {
	if (typeof window === "undefined") return;
	return (window as Window & { webkit?: { messageHandlers?: ReturnType<typeof handlers> } }).webkit?.messageHandlers;
}

export function nativeBridge(): Bridge | undefined {
	return handlers()?.notebook;
}

/** The app reads handwriting on the device. Safari cannot, so pages have no name line there. */
export function readsHandwriting(): boolean {
	return !!handlers()?.handwriting;
}

/** The text of these strokes, empty if it is unreadable. */
export async function readHandwriting(strokes: readonly Stroke[]): Promise<string> {
	const text = await Promise.race([
		handlers()?.handwriting?.postMessage(strokes.map((s) => s.points.map(([x, y]) => [x, y]))),
		// Closing the notebook waits for the answer. It must not wait forever.
		new Promise<string>((done) => setTimeout(done, 8000, "")),
	]);
	return (text ?? "").replace(/\s+/g, " ").trim();
}

export async function nativeRequest(bridge: Bridge, path: string, init: RequestInit) {
	const url = new URL(path, location.origin);
	const response = await bridge.postMessage({
		resource: url.pathname.replace("/api/companion/", ""),
		method: init.method ?? "GET",
		query: Object.fromEntries(url.searchParams),
		body: init.body ?? "",
	});
	if (response.image) {
		const bytes = Uint8Array.from(atob(response.body), c => c.charCodeAt(0));
		return new Response(bytes, { headers: { "Content-Type": response.image } });
	}
	return new Response(response.body, { status: response.status, headers: { "Content-Type": "application/json" } });
}
