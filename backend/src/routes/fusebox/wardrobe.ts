/**
 * The Dressing Room's settings in the Fuse Box's Workshop circuit.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	BANDS_KEY as WARDROBE_BANDS_KEY,
	DEFAULT_BANDS,
	PLACE_KEY as WARDROBE_PLACE_KEY,
	validateBands,
	validatePlace,
} from "../../wardrobe/settings";
import type { Cors, HouseRequest } from "../door";
import { prefs } from "./prefs";

export async function handleWardrobeSettings(
	request: HouseRequest,
	url: URL,
	_env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	const { readPref, writePref } = prefs(fuseboxDb);

	// The Dressing Room (stage 2, 5 Nov 2026): the home place the
	// suggestions read the forecast for, and the band cut-offs. Two
	// preferences rows; POST (not PUT) — the CORS rule for new routes.
	if (request.method === "GET" && url.pathname === "/api/fusebox/wardrobe") {
		try {
			const [place, bands] = await Promise.all([readPref(WARDROBE_PLACE_KEY), readPref(WARDROBE_BANDS_KEY)]);
			const b = bands ? validateBands(bands) : null;
			return Response.json(
				{ ok: true, place: place ?? null, bands: b && b.ok ? b.value : DEFAULT_BANDS, bands_set: !!(b && b.ok) },
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/wardrobe") {
		let body: { place?: unknown; bands?: unknown };
		try {
			body = (await request.json()) as typeof body;
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const place = validatePlace(body?.place ?? null);
		if (!place.ok) return Response.json({ ok: false, error: place.error }, { status: 400, headers: CORS });
		const bands = validateBands(body?.bands);
		if (!bands.ok) return Response.json({ ok: false, error: bands.error }, { status: 400, headers: CORS });
		try {
			if (place.value) await writePref(WARDROBE_PLACE_KEY, place.value);
			else {
				// Checked: a failed clear used to answer "saved" with the old place still stored.
				const { error } = await fuseboxDb.from("preferences").delete().eq("key", WARDROBE_PLACE_KEY);
				if (error) throw new Error(error.message);
			}
			await writePref(WARDROBE_BANDS_KEY, bands.value);
			return Response.json({ ok: true, place: place.value, bands: bands.value }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	return null;
}
