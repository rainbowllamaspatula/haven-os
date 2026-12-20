/**
 * What the app asks about the house itself: the theme it wears, the syncs' health, who lives
 * here, which keys it holds, and the rooms.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { brainOf } from "../brain/choice";
import { decorCss, loadActiveDecor } from "../decor";
import { keyCapabilities } from "../key-health";
import { loadIdentityProfile } from "../identity";
import { landingRoom } from "../landing";
import { withBlipsForgiven } from "../sync-runs";
import { HOUSE, hiddenRows } from "../rooms";
import { vouchedFor } from "../room-code";
import { OTHER_BRAINS } from "../this-house";
import { met } from "../../../shared/room-facts";
import type { Cors, HouseRequest } from "./door";

/** Is the key in, and passed, for whoever this house thinks with? A choice that's gone wrong is a no. */
async function canThink(env: Env, supabase: SupabaseClient, caps: Record<string, boolean>): Promise<boolean> {
	if (!OTHER_BRAINS) return caps.ANTHROPIC_API_KEY;
	const brain = await brainOf(env, supabase).catch(() => null);
	return !!brain && !!caps[{ anthropic: "ANTHROPIC_API_KEY", openrouter: "OPENROUTER_API_KEY", other: "BRAIN_API_KEY" }[brain.service]];
}

export async function handleHouse(
	request: HouseRequest,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── GET /api/decor/active — the theme the house wears right now. The
	// runtime fetches this on load, applies it, and keeps a last-good copy in
	// localStorage so an offline cold start paints correctly. css is null
	// when no theme is active — the client clears its copy and the compiled
	// neutral default shows through. Session-gated like every /api route. ───
	if (request.method === "GET" && url.pathname === "/api/decor/active") {
		try {
			const active = await loadActiveDecor(env);
			return Response.json(
				{
					ok: true,
					active: active ? { id: active.id, name: active.name } : null,
					css: active ? decorCss(active.tokens) : null,
				},
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── GET /api/sync-health — cron-worker health for the drawer-footer line ──
	if (request.method === "GET" && url.pathname === "/api/sync-health") {
		const { data, error } = await supabase
			.from("sync_health")
			.select("worker, ran_at, ok, error, items, last_ok_at")
			.order("worker");
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		const health = await withBlipsForgiven(supabase, (data ?? []) as { worker: string; ok: boolean; error: string | null }[]);
		return Response.json({ ok: true, health }, { headers: CORS });
	}

	// ── GET /api/identity — the names every surface resolves through (Haven
	// fork): house, companion, user, timezone. Session-gated like the rooms;
	// the panel's editable half lives behind the side gate. ────────────────
	if (request.method === "GET" && url.pathname === "/api/identity") {
		try {
			const profile = await loadIdentityProfile(env, supabase);
			return Response.json({ ok: true, identity: profile }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── GET /api/readiness — which capabilities this install holds, for the
	// rooms' honest empty states. Tested-and-passed flags AND store presence
	// (F7: existence alone lit every room on a store full of "UNSET"; only a
	// recorded real-API pass reflects reality). Never a billable call — the
	// flags were earned by the wizard's and the circuit's own tests. ───────
	if (request.method === "GET" && url.pathname === "/api/readiness") {
		try {
			const [caps, prefs, vouched] = await Promise.all([
				keyCapabilities(env, supabase),
				supabase
					.from("preferences")
					.select("key")
					.in("key", ["hearth.registry", "hearth.vacuums", "hearth.audio", "workshop.mappings", ...HOUSE.flatMap((r) => r.facts.settings ?? [])]),
				vouchedFor(HOUSE, supabase),
			]);
			// Checked: a failed read used to answer ok with every room "not set
			// up". Now it fails, and the app keeps what it already knew.
			if (prefs.error) throw new Error(`Couldn't read the house settings: ${prefs.error.message}`);
			const have = new Set((prefs.data ?? []).map((r) => r.key));
			const has = { ...caps, ...vouched };
			return Response.json(
				{
					ok: true,
					readiness: {
						// Whether he can think at all. The name is from when only Anthropic could do it.
						anthropic: await canThink(env, supabase, caps),
						elevenlabs: caps.ELEVENLABS_API_KEY,
						notion: caps.NOTION_TOKEN,
						openrouter: caps.OPENROUTER_API_KEY,
						// Each room's, from the manifest (shared/rooms.ts): the keys it needs have
						// passed their test, or it can vouch for itself, and its settings are there.
						...Object.fromEntries(
							HOUSE.flatMap(({ facts }) => (facts.ready ? [[facts.ready, met(facts.needs, has) && (facts.settings ?? []).every((s) => have.has(s))]] : [])),
						),
						hearth_rosters: have.has("hearth.registry"),
						workshop_mappings: have.has("workshop.mappings"),
					},
				},
				{ headers: CORS },
			);
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── GET /api/rooms — the room catalogue, in display order ──────────────
	// It also says where the house opens (landing_room, 17 Oct 2026), so the
	// app knows its first room from the same boot read. landingRoom() never
	// fails: anything off falls back to the Front Room.
	if (request.method === "GET" && url.pathname === "/api/rooms") {
		const { data, error } = await supabase
			.from("rooms")
			.select("*")
			.order("sort_order");

		if (error) {
			return Response.json(
				{ ok: false, error: error.message },
				{ status: 500, headers: CORS },
			);
		}

		// A room behind a flag has a live row from its migration, but stays out
		// of the catalogue until the flag is on. So does a room that's off.
		const hidden = await hiddenRows(supabase);
		const rooms = ((data ?? []) as { name: string; status: string }[]).filter((r) => !hidden.has(r.name));
		const live = rooms.filter((r) => r.status === "live").map((r) => r.name);
		const landing = await landingRoom(supabase, live);
		return Response.json({ ok: true, rooms, landing_room: landing }, { headers: CORS });
	}

	return null;
}
