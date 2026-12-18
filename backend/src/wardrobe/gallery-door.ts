/**
 * Her own clothes in a picture: the Gallery composer's "From the Dressing Room".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { storeOneoffReference } from "../gallery";
import type { Cors, HouseRequest } from "../routes/door";
import { WARDROBE_REF_RX, wardrobeReference } from "./reference";

export async function handleOwnClothes(
	request: HouseRequest,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── POST /api/gallery/oneoff-wardrobe — Elle's own clothes as the one-off ─
	// JSON { source: "outfit:<id>" | "piece:<id>" } from the composer's "From
	// the Dressing Room" picker: copied into oneoff/ like an upload, with a
	// note written from the catalogue. The Gallery's address,
	// this room's doing: with no Dressing Room it isn't there.
	if (request.method === "POST" && url.pathname === "/api/gallery/oneoff-wardrobe") {
		let body: { source?: unknown };
		try {
			body = (await request.json()) as typeof body;
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.source !== "string" || !WARDROBE_REF_RX.test(body.source)) {
			return Response.json({ ok: false, error: "source must be outfit:<id> or piece:<id>." }, { status: 400, headers: CORS });
		}
		try {
			const w = await wardrobeReference(env, supabase, body.source);
			if (!w.ok) return Response.json({ ok: false, error: w.error }, { status: 400, headers: CORS });
			const stored = await storeOneoffReference(env, w.bytes, w.type, "gallery");
			if (!stored.ok) return Response.json({ ok: false, error: stored.error }, { status: 400, headers: CORS });
			return Response.json({ ok: true, path: stored.path, note: w.note }, { headers: CORS });
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 500, headers: CORS });
		}
	}

	return null;
}
