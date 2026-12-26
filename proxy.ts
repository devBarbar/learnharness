import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal } from "./src/server/desktop-access.ts";
import {
	companionAuthorized,
	isCompanionApiPath,
	isRemoteRequest,
	mobileAuthorized,
	mobileNotebookLesson,
	remotePathAllowed,
} from "./src/server/companion/access.ts";
import { SETTINGS_COOKIE, SETTINGS_SECONDS, openSettingsSession, settingsResource, settingsSessionAuthorized } from "./src/server/companion/settings-access.ts";
import { companionStore } from "./src/store/companion.ts";

function refuse(status: number, error: string) {
	return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

/** Applies to every request (remote requests must never reach a page or
 * asset outside the companion surface). Local requests keep the original
 * rule — API methods, including SSE and spending/settings routes, need the
 * desktop capability. The one streamed document route enforces the
 * identical all-method request policy inside its handler, avoiding Next's
 * silently truncated Proxy body clone. No public callback or worker
 * bypass: legitimate self-HTTP still needs the capability.
 *
 * Remote requests (anything through `tailscale serve`) are confined to the
 * notebook and native mobile surfaces. Their API credentials are
 * independent and both require the owner's Tailscale identity. */
export function proxy(request: NextRequest) {
	const { pathname } = request.nextUrl;
	if (request.headers.has("x-lh-settings-origin")) return refuse(403, "Invalid request.");
	if (pathname === "/mobile-settings") {
		const id = request.method === "GET" && openSettingsSession(request.headers, companionStore.readConfig());
		if (!id) return refuse(403, "Pair this device again.");
		const headers = new Headers(request.headers);
		headers.delete("x-learnharness-mobile");
		const response = NextResponse.next({ request: { headers } });
		response.cookies.set(SETTINGS_COOKIE, id, { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: SETTINGS_SECONDS });
		response.headers.set("Cache-Control", "private, no-store");
		response.headers.set("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; form-action 'none'");
		return response;
	}
	if (pathname === "/api/mobile" || (pathname === "/api/settings/preferences" && request.headers.has("x-learnharness-mobile")) || pathname === "/api/mobile/pair") {
		return mobileAuthorized(request.headers, companionStore.readConfig(), pathname.endsWith("/pair"))
			? NextResponse.next()
			: refuse(403, "Pair this device in Settings → iPad companion using your own Tailscale account.");
	}
	if (isRemoteRequest(request.headers, request.nextUrl.host)) {
		const id = request.cookies.get(SETTINGS_COOKIE)?.value;
		if (id && settingsResource(request.method, pathname)) {
			const config = companionStore.readConfig();
			if (!settingsSessionAuthorized(request, id, config)) return refuse(403, "Reopen Settings to reconnect.");
			const headers = new Headers(request.headers);
			headers.delete("cookie");
			headers.set("x-lh-settings-origin", new URL(config.url!).origin);
			const response = NextResponse.next({ request: { headers } });
			response.headers.set("Cache-Control", "private, no-store");
			return response;
		}
		if (!remotePathAllowed(pathname)) return refuse(404, "Not found.");
		if (isCompanionApiPath(pathname) && request.headers.has("x-learnharness-mobile")) {
			return mobileNotebookLesson(request, companionStore.readConfig())
				? NextResponse.next() : refuse(403, "This notebook request is not authorized.");
		}
		if (pathname.startsWith("/api/") && !companionAuthorized(request.headers, companionStore.readConfig(), true)) {
			return refuse(403, "This iPad is not paired with LearnHarness. Scan the pairing code in Settings → iPad companion.");
		}
		return NextResponse.next();
	}
	if (pathname !== "/api" && !pathname.startsWith("/api/")) return NextResponse.next();
	const refusal = apiRequestRefusal(request);
	if (!refusal) return NextResponse.next();
	// A paired companion on this same computer (e.g. testing in a local
	// browser) may still use the companion API with its token.
	if (isCompanionApiPath(pathname) && companionAuthorized(request.headers, companionStore.readConfig(), false)) {
		return NextResponse.next();
	}
	return refuse(403, refusal);
}

/** Everything except Next's immutable build assets (public by design) and
 * the exact streamed document endpoint (not the documents subtree or other
 * plugin routes). Must remain a static literal. */
export const config = { matcher: ["/((?!_next/static|_next/image|api/plugins/[^/]+/documents/markdown/?$).*)"] };
