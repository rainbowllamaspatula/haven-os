/**
 * The Kitchen's settings in the Fuse Box's Workshop circuit.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateKitchenSettings } from "../../kitchen/rules";
import type { Cors, HouseRequest } from "../door";
import { prefs } from "./prefs";

export async function handleKitchenSettings(
	request: HouseRequest,
	url: URL,
	_env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	const { readPref, writePref } = prefs(fuseboxDb);

	// The Kitchen's thresholds (8 Oct 2026): the HA list it keeps in step,
	// the quick button's item, the repeat window, "not had in ages", the
	// next-meal cut-offs and the weekend breakfast scrounge.
	if (request.method === "GET" && url.pathname === "/api/fusebox/kitchen") {
		try {
			return Response.json({ ok: true, settings: await readPref("kitchen.settings") }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/kitchen/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateKitchenSettings(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("kitchen.settings", valid.settings);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	return null;
}
