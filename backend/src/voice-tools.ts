/**
 * A voice note, as a tool (voice.ts). The brain's only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderVoiceNote, voiceMetadata } from "./voice";
import { named } from "./house-place";
import { getOrCreateActiveConversation, saveMessage, touchConversation } from "./persistence";
import { type ToolEntry, type ToolResult, ok, err } from "./tool-types";

export const VOICE_TOOLS: ToolEntry[] = [
	// ── Voice (voice.ts) — the Voice Notes v1.5 registry entry ─────────────────
	// The one brain-adjacent change that brief authorises: this entry, plus its
	// awareness line in the stable prompt slice. The pipeline (render → R2 →
	// message row) lives in voice.ts; this entry only hands it Jay's words and
	// reports honestly. "When" lives in the prompt: voice is for moments that
	// warrant it, not every message.
	{
		resident: false,
		blurb: "Send {user} a voice note — {companion}'s actual voice, performed — straight into the thread.",
		keywords: [
			"voice", "note", "speak", "say", "aloud", "audio", "spoken", "sound",
			"hear", "listen", "goodnight", "performance", "elevenlabs",
		],
		definition: {
			name: "send_voice_note",
			description:
				"Send {user} a voice note in your actual voice. Give it the words exactly as you want to SAY them — first person, spoken register, a moment rather than an essay. A performance pass adds the delivery (tone, pauses, laughter); your words stay yours. On success the note lands in the thread as a playable message with its transcript, and the result confirms it. If the result reports a failure, the note was NOT sent — tell {them} plainly; never claim a voice note {they} isn't going to receive.",
			input_schema: {
				type: "object",
				properties: {
					content: {
						type: "string",
						description: "What you want to say, written as you'd say it aloud.",
					},
				},
				required: ["content"],
			},
		},
		execute: (env, supabase, input) => sendVoiceNote(env, supabase, input),
	},
];


/**
 * send_voice_note's executor. Two stages, each honest on failure (the hard
 * rule, learned 16 July: the brain must never be handed a success it can
 * narrate falsely — no "sent your voice note" over a dead ElevenLabs call):
 *
 *   1. Render: words → tagged script → transcript → audio → R2 (voice.ts).
 *      A failure here means nothing was persisted anywhere.
 *   2. Land it: a new `jay` message row whose text IS the transcript (the
 *      canon — the brain's history reads text, always) with the audio riding
 *      as metadata. Because the audio was stored in stage 1, a voice-note row
 *      can never point at audio that doesn't exist.
 *
 * The dev sandbox has no server-owned thread (persistence is deliberately
 * off), so there the note renders — proving the pipeline live — and the result
 * says plainly that nothing was persisted.
 */
async function sendVoiceNote(
	env: Env,
	supabase: SupabaseClient,
	input: Record<string, unknown>,
): Promise<ToolResult> {
	const content = String(input.content ?? "").trim();
	if (!content) return err("A voice note needs the words you want to say.");

	let note: Awaited<ReturnType<typeof renderVoiceNote>>;
	try {
		note = await renderVoiceNote(env, content);
	} catch (e) {
		const why = e instanceof Error ? e.message : String(e);
		return err(
			`The voice note was NOT sent — the render pipeline failed (${why}). ` +
				named("Nothing landed in the thread. Tell {user} plainly; do not claim a voice note was sent."),
		);
	}

	if (env.ENVIRONMENT !== "production") {
		return ok(
			JSON.stringify({
				action: "voice_note_rendered_only",
				note: "Dev sandbox: audio rendered and stored, but the sandbox has no persistent thread — the note was NOT delivered as a message.",
				transcript: note.transcript,
				chars: note.chars,
			}),
		);
	}

	try {
		const conversationId = await getOrCreateActiveConversation(supabase, "front_room");
		await saveMessage(supabase, conversationId, "jay", note.transcript, voiceMetadata(note));
		await touchConversation(supabase, conversationId);
	} catch (e) {
		const why = e instanceof Error ? e.message : String(e);
		return err(
			`The voice note rendered but did NOT land in the thread (save failed: ${why}). ` +
				named("{user} will not see or hear it. Tell {them} plainly; do not claim it was sent."),
		);
	}

	console.log(`voice note sent: ${note.key} (${note.chars} chars)`);
	return ok(
		JSON.stringify({
			action: "voice_note_sent",
			transcript: note.transcript,
			chars: note.chars,
		}),
	);
}
