/** The browser's POST-less mint. How and why: src/server/deepgram-token.ts. */
import { deepgramToken } from "@/src/server";

export async function GET() {
	const grant = await deepgramToken();
	return "token" in grant ? Response.json(grant) : Response.json({ message: grant.message }, { status: grant.status });
}
