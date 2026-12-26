import { randomBytes, randomInt } from "node:crypto";
import { companionStore, type CompanionConfig } from "../../store/companion.ts";
import { hashCompanionToken, mobileAuthorized, isRemoteRequest } from "./access.ts";

export function mobileJson(value: unknown, status = 200) {
	return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export function mobileError(error: string, status = 400) {
	return mobileJson({ error }, status);
}

export class MobilePairing {
	private pending?: { code: string; expires: number; attempts: number; generation: string };

	issue(config: CompanionConfig) {
		this.pending = undefined;
		if (!config.enabled || !config.tokenHash) return;
		const code = randomInt(100_000_000).toString().padStart(8, "0");
		this.pending = { code, expires: Date.now() + 300_000, attempts: 5, generation: config.tokenHash };
		return code;
	}

	revoke() { this.pending = undefined; }

	redeem(config: CompanionConfig, code: unknown) {
		const p = this.pending;
		if (!config.enabled || !p || p.generation !== config.tokenHash || p.expires <= Date.now() || p.attempts <= 0) return;
		p.attempts--;
		if (p.code !== code) return;
		this.revoke();
		return randomBytes(32).toString("base64url");
	}
}

const key = Symbol.for("learnharness.mobile.pairing");
const pairing = ((globalThis as unknown as Record<symbol, MobilePairing>)[key] ??= new MobilePairing());

export async function mobileAdmin(req: Request) {
	if (isRemoteRequest(req.headers, new URL(req.url).host) && !req.headers.has("x-lh-settings-origin")) return mobileError("Desktop only.", 403);
	const body = await req.json().catch(() => null);
	const config = companionStore.readConfig();
	if (body?.revoke === true) {
		pairing.revoke();
		companionStore.writeConfig({ ...config, mobileHashes: [] });
		return mobileJson({ ok: true });
	}
	if (body?.revoke !== false) return mobileError("Invalid request.");
	const code = pairing.issue(config);
	return code ? mobileJson({ code }) : mobileError("Enable the companion first.", 409);
}

export async function mobilePair(req: Request) {
	const body = await req.json().catch(() => null);
	const config = companionStore.readConfig();
	if (!mobileAuthorized(req.headers, config, true)) return mobileError("Check your Tailscale account.", 403);
	const token = pairing.redeem(config, body?.code);
	if (!token) return mobileError("Invalid or expired code. Get a fresh code on the desktop.", 403);
	companionStore.writeConfig({ ...config, mobileHashes: [...(config.mobileHashes ?? []), hashCompanionToken(token)] });
	return mobileJson({ token });
}
