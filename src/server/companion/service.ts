/**
 * The iPad companion service: the on/off switch (Tailscale serve + the
 * pairing token), the desktop's focused session the iPad follows, and the
 * last-seen heartbeat. Process state lives on globalThis so Next's dev
 * module reloading never forks it.
 */

import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { companionStore, type CompanionConfig } from "../../store/companion.ts";
import { hashCompanionToken } from "./access.ts";
import {
	companionUrl,
	startTailscaleServe,
	stopTailscaleServe,
	tailscaleBinary,
	tailscaleIdentity,
	TailscaleError,
	type TailscaleIdentity,
} from "./tailscale.ts";

interface CompanionRuntime {
	/** The plaintext token, kept in memory only so the QR can be shown again
	 *  while the app runs. After a restart a paired iPad keeps working; a new
	 *  QR needs "Pair again". */
	token: string | null;
	focus: { chatId: string | null; seq: number };
	lastSeenAt: string | null;
	/** The local port we last pointed `tailscale serve` at in this process. */
	servePort: number | null;
	/** Last error from syncing `tailscale serve`, cleared on success or disable. */
	serveError: string | null;
	/** In-flight Tailscale serve sync so concurrent polls don't pile up CLI calls. */
	syncing: Promise<TailscaleIdentity> | null;
	/** Pending boot-resume retry timer (unref'd so shutdown is never blocked). */
	retryTimer: ReturnType<typeof setTimeout> | null;
}

const RUNTIME_KEY = Symbol.for("learnharness.companion.runtime");
function runtime(): CompanionRuntime {
	const g = globalThis as unknown as Record<symbol, CompanionRuntime | undefined>;
	return (g[RUNTIME_KEY] ??= {
		token: null,
		focus: { chatId: null, seq: 0 },
		lastSeenAt: null,
		servePort: null,
		serveError: null,
		syncing: null,
		retryTimer: null,
	});
}

export interface CompanionServiceDeps {
	readConfig: () => CompanionConfig;
	writeConfig: (config: CompanionConfig) => void;
	localPort: () => number;
	tailscaleBinary: () => string | null;
	tailscaleIdentity: () => Promise<TailscaleIdentity>;
	startTailscaleServe: (port: number) => Promise<void>;
	stopTailscaleServe: () => Promise<void>;
	retryDelaysMs: readonly number[];
}

const DEFAULT_RETRY_DELAYS_MS = [10_000, 30_000, 60_000] as const;

const defaultDeps: CompanionServiceDeps = {
	readConfig: () => companionStore.readConfig(),
	writeConfig: (config) => companionStore.writeConfig(config),
	localPort: () => localServerPort(),
	tailscaleBinary: () => tailscaleBinary(),
	tailscaleIdentity: () => tailscaleIdentity(),
	startTailscaleServe: (port) => startTailscaleServe(port),
	stopTailscaleServe: () => stopTailscaleServe(),
	retryDelaysMs: DEFAULT_RETRY_DELAYS_MS,
};

export interface CompanionStatus {
	enabled: boolean;
	tailscaleInstalled: boolean;
	url: string | null;
	/** Present only while the pairing token is in memory. */
	pairing: { link: string; qrSvg: string } | null;
	paired: boolean;
	lastSeenAt: string | null;
	focusChatId: string | null;
	/** Present while enabled if `tailscale serve` could not be pointed at this launch's port. */
	serveError: string | null;
}

/** The local port tailscale serve proxies to: the port this server listens on. */
export function localServerPort(env: Record<string, string | undefined> = process.env): number {
	const port = Number(env.PORT ?? "3000");
	return Number.isSafeInteger(port) && port > 0 ? port : 3000;
}

function clearRetryTimer(): void {
	const rt = runtime();
	if (rt.retryTimer) {
		clearTimeout(rt.retryTimer);
		rt.retryTimer = null;
	}
}

/** Point `tailscale serve` at this server's port and record the outcome on
 *  runtime(). Concurrent callers share the in-flight sync. */
async function syncTailscaleServe(deps: CompanionServiceDeps): Promise<TailscaleIdentity> {
	const rt = runtime();
	if (rt.syncing) return rt.syncing;
	const port = deps.localPort();
	const run = (async () => {
		const identity = await deps.tailscaleIdentity();
		await deps.startTailscaleServe(port);
		rt.servePort = port;
		rt.serveError = null;
		clearRetryTimer();
		return identity;
	})();
	rt.syncing = run;
	try {
		return await run;
	} catch (err) {
		rt.serveError = err instanceof Error ? err.message : String(err);
		throw err;
	} finally {
		if (rt.syncing === run) rt.syncing = null;
	}
}

async function pairingFor(url: string | undefined): Promise<CompanionStatus["pairing"]> {
	const token = runtime().token;
	if (!url || !token) return null;
	// The token rides the URL FRAGMENT: it never reaches a server log or
	// a Referer; the companion page moves it into local storage.
	const link = `${url}#k=${token}`;
	const qrSvg = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
	return { link, qrSvg };
}

export async function companionStatus(deps: CompanionServiceDeps = defaultDeps): Promise<CompanionStatus> {
	let config = deps.readConfig();
	const rt = runtime();
	const port = deps.localPort();
	if (config.enabled && rt.servePort !== port) {
		try {
			const identity = await syncTailscaleServe(deps);
			config = deps.readConfig();
			const url = companionUrl(identity);
			if (config.enabled && (url !== config.url || identity.ownerLogin !== config.ownerLogin)) {
				config = { ...config, url, ownerLogin: identity.ownerLogin };
				deps.writeConfig(config);
			}
		} catch {
			// serveError is recorded on runtime() and returned below so Settings
			// tells the user why the companion cannot be reached yet.
		}
	}
	return {
		enabled: config.enabled,
		tailscaleInstalled: deps.tailscaleBinary() !== null,
		url: config.url ?? null,
		pairing: config.enabled ? await pairingFor(config.url) : null,
		paired: config.enabled && Boolean(config.tokenHash),
		lastSeenAt: rt.lastSeenAt,
		focusChatId: rt.focus.chatId,
		serveError: config.enabled ? rt.serveError : null,
	};
}

function newToken(): string {
	return randomBytes(32).toString("base64url");
}

/** Switch on: serve the companion on the tailnet and mint a fresh pairing
 *  token (switching off always invalidated the previous one). */
export async function enableCompanion(deps: CompanionServiceDeps = defaultDeps): Promise<CompanionStatus> {
	const identity = await syncTailscaleServe(deps);
	const token = newToken();
	runtime().token = token;
	deps.writeConfig({
		enabled: true,
		tokenHash: hashCompanionToken(token),
		ownerLogin: identity.ownerLogin,
		url: companionUrl(identity),
		pairedAt: new Date().toISOString(),
	});
	return companionStatus(deps);
}

/** Boot: a companion left ON keeps its pairing, but the serve entry must
 *  point at THIS launch's port (the desktop picks a free port per launch).
 *  If Tailscale isn't connected yet at boot, keep retrying with backoff
 *  until it comes up or the companion is switched off. */
export async function resumeCompanion(deps: CompanionServiceDeps = defaultDeps, attempt = 0): Promise<void> {
	const config = deps.readConfig();
	if (!config.enabled) return;
	clearRetryTimer();
	try {
		const identity = await syncTailscaleServe(deps);
		const latest = deps.readConfig();
		if (!latest.enabled) return;
		const url = companionUrl(identity);
		if (url !== latest.url || identity.ownerLogin !== latest.ownerLogin) {
			deps.writeConfig({ ...latest, url, ownerLogin: identity.ownerLogin });
		}
	} catch (err) {
		console.error("[companion] could not resume Tailscale serve:", err instanceof Error ? err.message : err);
		const latest = deps.readConfig();
		if (!latest.enabled || deps.retryDelaysMs.length === 0) return;
		const delay = deps.retryDelaysMs[Math.min(attempt, deps.retryDelaysMs.length - 1)]!;
		const timer = setTimeout(() => {
			runtime().retryTimer = null;
			void resumeCompanion(deps, attempt + 1);
		}, delay);
		timer.unref?.();
		runtime().retryTimer = timer;
	}
}

/** Switch off: remove our serve port and invalidate the pairing. */
export async function disableCompanion(deps: CompanionServiceDeps = defaultDeps): Promise<{ status: CompanionStatus; warning?: string }> {
	clearRetryTimer();
	let warning: string | undefined;
	try {
		await deps.stopTailscaleServe();
	} catch (err) {
		warning = err instanceof TailscaleError ? err.message : "Could not stop Tailscale serve.";
	}
	deps.writeConfig({ enabled: false });
	const rt = runtime();
	rt.token = null;
	rt.lastSeenAt = null;
	rt.servePort = null;
	rt.serveError = null;
	return { status: await companionStatus(deps), ...(warning ? { warning } : {}) };
}

/** Forget the paired iPad: re-sync Tailscale serve to this launch's port and
 *  mint a new token (the old one stops working at once). */
export async function repairCompanion(deps: CompanionServiceDeps = defaultDeps): Promise<CompanionStatus> {
	const config = deps.readConfig();
	if (!config.enabled) return companionStatus(deps);
	const identity = await syncTailscaleServe(deps);
	const token = newToken();
	runtime().token = token;
	runtime().lastSeenAt = null;
	deps.writeConfig({
		...config,
		ownerLogin: identity.ownerLogin,
		url: companionUrl(identity),
		tokenHash: hashCompanionToken(token),
		pairedAt: new Date().toISOString(),
	});
	return companionStatus(deps);
}

/** Reset in-memory companion runtime state (tests only). */
export function resetCompanionRuntimeForTests(): void {
	clearRetryTimer();
	const rt = runtime();
	rt.token = null;
	rt.focus = { chatId: null, seq: 0 };
	rt.lastSeenAt = null;
	rt.servePort = null;
	rt.serveError = null;
	rt.syncing = null;
}

/** The desktop reports the session it shows (seq orders racing reports). */
export function setCompanionFocus(chatId: string | null, seq: number): void {
	const rt = runtime();
	if (seq < rt.focus.seq) return;
	rt.focus = { chatId, seq };
}

export function companionFocus(): string | null {
	return runtime().focus.chatId;
}

export function noteCompanionSeen(): void {
	runtime().lastSeenAt = new Date().toISOString();
}
