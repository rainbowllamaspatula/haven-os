/**
 * The Workshop's parent blocks (workshop-blocks.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadWorkshopBlocks } from "../config";
import { getBlockTiles } from "../workshop-blocks";
import type { Cors, HouseRequest } from "./door";

export async function handleWorkshopBlocks(
	request: HouseRequest,
	url: URL,
	env: Env,
	_supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── GET /api/workshop/blocks — the generic parent blocks' definitions ──
	// What the room needs to draw the tool bar: name, icon, and each source's
	// accent (so tiles know their colour). Loaded fresh per call — add a block
	// in the Fuse Box, get a card here on the next Workshop open, no deploy.
	if (request.method === "GET" && url.pathname === "/api/workshop/blocks") {
		try {
			const blocks = await loadWorkshopBlocks(env);
			return Response.json(
				{
					ok: true,
					blocks: blocks.map((b) => ({
						name: b.name,
						icon: b.icon,
						accents: Object.fromEntries(b.sources.map((s) => [s.data_source_id, s.accent])),
					})),
				},
				{ headers: CORS },
			);
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	// ── GET /api/workshop/block?name= — one generic block's merged tiles ───
	// Every source queried, tiles tagged by source, one list sorted by the
	// block's chosen property (server-side). ~60s cache + last-good inside
	// getBlockTiles — a block never blanks. Read-only, like the whole tier.
	if (request.method === "GET" && url.pathname === "/api/workshop/block") {
		const name = url.searchParams.get("name")?.trim() ?? "";
		if (!name) {
			return Response.json({ ok: false, error: "Missing name." }, { status: 400, headers: CORS });
		}
		try {
			const blocks = await loadWorkshopBlocks(env);
			const block = blocks.find((b) => b.name.toLowerCase() === name.toLowerCase());
			if (!block) {
				return Response.json(
					{ ok: false, error: `No block called "${name}".` },
					{ status: 404, headers: CORS },
				);
			}
			const tiles = await getBlockTiles(env, block);
			return Response.json({ ok: true, tiles }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
