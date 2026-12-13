/**
 * The Fuse Box's Memories circuit (fusebox-memories.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	listMemories,
	spineStats,
	createMemory,
	updateMemory,
	deleteMemory,
	importMemories,
	embedMissing,
} from "../../fusebox-memories";
import type { Cors, HouseRequest } from "../door";

export async function handleMemoriesCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── The Memories circuit (Phase 4) — the curation surface, with the
	// embedding integrity rule enforced in fusebox-memories.ts. ──────────
	if (request.method === "GET" && url.pathname === "/api/fusebox/memories") {
		const p = url.searchParams;
		const [listed, spine] = await Promise.all([
			listMemories(fuseboxDb, {
				type: p.get("type") ?? undefined,
				category: p.get("category") ?? undefined,
				core: (p.get("core") as "core" | "non" | null) ?? undefined,
				active: (p.get("active") as "active" | "archived" | "all" | null) ?? undefined,
				q: p.get("q") ?? undefined,
			}),
			spineStats(fuseboxDb),
		]);
		return listed.ok
			? Response.json(
					{ ok: true, memories: listed.memories, missing_embeddings: listed.missing_embeddings, spine },
					{ headers: CORS },
				)
			: Response.json({ ok: false, error: listed.error }, { status: 500, headers: CORS });
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/memories") {
		let body: Record<string, unknown>;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const created = await createMemory(env, fuseboxDb, body);
		return created.ok
			? Response.json({ ok: true, id: created.id }, { headers: CORS })
			: Response.json({ ok: false, error: created.error }, { status: 400, headers: CORS });
	}

	const memMatch = url.pathname.match(/^\/api\/fusebox\/memories\/([0-9a-f-]{36})\/(save|delete)$/);
	if (request.method === "POST" && memMatch?.[2] === "save") {
		let body: Record<string, unknown>;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const updated = await updateMemory(env, fuseboxDb, memMatch[1], body);
		return updated.ok
			? Response.json({ ok: true, reembedded: updated.reembedded }, { headers: CORS })
			: Response.json({ ok: false, error: updated.error }, { status: 400, headers: CORS });
	}

	if (request.method === "POST" && memMatch?.[2] === "delete") {
		const deleted = await deleteMemory(fuseboxDb, memMatch[1]);
		return deleted.ok
			? Response.json({ ok: true }, { headers: CORS })
			: Response.json({ ok: false, error: deleted.error }, { status: 500, headers: CORS });
	}

	// Give every memory without an embedding one (audit 3.13). POST: it
	// writes, and it is safe to press twice — a row that already has a
	// vector is never touched.
	if (request.method === "POST" && url.pathname === "/api/fusebox/memories/embed-missing") {
		const done = await embedMissing(env, fuseboxDb);
		return done.ok
			? Response.json({ ok: true, ...done.report }, { headers: CORS })
			: Response.json({ ok: false, error: done.error }, { status: 500, headers: CORS });
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/memories/import") {
		let body: { rows?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const imported = await importMemories(env, fuseboxDb, body.rows);
		return imported.ok
			? Response.json({ ok: true, ...imported.report }, { headers: CORS })
			: Response.json({ ok: false, error: imported.error }, { status: 400, headers: CORS });
	}

	return null;
}
