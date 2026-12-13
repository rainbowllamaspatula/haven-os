/**
 * The Workshop's Notion finder.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getRecent, searchNotion } from "../notion-finder";
import type { Cors, HouseRequest } from "./door";

export async function handleNotionFinder(request: HouseRequest, url: URL, env: Env, _supabase: SupabaseClient, CORS: Cors): Promise<Response | null> {
	// ── GET /api/notion — the Workshop Notion tool's data ──────────────────
	// Read-only finder over the whole cathedral. No `q` (or empty) → the
	// recently-edited list (cached ~60s, last-good on failure); `?q=` →
	// search, per-query and uncached. Each result carries its resolved area
	// for the client's spine colour; Projects tracker rows are excluded (the
	// Projects tool owns them). Live read, no mirror — same call as Projects.
	if (request.method === "GET" && url.pathname === "/api/notion") {
		const q = (url.searchParams.get("q") ?? "").trim();
		try {
			const results = q ? await searchNotion(env, q) : await getRecent(env);
			return Response.json({ ok: true, results }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
