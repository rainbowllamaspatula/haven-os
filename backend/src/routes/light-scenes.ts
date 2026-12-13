/**
 * The light scenes' doors: what the Hearth shows and taps, and where they're made.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { adoptScenes, loadLightScenes, saveLightScenes, setLightScene, validateLightScenes } from "../light-scenes";
import type { Cors, HouseRequest } from "./door";

const failed = (err: unknown, status: number, CORS: Cors) => Response.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status, headers: CORS });

export async function handleLightScenes(request: HouseRequest, url: URL, env: Env, supabase: SupabaseClient, CORS: Cors): Promise<Response | null> {
	if (request.method === "GET" && url.pathname === "/api/home/scenes") {
		try {
			const { scenes } = await loadLightScenes(supabase);
			return Response.json({ ok: true, scenes: scenes.map((s) => ({ name: s.name, icon: s.icon })) }, { headers: CORS });
		} catch (err) {
			return failed(err, 502, CORS);
		}
	}

	// POST /api/home/scene — { scene: its name }.
	if (request.method === "POST" && url.pathname === "/api/home/scene") {
		const body = (await request.json().catch(() => null)) as { scene?: string } | null;
		if (!body) return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		try {
			await setLightScene(env, supabase, body.scene ?? "");
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return failed(err, 502, CORS);
		}
	}

	return null;
}

export async function handleLightScenesCircuit(request: HouseRequest, url: URL, _env: Env, supabase: SupabaseClient, CORS: Cors): Promise<Response | null> {
	// The Hearth registry is about to be saved, and it keeps only Goodnight now: take
	// any scenes it holds out first. The save itself is the Hearth's to answer.
	if (request.method === "POST" && url.pathname === "/api/fusebox/hearth/save") {
		try {
			await adoptScenes(supabase);
		} catch (err) {
			return failed(err, 500, CORS);
		}
		return null;
	}

	if (url.pathname === "/api/fusebox/hearth/scenes" && request.method === "GET") {
		try {
			return Response.json({ ok: true, ...(await loadLightScenes(supabase)) }, { headers: CORS });
		} catch (err) {
			return failed(err, 500, CORS);
		}
	}

	if (url.pathname === "/api/fusebox/hearth/scenes/save" && request.method === "POST") {
		const body = await request.json().catch(() => null);
		if (!body) return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		const valid = validateLightScenes(body);
		if (!valid.ok) return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		try {
			await saveLightScenes(supabase, valid.value);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return failed(err, 500, CORS);
		}
	}

	return null;
}
