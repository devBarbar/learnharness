import { isCourseHistory } from "@/src/core";
import { compactionInFlight, deleteChatSession, extractionError, getChat, getChatFileKey, globalCache, graphCoverageStatKey, isChatExtractionRunning, isTurnRunning, jobsSignature, sessionCoverage, sessionPricing, stores, turnFailure, type ChatDeleteMode, pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, type QuestionTypeResolver, getPluginQuestionTypeResolver, getPluginHost, pluginProblemAvailabilityOf, type ProblemTypeResolver, projectNativePoseMessages, sideChats } from "@/src/server";
import { pendingPluginQuestionOf, activeProblemOf, folderLabels, placementOf } from "@/src/core";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (new URL(req.url).searchParams.get("view") === "organization") {
		const chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
		const { title, lessonSources } = chat;
		try {
			const state = stores.sourceOrganizationStore.read();
			return Response.json({ title, lessonSources, folders: folderLabels(state), folderId: placementOf(state, id)?.folderId ?? null });
		} catch {
			return Response.json({ title, lessonSources, folders: null });
		}
	}
	if (new URL(req.url).searchParams.get("view") === "stats") {
		// Stats refreshes don't adopt history or need plugin availability.
		const chat = getChat(id);
		return chat ? Response.json({ turns: chat.turns, pricing: sessionPricing(chat) })
			: Response.json({ error: "Not found" }, { status: 404 });
	}
	await reconcilePluginQuestionCompatibility(stores.chatStore, id);
	let chat = getChat(id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	let questionResolver: QuestionTypeResolver | undefined;
	const initialMessages = projectNativePoseMessages(chat);
	if (pendingPluginQuestionOf(initialMessages)) {
		try { questionResolver = await getPluginQuestionTypeResolver(); } catch { /* unavailable fallback */ }
		// No awaited plugin startup may separate this read from the response projection.
		chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	}
	let problemResolver: ProblemTypeResolver | undefined;
	const currentMessages = projectNativePoseMessages(chat);
	if (activeProblemOf(currentMessages)?.pluginProblem) {
		try { problemResolver = (await getPluginHost()).resolveProblemType; } catch { /* unavailable fallback */ }
		chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	}
	const turnInFlight = isTurnRunning(id);
	const turnError = turnFailure(id);
	const compacting = compactionInFlight(id);
	const projectedMessages = projectNativePoseMessages(chat);
	const projectedSides = chat.sideChats ? sideChats.projectThreads(chat) : undefined;
	const canCache = !questionResolver && !problemResolver && projectedMessages === chat.messages &&
		(!chat.sideChats || projectedSides === chat.sideChats);
	const fileKey = canCache ? getChatFileKey(id) : null;
	if (canCache && fileKey !== null) {
		const cache = globalCache<Map<string, { sig: string; json: string }>>("chat-get-json", () => new Map());
		const sig = `${fileKey}|${jobsSignature()}|${graphCoverageStatKey()}|${turnInFlight}|${turnError ?? ""}|${compacting}|${isChatExtractionRunning(id)}|${extractionError(id) ?? ""}`;
		const hit = cache.get(id);
		if (hit && hit.sig === sig) {
			return new Response(hit.json, { headers: { "Content-Type": "application/json" } });
		}
		const { imageSnapshots: _imageSnapshots, antigravityResume: _nativeSession, ...record } = chat;
		const projected = { ...record, messages: projectedMessages, ...(projectedSides ? { sideChats: projectedSides } : {}) };
		const json = JSON.stringify({
			...projected,
			pluginQuestionAvailability: pluginQuestionAvailabilityOf(projected, questionResolver),
			pluginProblemAvailability: pluginProblemAvailabilityOf(projected, problemResolver),
			pricing: sessionPricing(chat),
			turnInFlight,
			turnError,
			compacting,
			coverage: sessionCoverage(id),
		});
		if (cache.size > 32) cache.clear();
		cache.set(id, { sig, json });
		return new Response(json, { headers: { "Content-Type": "application/json" } });
	}
	const { imageSnapshots: _imageSnapshots, antigravityResume: _nativeSession, ...record } = chat;
	const projected = { ...record, messages: projectedMessages, ...(projectedSides ? { sideChats: projectedSides } : {}) };
	return Response.json({
		...projected,
		pluginQuestionAvailability: pluginQuestionAvailabilityOf(projected, questionResolver),
		pluginProblemAvailability: pluginProblemAvailabilityOf(projected, problemResolver),
		pricing: sessionPricing(chat),
		turnInFlight,
		// Also reaches idle views that missed the failing turn's stream.
		turnError,
		compacting,
		coverage: sessionCoverage(id),
	});
}

/**
 * Rename (2026-09-17): the header's click-to-edit title commits here.
 * Validation is a single rule — a non-empty string after trim (the store's
 * "Untitled session" floor is never reached from this route). updatedAt is
 * deliberately NOT bumped: a rename must not reorder the sidebar (same
 * rule as the settings PUT).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	if (isCourseHistory(getChat(id)?.course)) return Response.json({ error: "Course history is read-only." }, { status: 409 });
	const body = (await req.json().catch(() => null)) as { title?: unknown } | null;
	if (typeof body?.title !== "string" || body.title.trim() === "") {
		return Response.json({ error: "title must be a non-empty string" }, { status: 400 });
	}
	const title = body.title.trim();
	const record = stores.chatStore.renameChat(id, title);
	return Response.json({ title: record.title });
}

/**
 * DELETE /api/chats/[id]?mode=preserve-graph|delete-nodes — session deletion
 * (wave 6, owner rulings 2026-09-22/23). The mode is REQUIRED and explicit:
 * no default, because the two differ in destructiveness —
 *
 *   preserve-graph  the session record, its jobs, and its extraction
 *                   bookkeeping (coverage/checkpoint rows) die; the graph
 *                   keeps every contribution the session merged.
 *   delete-nodes    "this session never happened": every ledger trace of
 *                   the session goes too — provenance, link lines,
 *                   events, mappings — and orphaned nodes die entirely
 *                   (shared nodes survive automatically, their other
 *                   sessions' content intact).
 *
 * Gates are the server orchestration's (server/chats.ts deleteChatSession):
 * 409 while a turn or background job is running, 503 while the session's
 * extraction is winding down after its abort — both retryable. The
 * response carries what was removed plus the new graphRevision (the
 * version stamp the UI polls to refetch clusters/layout).
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const mode = new URL(req.url).searchParams.get("mode");
	if (mode !== "preserve-graph" && mode !== "delete-nodes") {
		return Response.json(
			{
				error: 'mode is required and must be "preserve-graph" or "delete-nodes"',
				code: "bad_mode",
			},
			{ status: 400 },
		);
	}
	const outcome = await deleteChatSession(id, mode as ChatDeleteMode);
	if (!outcome.ok) {
		return Response.json(
			{
				error: outcome.error,
				code: outcome.code,
				...("jobIds" in outcome ? { jobIds: outcome.jobIds } : {}),
		},
			{ status: outcome.status },
		);
	}
	return Response.json({
		ok: true,
		mode: outcome.mode,
		stats: outcome.stats,
		jobsRemoved: outcome.jobsRemoved,
		graphRevision: outcome.graphRevision,
	});
}

