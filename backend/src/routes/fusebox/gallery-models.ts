/**
 * The Fuse Box's Gallery models circuit: which models the composer offers.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { MODEL_CATALOG, SHOWN_MODELS_KEY, fetchAvailableModels, loadShownModels, pickShownModels } from "../../gallery";
import type { Cors, HouseRequest } from "../door";
import { prefs } from "./prefs";

export async function handleGalleryModelsCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	const { writePref } = prefs(fuseboxDb);

	// The Gallery's model chips (24 Oct 2026): getimg's live image list,
	// and up to five of them chosen to show in the composer. No row means
	// the curated catalog; DELETE goes back to it.
	if (request.method === "GET" && url.pathname === "/api/fusebox/gallery/models") {
		try {
			const [available, shown] = await Promise.all([
				fetchAvailableModels(env),
				loadShownModels(fuseboxDb),
			]);
			return Response.json(
				{
					ok: true,
					available,
					shown: (shown ?? MODEL_CATALOG).map((m) => m.id),
					using_default: shown === null,
				},
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 502, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/gallery/models/save") {
		let body: { ids?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		try {
			const picked = pickShownModels(body.ids, await fetchAvailableModels(env));
			if (!picked.ok) {
				return Response.json({ ok: false, error: picked.error }, { status: 400, headers: CORS });
			}
			await writePref(SHOWN_MODELS_KEY, picked.models);
			return Response.json({ ok: true, shown: picked.models.map((m) => m.id) }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/gallery/models/delete") {
		const { error } = await fuseboxDb.from("preferences").delete().eq("key", SHOWN_MODELS_KEY);
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true, shown: MODEL_CATALOG.map((m) => m.id) }, { headers: CORS });
	}

	return null;
}
