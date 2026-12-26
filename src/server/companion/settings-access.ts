import { randomBytes } from "node:crypto";
import type { CompanionConfig } from "../../store/companion.ts";
import { hashCompanionToken, mobileAuthorized } from "./access.ts";

// The isolated settings web view exchanges its native header once. Never put
// the Keychain token in HTML, JS, a URL, a cookie, or the session table.
export const SETTINGS_COOKIE = "__Host-lh-settings";
export const SETTINGS_SECONDS = 3600;
const sessions = new Map<string, { hash: string; expires: number }>();

export function openSettingsSession(headers: Headers, config: CompanionConfig) {
	if (!mobileAuthorized(headers, config)) return;
	const now = Date.now();
	for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
	const id = randomBytes(32).toString("base64url");
	sessions.set(id, { hash: hashCompanionToken(headers.get("x-learnharness-mobile")!), expires: now + SETTINGS_SECONDS * 1000 });
	return id;
}

export function settingsSessionAuthorized(request: Request, id: string, config: CompanionConfig) {
	const session = sessions.get(id);
	if (!session || session.expires <= Date.now() || !config.enabled || !config.mobileHashes?.includes(session.hash)) return false;
	const h = request.headers;
	if (!config.ownerLogin || h.get("tailscale-user-login")?.toLowerCase() !== config.ownerLogin.toLowerCase()) return false;
	if (h.get("sec-fetch-site") !== "same-origin" || !config.url) return false;
	const origin = h.get("origin");
	return (!origin && request.method === "GET") || origin === new URL(config.url).origin;
}

// A settings session cannot navigate the desktop or use its chat, source,
// file, token, or document APIs. Match methods as well as paths.
export function settingsResource(method: string, path: string) {
	switch (method) {
		case "GET":
			return ["/icon.svg", "/plugin-loader.js", "/fonts/cmunbx.ttf", "/api/events", "/api/usage", "/api/settings", "/api/settings/prompts",
				"/api/search", "/api/keys", "/api/models", "/api/subscriptions", "/api/claude-code", "/api/antigravity",
				"/api/custom-provider", "/api/stt/local", "/api/stt/custom-key", "/api/themes", "/api/companion/admin/status",
				"/api/plugins", "/api/plugin-catalog"].includes(path)
				|| /^\/api\/plugins\/[\w.-]+\/assets\/[\w.%/-]+$/.test(path)
				|| /^\/api\/plugin-catalog\/[\w.-]+(?:\/(?:image|update))?$/.test(path);
		case "PUT":
			return /^\/api\/settings\/(?:general|models|agent|speech|dictation|graph|appearance|compaction|claudeCode|antigravity)$/.test(path)
				|| /^\/api\/plugins(?:\/[\w.-]+)?$/.test(path)
				|| /^\/api\/plugin-catalog\/[\w.-]+\/update$/.test(path)
				|| editableResource(path);
		case "DELETE":
			return editableResource(path) || path === "/api/stt/local/model" || path === "/api/custom-provider" || /^\/api\/(?:themes|plugin-catalog)\/[\w.-]+$/.test(path);
		case "PATCH":
			return path === "/api/custom-provider" || path === "/api/settings/preferences";
		case "POST":
			return ["/api/subscriptions", "/api/models", "/api/custom-provider", "/api/speech/preview", "/api/stt/local/model",
				"/api/themes", "/api/plugins"].includes(path)
				|| /^\/api\/companion\/admin\/(?:disable|enable|mobile|repair)$/.test(path)
				|| /^\/api\/plugin-catalog\/[\w.-]+(?:\/update)?$/.test(path)
				|| /^\/api\/plugins\/[\w.-]+\/call$/.test(path);
		default: return false;
	}
}

function editableResource(path: string) {
	return /^\/api\/keys\/[\w-]+$/.test(path) || /^\/api\/settings\/prompts\/[\w./-]+$/.test(path) || path === "/api/stt/custom-key";
}

export function pluginSettingsOperation(id: string, operation: string) {
	switch (id) {
		case "flashcards": return ["get-state", "get-catalog", "save-settings"].includes(operation);
		case "drawing-pad": return ["get-settings", "set-ink-color", "set-image-scale"].includes(operation);
		case "re-entry": return ["get-settings", "set-gap-hours"].includes(operation);
		case "rich-code-blocks": return ["get-settings", "set-family"].includes(operation);
		default: return ["get-settings", "save-settings", "set-settings"].includes(operation);
	}
}
