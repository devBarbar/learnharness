import { patchPreferences, resolveExpandByDefault, type UserSettings } from "@/src/core";
import { readSettingsSnapshot, writeSettingsRecord } from "@/src/server";

function preferences(record: UserSettings | null) {
	return Response.json({
		reading: record?.reading ?? {}, autoRead: record?.speech?.autoRead ?? false, keyboard: record?.keyboard,
		expandWhy: resolveExpandByDefault(record?.appearance?.expandByDefault).why,
	}, { headers: { "Cache-Control": "no-store" } });
}

export function GET() {
	return preferences(readSettingsSnapshot().settings);
}

export async function PATCH(request: Request) {
	const patch = await request.json().catch(() => null);
	const { settings, dictationRoutingValid } = readSettingsSnapshot();
	if (!settings && !dictationRoutingValid) return Response.json({ error: "Could not read settings." }, { status: 503 });
	const next = patchPreferences(settings ?? { version: 1 }, patch);
	if (!next) return Response.json({ error: "Invalid preference." }, { status: 400 });
	return preferences(JSON.stringify(next) === JSON.stringify(settings) ? settings : writeSettingsRecord(next));
}
