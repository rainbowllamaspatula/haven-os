/**
 * The Fuse Box's References circuit: the Gallery's reference pictures (fusebox-references.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { listReferences, upsertReference, updateReference, deleteReference } from "../../fusebox-references";
import type { Cors, HouseRequest } from "../door";

export async function handleReferencesCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── The References circuit (Phase 5) — the Gallery's reference bank,
	// with the 10 MiB getimg cap enforced at the upload door. ────────────
	if (request.method === "GET" && url.pathname === "/api/fusebox/references") {
		const listed = await listReferences(fuseboxDb);
		return listed.ok
			? Response.json({ ok: true, references: listed.references }, { headers: CORS })
			: Response.json({ ok: false, error: listed.error }, { status: 500, headers: CORS });
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/references") {
		// Multipart: text fields + optional image (required for a new slug).
		let form: FormData;
		try {
			form = await request.formData();
		} catch {
			return Response.json(
				{ ok: false, error: "Body must be multipart form data." },
				{ status: 400, headers: CORS },
			);
		}
		const file = form.get("image");
		const image =
			file instanceof File && file.size > 0
				? { bytes: await file.arrayBuffer(), size: file.size, type: file.type }
				: null;
		const saved = await upsertReference(
			env.GALLERY,
			fuseboxDb,
			{
				slug: form.get("slug"),
				kind: form.get("kind"),
				display_name: form.get("display_name"),
				description: form.get("description"),
				active: form.get("active"),
			},
			image,
		);
		return saved.ok
			? Response.json(
					{ ok: true, created: saved.created, storage_path: saved.storage_path },
					{ headers: CORS },
				)
			: Response.json({ ok: false, error: saved.error }, { status: 400, headers: CORS });
	}

	const refMatch = url.pathname.match(/^\/api\/fusebox\/references\/([0-9a-f-]{36})\/(save|delete)$/);
	if (request.method === "POST" && refMatch?.[2] === "save") {
		let body: Record<string, unknown>;
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const updated = await updateReference(fuseboxDb, refMatch[1], body);
		return updated.ok
			? Response.json({ ok: true }, { headers: CORS })
			: Response.json({ ok: false, error: updated.error }, { status: 400, headers: CORS });
	}

	if (request.method === "POST" && refMatch?.[2] === "delete") {
		const deleted = await deleteReference(env.GALLERY, fuseboxDb, refMatch[1]);
		return deleted.ok
			? Response.json({ ok: true }, { headers: CORS })
			: Response.json({ ok: false, error: deleted.error }, { status: 400, headers: CORS });
	}

	return null;
}
