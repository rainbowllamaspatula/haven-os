/**
 * The Noticeboard's door (noticeboard.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getNoticeboard, isNoteId, markSeen } from "../noticeboard";
import type { Cors, HouseRequest } from "./door";

export async function handleNoticeboard(
	request: HouseRequest,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── /api/noticeboard — the Noticeboard (17 Oct 2026) ──────────────────
	// GET reads the whole board in one call (noticeboard.ts): every section
	// on its own feet, the Kitchen list read as stored (no HA sync).
	// Network-only in the service worker like every /api/* route.
	if (request.method === "GET" && url.pathname === "/api/noticeboard") {
		const board = await getNoticeboard(env, supabase);
		return Response.json({ ok: true, ...board }, { headers: CORS });
	}

	// POST /api/noticeboard/note/seen { id } — Elle tapped the note.
	if (request.method === "POST" && url.pathname === "/api/noticeboard/note/seen") {
		let body: { id?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (!isNoteId(body.id)) {
			return Response.json({ ok: false, error: "id must be the note's id." }, { status: 400, headers: CORS });
		}
		try {
			const note = await markSeen(supabase, body.id);
			return Response.json({ ok: true, seen: note?.seen_at != null }, { headers: CORS });
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 500, headers: CORS });
		}
	}

	return null;
}
