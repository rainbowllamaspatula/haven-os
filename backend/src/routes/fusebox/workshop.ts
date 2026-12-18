/**
 * The Fuse Box's Workshop circuit: the Notion mappings and the parent blocks.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "../../http";
import { validateWorkshopMappings, validateWorkshopBlocks } from "../../config";
import { getSecret } from "../../secrets";
import { getDataSourceSchema } from "../../workshop-blocks";
import type { Cors, HouseRequest } from "../door";
import { prefs } from "./prefs";

export async function handleWorkshopCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	const { readPref, writePref } = prefs(fuseboxDb);

	if (request.method === "GET" && url.pathname === "/api/fusebox/workshop") {
		try {
			// A house that has never saved any starts with none, not "nothing" (Bug Catcher: blocks not mapping).
			return Response.json({ ok: true, mappings: (await readPref("workshop.mappings")) ?? {} }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/workshop/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateWorkshopMappings(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("workshop.mappings", valid.mappings);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "GET" && url.pathname === "/api/fusebox/workshop/databases") {
		// The picker: data sources the Notion token can actually see, so
		// mappings are chosen from reality rather than typed from memory.
		try {
			const notionToken = await getSecret(env, "NOTION_TOKEN");
			const res = await fetchWithTimeout(
				"https://api.notion.com/v1/search",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${notionToken}`,
						"Notion-Version": env.NOTION_VERSION,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						filter: { property: "object", value: "data_source" },
						page_size: 50,
					}),
				},
				{ service: "notion" },
			);
			if (!res.ok) {
				return Response.json(
					{ ok: false, error: `Notion search answered ${res.status}.` },
					{ status: 502, headers: CORS },
				);
			}
			const data = (await res.json()) as {
				results?: Array<{
					id: string;
					title?: Array<{ plain_text?: string }>;
				}>;
			};
			return Response.json(
				{
					ok: true,
					databases: (data.results ?? []).map((d) => ({
						id: d.id,
						title: (d.title ?? []).map((t) => t.plain_text ?? "").join("").trim() || "(untitled)",
					})),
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

	// ── Generic parent blocks (18 Jul brief) — the composable tier ──
	if (request.method === "GET" && url.pathname === "/api/fusebox/workshop/blocks") {
		try {
			return Response.json({ ok: true, blocks: (await readPref("workshop.blocks")) ?? [] }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/workshop/blocks/save") {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const valid = validateWorkshopBlocks(body);
		if (!valid.ok) {
			return Response.json({ ok: false, error: valid.error }, { status: 400, headers: CORS });
		}
		try {
			await writePref("workshop.blocks", valid.blocks);
			return Response.json({ ok: true }, { headers: CORS });
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 500, headers: CORS },
			);
		}
	}

	// The builder's per-source property list: what THIS data source
	// actually has, so properties are ticked from reality, never typed.
	if (request.method === "GET" && url.pathname === "/api/fusebox/workshop/schema") {
		const id = url.searchParams.get("id")?.trim() ?? "";
		if (!id) {
			return Response.json({ ok: false, error: "Missing id." }, { status: 400, headers: CORS });
		}
		try {
			return Response.json(
				{ ok: true, properties: await getDataSourceSchema(env, id) },
				{ headers: CORS },
			);
		} catch (e) {
			return Response.json(
				{ ok: false, error: e instanceof Error ? e.message : String(e) },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
