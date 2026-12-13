/**
 * The Fuse Box's two Hearth circuits: the registry (goodnight, vacuums, speakers) and the
 * house (which devices show, and under what names).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateHearthRegistry, validateVacuumRoster, validateAudioRoster } from "../../config";
import { getHomeCached, bustHomeCache, readHaStates, validateArea } from "../../home";
import {
	EMPTY_HOUSE,
	actionOrder,
	buildInventory,
	readAreaMap,
	roomOrder,
	validateHearthHouse,
} from "../../hearth-house";
import type { Cors, HouseRequest } from "../door";
import { prefs } from "./prefs";

export async function handleHearthCircuits(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	const { readPref, writePref } = prefs(fuseboxDb);

	if (request.method === "GET" && url.pathname === "/api/fusebox/hearth") {
		try {
			return Response.json({ ok: true, registry: await readPref("hearth.registry") }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/hearth/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateHearthRegistry(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("hearth.registry", valid.registry);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "GET" && url.pathname === "/api/fusebox/hearth/available") {
		// The fetch-from-HA helper: what THIS house actually exposes, from
		// the same live read the Hearth renders — never a second HA client.
		// Vacuums and speaker→area ride the same read; the rail exposes
		// no vacuum→areas structure (verified 18 Jul), so vacuum areas
		// are typed + checked via /validate-area below.
		try {
			const home = await getHomeCached(env);
			return Response.json(
				{
					ok: true,
					lights: home.lights.map((l) => ({ name: l.name, area: l.area })),
					media: home.media.map((m) => ({ name: m.name, area: m.area })),
					vacuums: home.vacuums.map((v) => ({ name: v.name })),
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

	// ── The Hearth house (HA overhaul phase 1, 7 Nov 2026): every HA entity
	// by room with its show/hide and nickname, plus the room order. GET
	// reads HA fresh (states + areas, skipping the hour's cache) so a
	// device just added or moved lands in the right place; PUT stores
	// Elle's overrides only and busts the room's read.
	if (request.method === "GET" && url.pathname === "/api/fusebox/hearth/house") {
		try {
			const [states, areas, saved] = await Promise.all([
				readHaStates(env),
				readAreaMap(env, true),
				readPref("hearth.house"),
			]);
			const valid = saved === null ? null : validateHearthHouse(saved);
			const house = valid?.ok ? valid.house : EMPTY_HOUSE;
			return Response.json(
				{
					ok: true,
					rooms: roomOrder(areas.areas, house.rooms),
					entities: buildInventory(states, areas, house),
					// Phase 4: every scene and script, in the chips' order.
					actions: actionOrder(
						states.map((st) => st.entity_id).filter((id) => /^(scene|script)\./.test(id)),
						house.actions ?? [],
					),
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

	if (request.method === "POST" && url.pathname === "/api/fusebox/hearth/house/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateHearthHouse(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("hearth.house", valid.house);
			bustHomeCache();
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── The Hearth Registry extension: vacuum + audio rosters (18 Jul) ──
	if (request.method === "GET" && url.pathname === "/api/fusebox/hearth/vacuums") {
		try {
			return Response.json({ ok: true, vacuums: await readPref("hearth.vacuums") }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/hearth/vacuums/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateVacuumRoster(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("hearth.vacuums", valid.vacuums);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "GET" && url.pathname === "/api/fusebox/hearth/audio") {
		try {
			return Response.json({ ok: true, audio: await readPref("hearth.audio") }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/hearth/audio/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateAudioRoster(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("hearth.audio", valid.audio);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	// The typed-area check: rides the rail's one side-effect-free area
	// probe (GetLiveContext filter). 200 with valid:false is a REAL "no
	// such area"; a rail failure is a 502 — "couldn't check" must never
	// read as "invalid".
	if (request.method === "POST" && url.pathname === "/api/fusebox/hearth/validate-area") {
		let body: { area?: string };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const area = typeof body.area === "string" ? body.area.trim() : "";
		if (!area) {
			return Response.json({ ok: false, error: "Missing area." }, { status: 400, headers: CORS });
		}
		try {
			const check = await validateArea(env, area);
			return Response.json({ ok: true, ...check }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
