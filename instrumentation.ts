/** Server boot hook (Next calls register() once per server instance).
 * Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		// Answers whose second grading was interrupted, or that were given before it existed.
		const { startSecondGrading } = await import("./src/server/second-grades.ts");
		setTimeout(startSecondGrading, 60_000).unref();
		if (process.env.NODE_ENV === "test" || process.env.LH_DISABLE_TAILSCALE === "1" || process.env.DISABLE_TAILSCALE === "1") return;
		// iPad companion: a companion left switched on re-points its Tailscale
		// serve entry at this launch's port. Not awaited — boot never waits on
		// the Tailscale CLI.
		const { resumeCompanion } = await import("./src/server/companion/service.ts");
		void resumeCompanion();
	}
}
