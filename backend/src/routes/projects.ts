/**
 * The Workshop's Projects: a live, read-only list from the owner's Notion.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getProjects } from "../notion-projects";
import type { Cors, HouseRequest } from "./door";

export async function handleProjects(request: HouseRequest, url: URL, env: Env, _supabase: SupabaseClient, CORS: Cors): Promise<Response | null> {
	if (request.method === "GET" && url.pathname === "/api/projects") {
		try {
			const projects = await getProjects(env);
			return Response.json({ ok: true, projects }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
