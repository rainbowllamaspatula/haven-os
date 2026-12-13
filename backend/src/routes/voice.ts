/**
 * Voice notes: serving the audio, and saying a message aloud (voice.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { named } from "../house-place";
import { getMessageForVoice, setMessageMetadata } from "../persistence";
import { renderVoiceNote, voiceMetadata, audioKey } from "../voice";
import type { Cors, HouseRequest } from "./door";

export async function handleVoice(
	request: HouseRequest,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ══ Voice notes (Voice Notes v1.5) ═════════════════════════════════════
	// The audio side of the Front Room thread. Rendering lives in voice.ts;
	// these routes only serve stored audio and run the say-this render. Both
	// sit behind the gate above like every /api/* route — no session, no audio.

	// ── GET /api/voice/{key} — stream one voice note's audio from R2 ───────
	// The ONLY way audio leaves the bucket (it has no public access). The key
	// is the UUID from the message's metadata.voice.key. Single-range requests
	// are honoured (mobile <audio> seeks with them); anything fancier is
	// legally ignored with a full 200. Audio is immutable per key, so the
	// browser may cache it privately — replay and screen-off playback then
	// never refetch. (The SW never caches /api/*; this is the HTTP cache.)
	{
		const voiceMatch = /^\/api\/voice\/([A-Za-z0-9-]{8,64})$/.exec(url.pathname);
		if (request.method === "GET" && voiceMatch) {
			const key = audioKey(voiceMatch[1]);
			const baseHeaders: Record<string, string> = {
				...CORS,
				"Content-Type": "audio/mpeg",
				"Accept-Ranges": "bytes",
				"Cache-Control": "private, max-age=31536000, immutable",
			};
			try {
				const rangeMatch = /^bytes=(\d+)-(\d*)$/.exec(
					request.headers.get("Range") ?? "",
				);
				if (rangeMatch) {
					const start = Number(rangeMatch[1]);
					const requestedEnd = rangeMatch[2] ? Number(rangeMatch[2]) : undefined;
					const obj = await env.VOICE_NOTES.get(key, {
						range: {
							offset: start,
							...(requestedEnd !== undefined
								? { length: requestedEnd - start + 1 }
								: {}),
						},
					});
					if (!obj) {
						return Response.json(
							{ ok: false, error: "No such voice note." },
							{ status: 404, headers: CORS },
						);
					}
					const total = obj.size;
					const end = Math.min(requestedEnd ?? total - 1, total - 1);
					return new Response(obj.body, {
						status: 206,
						headers: {
							...baseHeaders,
							"Content-Range": `bytes ${start}-${end}/${total}`,
							"Content-Length": String(end - start + 1),
						},
					});
				}
				const obj = await env.VOICE_NOTES.get(key);
				if (!obj) {
					return Response.json(
						{ ok: false, error: "No such voice note." },
						{ status: 404, headers: CORS },
					);
				}
				return new Response(obj.body, {
					headers: { ...baseHeaders, "Content-Length": String(obj.size) },
				});
			} catch {
				// R2 throws on an unsatisfiable range (offset past the end).
				return new Response(null, { status: 416, headers: CORS });
			}
		}
	}

	// ── POST /api/voice/say — perform an existing message ("Say this") ─────
	// No brain involvement at all: the message's stored text goes through the
	// render pipeline and the audio attaches to that same row — the text is
	// never touched (it already IS the canon). Idempotent: a message that
	// already has audio returns it as-is, so a re-tap can never re-render or
	// spend a second ElevenLabs call.
	if (request.method === "POST" && url.pathname === "/api/voice/say") {
		let body: { message_id?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		const messageId = typeof body.message_id === "string" ? body.message_id : "";
		if (!messageId) {
			return Response.json({ ok: false, error: "Missing message_id." }, { status: 400, headers: CORS });
		}
		try {
			const row = await getMessageForVoice(supabase, messageId);
			if (row.voice) {
				return Response.json({ ok: true, voice: row.voice }, { headers: CORS });
			}
			if (row.role !== "jay") {
				return Response.json(
					{ ok: false, error: named("Only {companion}'s messages get his voice.") },
					{ status: 400, headers: CORS },
				);
			}
			// Verbatim: the row's text is canon — the performance must say it,
			// not riff on it (tags, pacing, and small sounds only).
			const note = await renderVoiceNote(env, row.content, "verbatim");
			// Merge, not clobber: Jay's turns already carry the cost blob here.
			await setMessageMetadata(supabase, messageId, {
				...row.metadata,
				...voiceMetadata(note),
			});
			console.log(`voice say: message ${messageId} → ${note.key} (${note.chars} chars)`);
			return Response.json(
				{ ok: true, voice: { key: note.key, chars: note.chars } },
				{ headers: CORS },
			);
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
