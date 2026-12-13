/**
 * The Gallery's door (gallery.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	startGeneration,
	storeOneoffReference,
	retryGeneration,
	deleteImage,
	loadActiveReferences,
	buildImageUpdate,
	DEFAULT_MODEL_ID,
	loadGalleryModels,
	IMAGE_ORIGINS,
	type ImageEdit,
	type ImageRow,
} from "../gallery";
import type { Cors, DoorExtras, HouseRequest } from "./door";

export async function handleGallery(
	request: HouseRequest,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
	{ ctx }: DoorExtras,
): Promise<Response | null> {
	// ══ The Gallery ═════════════════════════════════════════════════════════
	// Elle's door onto the one image pipeline (gallery.ts). Verbatim is the
	// default and the fence: her typed prompt reaches getimg word-for-word
	// unless she pressed Polish. All behind the session gate like every
	// /api/* route; the other two doors are the generate_image tool and /mcp.

	// ── POST /api/gallery/generate — start a generation (202 + pending row) ──
	if (request.method === "POST" && url.pathname === "/api/gallery/generate") {
		let body: {
			id?: unknown;
			prompt?: unknown;
			path?: unknown;
			model?: unknown;
			aspect_ratio?: unknown;
			resolution?: unknown;
			reference_slugs?: unknown;
			oneoff_reference?: unknown;
		};
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		// Body shape first (Thu's ordering) — a non-string prompt must be a 400,
		// not a crash; everything deeper is startGeneration's validation chain.
		if (typeof body.id !== "string" || typeof body.prompt !== "string") {
			return Response.json({ ok: false, error: "id and prompt must be strings." }, { status: 400, headers: CORS });
		}
		if (body.reference_slugs !== undefined && !Array.isArray(body.reference_slugs)) {
			return Response.json({ ok: false, error: "reference_slugs must be an array." }, { status: 400, headers: CORS });
		}
		// The one-off: { path } from POST /api/gallery/oneoff (or carried over
		// from an earlier row by Use prompt). startGeneration checks the key.
		const oneoffRaw = body.oneoff_reference as { path?: unknown; note?: unknown } | null | undefined;
		if (oneoffRaw != null && (typeof oneoffRaw !== "object" || typeof oneoffRaw.path !== "string")) {
			return Response.json({ ok: false, error: "oneoff_reference must be { path }." }, { status: 400, headers: CORS });
		}
		const result = await startGeneration(
			env,
			supabase,
			{
				id: body.id,
				prompt: body.prompt,
				path: body.path === "authored" ? "authored" : "verbatim",
				source: "elle",
				model: typeof body.model === "string" ? body.model : DEFAULT_MODEL_ID,
				...(typeof body.aspect_ratio === "string" ? { aspect_ratio: body.aspect_ratio } : {}),
				...(typeof body.resolution === "string" ? { resolution: body.resolution } : {}),
				reference_slugs: (body.reference_slugs ?? []).filter(
					(s): s is string => typeof s === "string",
				),
				...(oneoffRaw
					? {
							oneoff_reference: {
								path: oneoffRaw.path as string,
								note: typeof oneoffRaw.note === "string" ? oneoffRaw.note : null,
							},
						}
					: {}),
			},
			(p) => ctx.waitUntil(p),
		);
		if (result.kind === "rejected") {
			return Response.json({ ok: false, error: result.error }, { status: result.status, headers: CORS });
		}
		return Response.json(
			{ ok: true, image: result.row },
			{ status: result.kind === "accepted" ? 202 : 200, headers: CORS },
		);
	}

	// ── POST /api/gallery/oneoff — upload a one-off reference image ─────────
	// Multipart, field "image". The client downscales first; the server still
	// enforces type and getimg's 10 MB reference cap. Answers the oneoff/ key
	// the next generate carries. Nothing joins the canon reference set.
	if (request.method === "POST" && url.pathname === "/api/gallery/oneoff") {
		let form: FormData;
		try {
			form = await request.formData();
		} catch {
			return Response.json({ ok: false, error: "Body must be multipart form data." }, { status: 400, headers: CORS });
		}
		const file = form.get("image");
		if (!(file instanceof File)) {
			return Response.json({ ok: false, error: "No image attached." }, { status: 400, headers: CORS });
		}
		try {
			const stored = await storeOneoffReference(env, await file.arrayBuffer(), file.type, "gallery");
			if (!stored.ok) {
				return Response.json({ ok: false, error: stored.error }, { status: 400, headers: CORS });
			}
			return Response.json({ ok: true, path: stored.path }, { headers: CORS });
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 500, headers: CORS });
		}
	}

	// ── GET /api/gallery/images — the grid, the poll, and the toolbar ───────
	// ?ids=a,b,c   → exactly those rows (the 2.5s pending poll)
	// ?since=ISO   → rows created after the stamp (cheap catch-up)
	// otherwise    → a page (?limit=, ?offset=), shaped by the toolbar:
	//   ?q=          search over both prompts (raw + rendered)
	//   ?source= ?model= ?aspect_ratio= ?favourite=true ?ref=slug
	//   ?sort=created_at|cost|resolution  ?dir=asc|desc
	// Search/sort/filter are SERVER-side by design — Thu's own known
	// limitation was client-side filtering over loaded rows (anything past
	// the first page invisible to it); we inherit the lesson, not the bug.
	if (request.method === "GET" && url.pathname === "/api/gallery/images") {
		const ids = (url.searchParams.get("ids") ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		const since = url.searchParams.get("since");
		const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 200);
		const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);

		const SORTS: Record<string, string> = {
			// "Date" means when it was MADE: imports sit in their real place
			// in time (sort_at = coalesce(original_created_at, created_at)).
			created_at: "sort_at",
			cost: "cost",
			resolution: "resolution", // '1K' < '2K' < '4K' — text order IS size order
		};
		// The unnamed default is the Date sort too — when an image was MADE.
		// (Falling back to the raw created_at column put every import, all
		// written tonight, above the whole Gallery on the first full run.)
		const sort = SORTS[url.searchParams.get("sort") ?? ""] ?? "sort_at";
		const ascending = url.searchParams.get("dir") === "asc";

		let query = supabase
			.from("images")
			.select("*")
			.order(sort, { ascending, nullsFirst: false })
			// Stable tiebreak so pagination never straddles equal values.
			.order("id", { ascending: true });
		if (ids.length) {
			query = query.in("id", ids.slice(0, 50));
		} else if (since) {
			query = query.gt("created_at", since);
		} else {
			const q = (url.searchParams.get("q") ?? "").trim();
			if (q) {
				// .or() syntax reserves commas and parens — swap them for
				// spaces rather than dropping the search on the floor.
				const safe = q.replace(/[,()]/g, " ").trim();
				if (safe) {
					query = query.or(
						`prompt_raw.ilike.%${safe}%,prompt_rendered.ilike.%${safe}%,title.ilike.%${safe}%`,
					);
				}
			}
			const source = url.searchParams.get("source");
			if (source && ["elle", "vosjay", "chatjay", "import"].includes(source)) {
				query = query.eq("source", source);
			}
			// Phase 2 chips, combinable with everything above: where it was
			// made, and who's in it (?subject= repeats; every one must match).
			const origin = url.searchParams.get("origin");
			if (origin && (IMAGE_ORIGINS as readonly string[]).includes(origin)) {
				query = query.eq("origin", origin);
			}
			const subjects = url.searchParams
				.getAll("subject")
				.map((s) => s.trim().toLowerCase())
				.filter((s) => /^[a-z0-9-]{1,40}$/.test(s));
			if (subjects.length) query = query.contains("subjects", subjects);
			const model = url.searchParams.get("model");
			if (model) query = query.eq("model", model);
			const ratio = url.searchParams.get("aspect_ratio");
			if (ratio) query = query.eq("aspect_ratio", ratio);
			if (url.searchParams.get("favourite") === "true") query = query.eq("favourite", true);
			const ref = url.searchParams.get("ref");
			// jsonb containment: PostgREST wants the value as a JSON string
			// (a raw array arg arrives as malformed JSON — found in preview).
			if (ref) query = query.contains("reference_images", JSON.stringify([{ slug: ref }]));
			query = query.range(offset, offset + limit - 1);
		}
		const { data, error } = await query;
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true, images: data }, { headers: CORS });
	}

	// ── GET /api/gallery/references — the picker's chips ────────────────────
	if (request.method === "GET" && url.pathname === "/api/gallery/references") {
		try {
			const [refs, models] = await Promise.all([loadActiveReferences(supabase), loadGalleryModels(supabase)]);
			return Response.json(
				{
					ok: true,
					references: refs.map(({ slug, kind, display_name }) => ({ slug, kind, display_name })),
					models,
				},
				{ headers: CORS },
			);
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 500, headers: CORS });
		}
	}

	// ── GET /api/gallery/file/{images|thumbs|refs|oneoff}/{name} — serve from R2 ──
	// The ONLY way gallery bytes leave the bucket for a browser (it has no
	// public access; getimg's reference fetches use presigned URLs instead).
	// Objects are immutable per key, so private caching is safe — a scroll
	// through the grid refetches nothing.
	{
		const fileMatch = /^\/api\/gallery\/file\/((?:images|thumbs|refs|oneoff)\/[A-Za-z0-9._-]{1,80})$/.exec(
			url.pathname,
		);
		if (request.method === "GET" && fileMatch) {
			const obj = await env.GALLERY.get(fileMatch[1]);
			if (!obj) {
				return Response.json({ ok: false, error: "No such object." }, { status: 404, headers: CORS });
			}
			return new Response(obj.body, {
				headers: {
					...CORS,
					"Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
					"Content-Length": String(obj.size),
					"Cache-Control": "private, max-age=31536000, immutable",
				},
			});
		}
	}

	// ── POST /api/gallery/favourite — toggle the heart ──────────────────────
	if (request.method === "POST" && url.pathname === "/api/gallery/favourite") {
		let body: { id?: unknown; favourite?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id !== "string" || typeof body.favourite !== "boolean") {
			return Response.json({ ok: false, error: "id (string) and favourite (boolean) required." }, { status: 400, headers: CORS });
		}
		const { error } = await supabase
			.from("images")
			.update({ favourite: body.favourite })
			.eq("id", body.id);
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true }, { headers: CORS });
	}

	// ── POST /api/gallery/update — fill in what an import arrived without ──
	// Title, prompt author, subjects, tags on any row; prompt_raw on imports
	// only (buildImageUpdate owns the rules). POST like its siblings —
	// favourite/retry/delete — since there is no per-image resource route.
	if (request.method === "POST" && url.pathname === "/api/gallery/update") {
		let body: ImageEdit & { id?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id !== "string") {
			return Response.json({ ok: false, error: "id must be a string." }, { status: 400, headers: CORS });
		}
		const { data: row, error: rowErr } = await supabase
			.from("images")
			.select("id, source")
			.eq("id", body.id)
			.maybeSingle();
		if (rowErr) {
			return Response.json({ ok: false, error: rowErr.message }, { status: 500, headers: CORS });
		}
		if (!row) {
			return Response.json({ ok: false, error: "no such image" }, { status: 404, headers: CORS });
		}
		let characterSlugs: string[] = [];
		if (body.subjects !== undefined) {
			try {
				characterSlugs = (await loadActiveReferences(supabase))
					.filter((r) => r.kind === "character")
					.map((r) => r.slug);
			} catch (err) {
				return Response.json({ ok: false, error: (err as Error).message }, { status: 500, headers: CORS });
			}
		}
		const built = buildImageUpdate(body, row as Pick<ImageRow, "source">, characterSlugs);
		if (!built.ok) {
			return Response.json({ ok: false, error: built.error }, { status: 400, headers: CORS });
		}
		const { data: updated, error } = await supabase
			.from("images")
			.update(built.update)
			.eq("id", body.id)
			.select("*")
			.single();
		if (error) {
			return Response.json({ ok: false, error: error.message }, { status: 500, headers: CORS });
		}
		return Response.json({ ok: true, image: updated }, { headers: CORS });
	}

	// ── POST /api/gallery/retry — re-run an errored row, same id, same ask ──
	if (request.method === "POST" && url.pathname === "/api/gallery/retry") {
		let body: { id?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id !== "string") {
			return Response.json({ ok: false, error: "id must be a string." }, { status: 400, headers: CORS });
		}
		const result = await retryGeneration(env, supabase, body.id, (p) => ctx.waitUntil(p));
		if (result.kind === "rejected") {
			return Response.json({ ok: false, error: result.error }, { status: result.status, headers: CORS });
		}
		return Response.json({ ok: true, image: result.row }, { status: 202, headers: CORS });
	}

	// ── POST /api/gallery/delete — row + both R2 objects, confirmed client-side ──
	if (request.method === "POST" && url.pathname === "/api/gallery/delete") {
		let body: { id?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		if (typeof body.id !== "string") {
			return Response.json({ ok: false, error: "id must be a string." }, { status: 400, headers: CORS });
		}
		const result = await deleteImage(env, supabase, body.id);
		if (!result.ok) {
			return Response.json({ ok: false, error: result.error }, { status: result.status, headers: CORS });
		}
		return Response.json({ ok: true }, { headers: CORS });
	}

	return null;
}
