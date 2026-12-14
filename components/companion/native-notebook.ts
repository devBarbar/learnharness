// The native app owns the credential and pins every request to the open lesson.
// Safari has no bridge and continues to use its own focus-bound pairing.
type Reply = { status: number; body: string; image?: string };
type Bridge = { postMessage: (request: unknown) => Promise<Reply> };

declare global {
	interface Window {
		prepareNotebook?: () => Promise<{ pageIds: string[]; changed: number }>;
	}
}

export function nativeBridge(): Bridge | undefined {
	if (typeof window === "undefined") return;
	return (window as Window & { webkit?: { messageHandlers?: { notebook?: Bridge } } }).webkit?.messageHandlers?.notebook;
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
