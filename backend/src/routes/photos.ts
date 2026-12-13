/**
 * Photos in the chat: taking one in, and serving it back.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CHAT_PHOTO_PREFIX, CHAT_PHOTO_TYPES, CHAT_PHOTO_MAX_PER_MESSAGE, CHAT_PHOTO_MAX_BYTES, photoMediaType } from "../chat-photos";
import type { Cors, HouseRequest } from "./door";

export async function handlePhotos(
	request: HouseRequest,
	url: URL,
	env: Env,
	_supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ══ Inbound photos (Front Room — Inbound Images) ═══════════════════════
	// Elle's photos into the thread. Message-scoped, never Gallery objects
	// (Spec §7): the bytes live in the GALLERY bucket under chat/, referenced
	// only from messages.metadata.photos. Both routes sit behind the gate —
	// no session, no photo, exactly like voice notes.

	// ── POST /api/chat/photos — upload one or more downscaled photos ───────
	// Session-gated multipart. The client downscales on-device first; the
	// server still enforces type and size — reject louder, never silently.
	// dims is an optional JSON array matching the file order: advisory
	// width/height so the bubble can reserve aspect-ratio before bytes land.
	if (request.method === "POST" && url.pathname === "/api/chat/photos") {
		let form: FormData;
		try {
			form = await request.formData();
		} catch {
			return Response.json(
				{ ok: false, error: "Body must be multipart form data." },
				{ status: 400, headers: CORS },
			);
		}
		const files = form.getAll("photos").filter((f): f is File => f instanceof File);
		if (!files.length) {
			return Response.json(
				{ ok: false, error: "No photos attached." },
				{ status: 400, headers: CORS },
			);
		}
		if (files.length > CHAT_PHOTO_MAX_PER_MESSAGE) {
			return Response.json(
				{ ok: false, error: `At most ${CHAT_PHOTO_MAX_PER_MESSAGE} photos per message.` },
				{ status: 400, headers: CORS },
			);
		}
		let dims: Array<{ width?: number; height?: number }> = [];
		const dimsRaw = form.get("dims");
		if (typeof dimsRaw === "string" && dimsRaw) {
			try {
				const parsed = JSON.parse(dimsRaw);
				if (Array.isArray(parsed)) {
					dims = parsed.map((d) => {
						const width = (d as { width?: unknown } | null)?.width;
						const height = (d as { height?: unknown } | null)?.height;
						const ok = (v: unknown) =>
							typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 10000;
						return {
							...(ok(width) ? { width: width as number } : {}),
							...(ok(height) ? { height: height as number } : {}),
						};
					});
				}
			} catch {
				/* advisory only — bad dims never block an upload */
			}
		}
		for (const file of files) {
			if (!CHAT_PHOTO_TYPES[file.type]) {
				return Response.json(
					{ ok: false, error: `"${file.type || "unknown"}" isn't an accepted photo type.` },
					{ status: 400, headers: CORS },
				);
			}
			if (file.size > CHAT_PHOTO_MAX_BYTES) {
				return Response.json(
					{
						ok: false,
						error: `Photo is ${(file.size / 1024 / 1024).toFixed(1)} MB — the cap is ${CHAT_PHOTO_MAX_BYTES / 1024 / 1024} MB.`,
					},
					{ status: 400, headers: CORS },
				);
			}
		}
		try {
			const uploaded = await Promise.all(
				files.map(async (file, i) => {
					const key = `${CHAT_PHOTO_PREFIX}${crypto.randomUUID()}.${CHAT_PHOTO_TYPES[file.type]}`;
					await env.GALLERY.put(key, await file.arrayBuffer(), {
						httpMetadata: { contentType: file.type },
					});
					return { key, ...(dims[i] ?? {}) };
				}),
			);
			return Response.json({ ok: true, photos: uploaded }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── GET /api/chat/photo/{key} — serve one photo from R2 ────────────────
	// The ONLY way an inbound photo leaves the bucket (no public access). The
	// path carries the full metadata key (chat/<uuid>.<ext>), mirroring the
	// gallery file route. Objects are immutable per key, so private caching
	// is safe — a reload refetches nothing.
	{
		const photoMatch = /^\/api\/chat\/photo\/(chat\/[0-9a-f-]{36}\.(?:webp|jpg|png))$/.exec(
			url.pathname,
		);
		if (request.method === "GET" && photoMatch) {
			const obj = await env.GALLERY.get(photoMatch[1]);
			if (!obj) {
				return Response.json(
					{ ok: false, error: "No such photo." },
					{ status: 404, headers: CORS },
				);
			}
			return new Response(obj.body, {
				headers: {
					...CORS,
					"Content-Type": obj.httpMetadata?.contentType ?? photoMediaType(photoMatch[1]),
					"Content-Length": String(obj.size),
					"Cache-Control": "private, max-age=31536000, immutable",
				},
			});
		}
	}

	return null;
}
