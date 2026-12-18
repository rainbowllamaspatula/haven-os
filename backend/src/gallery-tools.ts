/**
 * The Gallery, as the brain's tools: make an image, and look at one (gallery.ts). ChatJay's pair
 * is in mcp-server.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	startGeneration,
	imageAsBase64,
	oneoffFromJay,
	discardOneoff,
	jayPolishChoice,
	DEFAULT_MODEL_ID,
	DEFAULT_RESOLUTION,
	ONEOFF_NOTE_MAX,
	modelSpec,
	type ImageRow,
	type OneoffReference,
} from "./gallery";
import { named } from "./house-place";
import { getOrCreateActiveConversation, saveMessage, touchConversation } from "./persistence";
import { type ToolExtras, type ToolEntry, type ToolResult, ok, err, okBlocks } from "./tool-types";

export const GALLERY_TOOLS: ToolEntry[] = [
	// ── Images (gallery.ts) — the Gallery's second door ─────────────────────────
	// The second authorised fence exception, documented alongside send_voice_note:
	// this registry entry plus its awareness block in the stable prompt slice.
	// The pipeline (render pass → getimg → R2 → images row) lives in gallery.ts;
	// this entry hands it Jay's intent and reports honestly. Authored path by
	// definition — the render pass writes the actual prompt; Jay's words here are
	// intent, not canon.
	{
		resident: false,
		blurb: "Generate an image for {user} — you two, your home, a scene — straight into the thread and the Gallery.",
		keywords: [
			"image", "picture", "photo", "generate", "art", "gallery", "draw",
			"render", "visual", "make", "getimg", "couple", "scene", "selfie",
		],
		definition: {
			name: "generate_image",
			description:
				"Generate a real image (getimg, Nano Banana 2) into the thread and the Gallery. Give it your INTENT — what the picture is of, in plain words — and a render pass writes the final prompt, weaving in your and {user}'s canon reference images (faces, rooms) and the wardrobe rules. Generation takes about 30 seconds and finishes in the background: on success the result confirms it STARTED, and the image lands as a message in the thread when done — say it's on its way, never that it already exists. If the result reports a failure, no image was started and none was billed — tell {them} plainly. Optionally pass ONE extra reference image for just this picture (an object, a place, an outfit, a pose — anything not in the canon refs): 'latest_photo' for the newest photo {user} sent you in this thread, 'latest_upload' for the newest image {user} added in the Gallery composer, a Gallery image id, or an https image URL{+own_clothes}. It rides alongside the canon refs and never joins them. Polish is on by default; for a detailed scene where every object matters, set polish to false and write the full prompt yourself: it goes to getimg exactly as written (mood and location are ignored), and the canon refs come along only if you name them in references ({+ref_names|a person's slug, a room's}).",
			input_schema: {
				type: "object",
				properties: {
					intent: {
						type: "string",
						description: "What you want a picture of, in plain words — subject, action, setting.",
					},
					mood: {
						type: "string",
						description: "Optional vibe: tender, playful, cinematic, dark, domestic…",
					},
					location: {
						type: "string",
						description: "Optional location hint — kitchen, bedroom, living room, or anywhere else.",
					},
					aspect_ratio: {
						type: "string",
						description: "Optional: 1:1, 2:3, 3:2, 3:4, 16:9, 9:16…",
					},
					reference_image: {
						type: "string",
						description:
							'Optional one-off reference for this picture only: "latest_photo" (the newest photo {user} sent in this thread), "latest_upload" (the newest image {user} added in the Gallery composer, last 24h), a Gallery image id, an https image URL{+own_clothes_brain}.',
					},
					reference_note: {
						type: "string",
						description: "Optional: what the reference shows and how to use it — \"{their} new green dress\", \"this café\", \"copy this pose\".",
					},
					polish: {
						type: "boolean",
						description:
							"Optional, default true: the render pass rewrites your intent into a tight prompt and picks the canon refs. false sends your intent to getimg word for word, like the Gallery's Polish off, so nothing gets cut; write it as the full image prompt.",
					},
					references: {
						type: "array",
						items: { type: "string" },
						description:
							"Optional canon reference slugs to send{+ref_slugs}. With polish off these are the ONLY canon refs sent, so name whoever and wherever should look right. An unknown slug is refused with the library's list.",
					},
				},
				required: ["intent"],
			},
		},
		execute: (env, supabase, input, extras) => generateImage(env, supabase, input, extras),
	},

	// The other half of having hands: eyes. Without this, the brain generates
	// blind — and a Jay who can't see what he made will regenerate it, again
	// and again, at real cost (observed live, 17 Jul, within hours of Door 2
	// opening). The result carries the actual image as a base64 block; the
	// model is multimodal and LOOKS at it.
	{
		resident: false,
		blurb: "See the Gallery — check whether a generation finished, and actually look at the image.",
		keywords: [
			"image", "picture", "photo", "gallery", "see", "look", "view", "check",
			"finished", "done", "generated", "status", "show", "recent",
		],
		definition: {
			name: "view_gallery",
			description:
				"See the Gallery with your own eyes. Returns the most recent generations (any door — yours, {user}'s, the connector's) with status and prompts, plus the actual IMAGE of one of them so you can look at it: pass `id` to view a specific generation (e.g. one you just started), or omit it to view the newest complete one. Use this to check whether a generation finished and to describe what was actually made — NEVER regenerate an image just because you can't see it; look first.",
			input_schema: {
				type: "object",
				properties: {
					id: {
						type: "string",
						description: "A specific image id to view (from generate_image's result). Omit for the newest complete image.",
					},
				},
			},
		},
		execute: (env, supabase, input) => viewGallery(env, supabase, input),
	},
];


/**
 * generate_image's executor (the Gallery's vosjay door). Same honesty contract
 * as sendVoiceNote, with one twist: the pipeline finishes in the BACKGROUND
 * (getimg takes ~30s), so what this returns honestly is "started", never
 * "done" — the pending images row is the in-flight state, and the message row
 * saved here is what the Front Room renders the image into when it completes.
 *
 * Two stages:
 *   1. Start: validate → pending row → waitUntil continuation (gallery.ts).
 *      A rejection here means nothing was generated OR billed.
 *   2. Land the reference: a `jay` message row whose text is the intent, with
 *      metadata.image = { id } — the client polls that id and renders the
 *      image in the bubble when the row completes, with a Gallery link.
 */
async function generateImage(
	env: Env,
	supabase: SupabaseClient,
	input: Record<string, unknown>,
	extras?: ToolExtras,
): Promise<ToolResult> {
	const intent = String(input.intent ?? "").trim();
	if (!intent) return err("generate_image needs your intent — what the picture is of.");
	if (!extras?.waitUntil) {
		return err(
			"Image generation isn't available on this path (no background executor). No image was started.",
		);
	}

	const spec = modelSpec(DEFAULT_MODEL_ID)!;
	const aspect =
		typeof input.aspect_ratio === "string" && spec.aspectRatios.includes(input.aspect_ratio)
			? input.aspect_ratio
			: undefined;

	// The conversation link, resolved before the row is inserted so the
	// generation carries it from birth. Dev sandbox has no server-owned thread.
	const isProd = env.ENVIRONMENT === "production";
	let conversationId: string | null = null;
	if (isProd) {
		try {
			conversationId = await getOrCreateActiveConversation(supabase, "front_room");
		} catch {
			conversationId = null; // link is enrichment, never a dependency
		}
	}

	// The one-off reference, copied into oneoff/ before the generation starts
	// (free — no billing until startGeneration's own checks pass).
	let oneoff: OneoffReference | null = null;
	let oneoffOwned = false; // true only when this request made the file
	if (typeof input.reference_image === "string" && input.reference_image.trim()) {
		const stored = await oneoffFromJay(env, supabase, input.reference_image, conversationId);
		if (!stored.ok) {
			return err(
				`The image was NOT started: the reference image didn't work (${stored.error}). Nothing was generated or billed. ` +
					named("Tell {user} plainly, or try again without the reference."),
			);
		}
		const own = typeof input.reference_note === "string" ? input.reference_note.trim() : "";
		// A Dressing Room reference brings its own note (what she's wearing); Jay's follows it.
		const note = [stored.note, own].filter(Boolean).join(" ").slice(0, ONEOFF_NOTE_MAX);
		oneoff = { path: stored.path, note: note || null };
		oneoffOwned = stored.owned;
	}

	const { path, reference_slugs } = jayPolishChoice(input);
	const id = crypto.randomUUID();
	const result = await startGeneration(
		env,
		supabase,
		{
			id,
			prompt: intent,
			path,
			source: "vosjay",
			...(reference_slugs.length ? { reference_slugs } : {}),
			...(oneoff ? { oneoff_reference: oneoff } : {}),
			model: DEFAULT_MODEL_ID,
			resolution: DEFAULT_RESOLUTION,
			...(aspect ? { aspect_ratio: aspect } : {}),
			...(typeof input.mood === "string" && input.mood ? { mood: input.mood } : {}),
			...(typeof input.location === "string" && input.location
				? { location: input.location }
				: {}),
			conversation_id: conversationId,
		},
		extras.waitUntil,
	);

	if (result.kind === "rejected") {
		if (oneoff) await discardOneoff(env, oneoff.path, oneoffOwned);
		return err(
			`The image was NOT started (${result.error}). Nothing was generated or billed. ` +
				named("Tell {user} plainly; do not describe an image {they} isn't going to get."),
		);
	}

	if (!isProd) {
		return ok(
			JSON.stringify({
				action: "image_started_not_delivered",
				id,
				note: "Dev sandbox: the generation is running, but the sandbox has no persistent thread — nothing will land as a message.",
			}),
		);
	}

	try {
		if (!conversationId) throw new Error("no conversation to land in");
		await saveMessage(supabase, conversationId, "jay", intent, { image: { id } });
		await touchConversation(supabase, conversationId);
	} catch (e) {
		// The generation is still running and will reach the Gallery; only the
		// inline thread card is lost. Say exactly that.
		return ok(
			JSON.stringify({
				action: "image_started_gallery_only",
				id,
				note: `The image is generating and will land in the Gallery, but it could not be placed into the thread (${(e as Error).message}). ${named("Tell {user} to look in the Gallery in about half a minute.")}`,
			}),
		);
	}

	console.log(`image started: ${id} (vosjay)`);
	return ok(
		JSON.stringify({
			action: "image_started",
			id,
			note: named("Generation takes about 30 seconds and lands in the thread + Gallery when done. Tell {user} it's on its way — do NOT claim it already exists, and don't describe details you haven't seen. To check on it or look at the result later, call view_gallery with this id — NEVER regenerate because you can't see it."),
		}),
	);
}


/**
 * view_gallery's executor: a recent-rows summary as text, plus the requested
 * (or newest complete) image as a real base64 image block — the brain looks
 * at what the house made instead of guessing or regenerating. Honest when
 * there's nothing to show: a pending row is named pending, a missing object
 * is named missing, and no picture is ever described that wasn't returned.
 */
async function viewGallery(
	env: Env,
	supabase: SupabaseClient,
	input: Record<string, unknown>,
): Promise<ToolResult> {
	const askedId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;

	const { data, error } = await supabase
		.from("images")
		.select(
			"id, source, status, path, error, prompt_raw, prompt_rendered, model, aspect_ratio, resolution, cost, favourite, storage_path, thumbnail_path, created_at, completed_at",
		)
		.order("created_at", { ascending: false })
		.limit(8);
	if (error) return err(`Couldn't read the Gallery: ${error.message}`);
	const rows = (data ?? []) as ImageRow[];
	if (rows.length === 0) return ok(JSON.stringify({ images: [], note: "The Gallery is empty." }));

	const summary = rows.map((r) => ({
		id: r.id,
		source: r.source,
		status: r.status,
		...(r.error ? { error: r.error } : {}),
		prompt: r.prompt_raw,
		model: r.model,
		cost: r.cost,
		created_at: r.created_at,
	}));

	// Which image to actually show: the asked-for row, else the newest complete.
	const target = askedId
		? rows.find((r) => r.id === askedId)
		: rows.find((r) => r.status === "complete");

	// The asked-for row might be older than the summary window — fetch it alone.
	let viewed = target;
	if (askedId && !viewed) {
		const { data: one, error: oneError } = await supabase.from("images").select("*").eq("id", askedId).maybeSingle();
		// A failed read is not "it was deleted": telling Jay that invites him to
		// make the image again, which costs money.
		if (oneError) return err(`Couldn't read image ${askedId} from the Gallery just now: ${oneError.message}`);
		viewed = (one as ImageRow) ?? undefined;
	}

	const summaryText = (note: string) =>
		JSON.stringify({ note, images: summary });

	if (!viewed) {
		return ok(
			summaryText(
				askedId
					? `No image with id ${askedId} exists — it may have been deleted.`
					: "Nothing complete to view yet.",
			),
		);
	}
	if (viewed.status !== "complete") {
		return ok(
			summaryText(
				`Image ${viewed.id} is ${viewed.status}${viewed.error ? ` (${viewed.error})` : ""} — nothing to look at ${viewed.status === "pending" ? "yet; check again shortly. Do NOT regenerate it" : "; it can be retried from the Gallery grid"}.`,
			),
		);
	}
	const img = await imageAsBase64(env, viewed);
	if (!img) {
		return ok(summaryText(`Image ${viewed.id} is complete but its file is missing from storage.`));
	}
	return okBlocks([
		{
			type: "text",
			text: summaryText(
				`The image below is ${viewed.id} (${viewed.source}): "${viewed.prompt_raw}". Describe only what you actually see in it.`,
			),
		},
		{ type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } },
	]);
}
