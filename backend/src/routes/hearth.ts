/**
 * The Hearth's door: the house's state, and the switches (home.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadVacuumRoster, loadAudioRoster, SettingMissing, whenMissing } from "../config";
import {
	getHomeCached,
	setLight,
	lightOnOff,
	actionById,
	everythingOff,
	goodnight,
	HomeActionError,
	shownName,
	vacuumAction,
	mediaAction,
	lightById,
	mediaById,
	vacuumById,
	plugById,
	sensorHistory,
} from "../home";
import type { Cors, HouseRequest } from "./door";

export async function handleHearth(
	request: HouseRequest,
	url: URL,
	env: Env,
	_supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ══ The Hearth — house state (HA REST) + controls (home.ts) ══
	// Read: GET /api/home, normalised for the tiles, ~30s cache + last-good.
	// Writes: each an explicit Elle-initiated action from the panel; a failure
	// returns { ok:false } cleanly — the panel shows truth on its next read,
	// never a fake success. Network-only like every /api/* (SW rules).

	if (request.method === "GET" && url.pathname === "/api/home") {
		try {
			// The device rosters ride the same read the panel already polls —
			// loaded fresh here (outside getHomeCached's 30s window) so a
			// roster edit reshapes the room on the very next poll. The
			// quick-action chips (phase 4) are HA's own scenes and scripts,
			// inside home.actions. A new house has saved neither roster: the
			// room opens all the same, with what Home Assistant shows.
			const [home, vacuums, audio] = await Promise.all([
				getHomeCached(env),
				loadVacuumRoster(env).catch(whenMissing([])),
				loadAudioRoster(env).catch(whenMissing({ everywhere: null, areas: [] })),
			]);
			return Response.json(
				{ ok: true, home, rosters: { vacuums, audio } },
				{ headers: CORS },
			);
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// POST /api/home/light — { id, on } to toggle, { id, brightness } to dim
	// (phase 2: by entity id through the allowlist). { name, … } still works
	// for a panel cached from before the deploy.
	if (request.method === "POST" && url.pathname === "/api/home/light") {
		let body: { id?: string; name?: string; on?: boolean; brightness?: number };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id === "string" && body.id) {
			try {
				await lightById(env, body.id, { on: body.on, brightness: body.brightness });
				return Response.json({ ok: true }, { headers: CORS });
			} catch (err) {
				return Response.json({ ok: false, error: (err as Error).message }, { status: 502, headers: CORS });
			}
		}
		if (!body.name) {
			return Response.json({ ok: false, error: "Missing id." }, { status: 400, headers: CORS });
		}
		try {
			const refused = await shownName(env, "light", body.name);
			if (refused) return Response.json({ ok: false, error: refused }, { status: 403, headers: CORS });
			if (typeof body.brightness === "number") await setLight(env, body.name, body.brightness);
			else if (typeof body.on === "boolean") await lightOnOff(env, body.name, body.on);
			else {
				return Response.json(
					{ ok: false, error: "Need on (boolean) or brightness (0–100)." },
					{ status: 400, headers: CORS },
				);
			}
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// POST /api/home/plug — { id, on } (phase 3): a plug's toggle. Only a
	// shown TAP_PLUGS plug passes the allowlist; any other is refused.
	if (request.method === "POST" && url.pathname === "/api/home/plug") {
		let body: { id?: string; on?: boolean };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id !== "string" || !body.id || typeof body.on !== "boolean") {
			return Response.json({ ok: false, error: "Need id and on (true or false)." }, { status: 400, headers: CORS });
		}
		try {
			await plugById(env, body.id, body.on);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 502, headers: CORS });
		}
	}

	// GET /api/home/history?id=sensor.x — a shown thermometer's last 24h
	// (temperature + humidity) for the tile's sparkline. Read only, on tap.
	if (request.method === "GET" && url.pathname === "/api/home/history") {
		const id = url.searchParams.get("id") ?? "";
		if (!/^sensor\.[a-z0-9_]+$/.test(id)) {
			return Response.json({ ok: false, error: "Need a sensor id." }, { status: 400, headers: CORS });
		}
		try {
			return Response.json({ ok: true, history: await sensorHistory(env, id) }, { headers: CORS });
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 502, headers: CORS });
		}
	}

	// POST /api/home/action — { id } (phase 4): run one of HA's own scenes or
	// scripts that Elle shows as a chip. scene.turn_on / script.turn_on by id
	// through the allowlist; an unticked one is refused.
	if (request.method === "POST" && url.pathname === "/api/home/action") {
		let body: { id?: string };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id !== "string" || !body.id) {
			return Response.json({ ok: false, error: "Missing id." }, { status: 400, headers: CORS });
		}
		try {
			await actionById(env, body.id);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// POST /api/home/vacuum — { action: clean|dock|clean_area, area?, name? }.
	// name targets one vacuum when the roster holds several; optional so the
	// one-vacuum house keeps its exact old behavior.
	if (request.method === "POST" && url.pathname === "/api/home/vacuum") {
		let body: { id?: string; action?: string; area?: string; name?: string };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		try {
			// Phase 2: by entity id ({ id, action, area? }).
			if (typeof body.id === "string" && body.id) {
				await vacuumById(env, body.id, body.action ?? "", body.area);
				return Response.json({ ok: true }, { headers: CORS });
			}
			const refused = await shownName(env, "vacuum", body.name ?? null);
			if (refused) return Response.json({ ok: false, error: refused }, { status: 403, headers: CORS });
			await vacuumAction(env, body.action ?? "", body.area, body.name);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// POST /api/home/media — { name, action: pause|play|next|previous|volume, level? }.
	if (request.method === "POST" && url.pathname === "/api/home/media") {
		let body: { id?: string; name?: string; action?: string; level?: number };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		// Phase 2: by entity id ({ id, action, level? }).
		if (typeof body.id === "string" && body.id) {
			try {
				await mediaById(env, body.id, body.action ?? "", body.level);
				return Response.json({ ok: true }, { headers: CORS });
			} catch (err) {
				return Response.json({ ok: false, error: (err as Error).message }, { status: 502, headers: CORS });
			}
		}
		if (!body.name) {
			return Response.json({ ok: false, error: "Missing id." }, { status: 400, headers: CORS });
		}
		try {
			const refused = await shownName(env, "media", body.name);
			if (refused) return Response.json({ ok: false, error: refused }, { status: 403, headers: CORS });
			await mediaAction(env, body.name, body.action ?? "", body.level);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// POST /api/home/all-off — Everything off (the panel's two-tap confirms):
	// shown lights off, shown playing media paused, per entity — never plugs.
	if (request.method === "POST" && url.pathname === "/api/home/all-off") {
		try {
			await everythingOff(env);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// POST /api/home/goodnight — the path-to-bed light on dim, then every
	// other shown light off and media paused. `partial` tells the panel
	// the house was already touched when it stopped (path light on, rest
	// still as it was), so it never says "unchanged" over a changed house.
	// `unset`: nobody has picked its light yet, as in a new house.
	if (request.method === "POST" && url.pathname === "/api/home/goodnight") {
		try {
			await goodnight(env);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message, partial: err instanceof HomeActionError && err.partial, ...(err instanceof SettingMissing ? { unset: true } : {}) },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
