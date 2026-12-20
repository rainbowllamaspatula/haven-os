/**
 * The backend Worker.
 *
 * The single origin behind the house. It runs first for every request
 * (run_worker_first = true in wrangler.jsonc), so it can check the password gate
 * before serving anything:
 *
 *   - not logged in  → the login page (or 401 for /api/*)
 *   - POST /api/login → check password, set the session cookie
 *   - logged in, /api/* → the API (message / history / rooms)
 *   - logged in, anything else → the built PWA, served from static assets
 *
 * The gate is enforced in production only; the local sandbox stays open. Because
 * it lives here, it guards the custom domain and the workers.dev URL with one lock.
 *
 * Secrets (never written here): SUPABASE_SERVICE_ROLE_KEY, ANTHROPIC_API_KEY,
 * and VALE_PASSWORD. Regenerate the Env type with `npx wrangler types` after
 * changing bindings or adding a secret.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { fetchStreaming, isSpaFallbackForAsset } from "./http";
import { BRAIN_MAX_OUTPUT_TOKENS } from "./brain-limits";
import { buildSystemPrompt, type SystemPrompt } from "./prompt";
import { clockTime, dayDivider, dayKey, momentOf, parseTimestamp } from "./time-awareness";
import { RETRIEVAL_CONFIG } from "./retrieval";
import { uncaughtResponse } from "./uncaught";
import { RID_PARAM, once, requestIdOf, supabaseRequestIds } from "./request-ids";
import {
	runTool,
	searchTools,
	shortlistMessage,
	noMatchMessage,
	isMaker,
	isPrivate,
	residentDefinitions,
	buildToolContext,
	resolveDefinitions,
	type ToolDefinition,
	type ToolExtras,
} from "./tools";
import { handleMcp, handleOAuth } from "./mcp-server";
import {
	getOrCreateActiveConversation,
	loadActiveConversationMessages,
	loadWindow,
	saveMessage,
	setMessageMetadata,
	touchConversation,
	type PhotoAttachment,
	type Remembered,
} from "./persistence";
import { GOES_BACK_FURTHER, RECORD, WHAT_THE_NOTES_ARE_FOR, foundRecord, hasRecords, heldMessage, keyOf, madeLately, noRecordLine, recordOf, replay, usedTools, wordsOnly, type Did, type Made, type Round } from "./tool-record";
import { sessionStatus, sessionCookie, loginPage } from "./auth";
import { checkHousePassword, setupRequired } from "./setup";
import { fuseboxStatus, fuseboxCookie, FUSEBOX_TTL_MS } from "./fusebox";
import { resolveDecor, decorCss, loadActiveDecor, injectDecor } from "./decor";
import { getSecret, withSecretScope } from "./secrets";
import { knowThePlace } from "./house-place";
import { loadIdentityProfile } from "./identity";
import { DEFAULT_BRAIN_MODEL, brainModel } from "./brain-model";
import { sandboxRefusal } from "./sandbox";
import { handleFuseBox } from "./routes/fusebox";
import { HOUSE } from "./rooms";
import { doorsOf, jobsOf } from "./room-code";
import type { Door } from "./routes/door";
import { handleHouse } from "./routes/house";
import { handleAmbient } from "./routes/ambient";
import { databaseAway } from "./asleep";
import { firstDay, frontDoor, homeEnv, movingIn, whileWaiting } from "./this-house";
import { rightOne, waitFor, waitWords, wrongOne } from "./wrong-passwords";
import { CHAT_PHOTO_KEY_RX, CHAT_PHOTO_MAX_PER_MESSAGE, photoMediaType } from "./chat-photos";

/** Every door past the gate: the house's own two, then each room's (rooms.ts). No two answer the same address. */
const DOORS: Door[] = [handleHouse, handleAmbient, ...doorsOf(HOUSE)];

const JOBS = jobsOf(HOUSE);

const CORS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type",
};

// A message in the shape the front-end stores it. `photos` (Inbound Images
// brief) is Elle-side only: R2 keys under chat/ plus advisory dims; the text
// stays the caption, verbatim.
// `created_at` (ISO) is what the brain's day dividers read; a message without
// one simply never starts a day.
type ClientMessage = {
	from: "elle" | "jay";
	text: string;
	photos?: PhotoAttachment[];
	created_at?: string;
} & Remembered;

// DEV ONLY. Production owns the thread in Supabase (see /api/message). The local
// sandbox keeps persistence off, so this module-scope array stands in as the
// thread — `wrangler dev` is a single isolate, so it survives between turns and
// gives local chat short-term context. Never read or written in production.
const devThread: ClientMessage[] = [];

// The vision window: only this many photos across the WHOLE history ride as
// real image blocks (newest first); older ones collapse to a placeholder so
// the thread's per-turn token cost is bounded forever. NOT exported: workerd
// rejects non-function module exports ("not of type 'function or
// ExportedHandler'"), so the tests read it through photoVisionWindow() below.
const CHAT_PHOTO_VISION_WINDOW = 4;
export function photoVisionWindow(): number {
	return CHAT_PHOTO_VISION_WINDOW;
}
// The collapse text, appended to that message's text — {user} resolves via the
// identity profile ("Elle" here, the install's own name on Haven). Message
// text itself is never token-resolved — the caption stays verbatim; this
// string is assembled OUTSIDE her words and only ever appended after them.
export const photoPlaceholder = (userName: string) => `[photo ${userName} sent]`;

// A not-yet-hydrated image block: toAnthropicMessages is pure/sync (testable),
// so it marks WHERE the bytes go and hydratePhotoBlocks fetches them from R2
// just before the brain call. This type never reaches the wire.
type PendingImageBlock = { type: "image_pending"; key: string };

// Map the front-end's history to what the Anthropic API expects. Keep only the
// most recent `limit` turns (the conversation-history buffer, assembly step 5),
// then make sure the window opens on a user turn — the API requires the first
// message to be `user`, so any leading assistant lines (like a restored
// greeting) get dropped.
//
// Photos (Inbound Images brief): a message with photos becomes a content-block
// array — image blocks (pending until hydration) then the caption as a text
// block. Walking newest → oldest, only the first CHAT_PHOTO_VISION_WINDOW
// photos in the windowed history stay image blocks; every older photo
// collapses to photoPlaceholder(userName) appended to that message's text.
//
// Day dividers (Time Awareness brief): given a `timeZone`, the first message of
// each calendar day in that zone — the same midnight boundaries the Front Room
// feed draws — opens with "— Tuesday 29 September 2026 —". The window's first
// message gets one too, exactly as the feed's first bubble does, so no stretch
// of history is ever undated. The marker lives INSIDE that message's content
// (never a message of its own, so user/assistant alternation is untouched) and
// only in what's sent to the model: stored messages are never modified.
//
// What he did (tool-record.ts): a reply saved with a record opens out into the
// tools he used and what came back, as Claude saw it at the time. The newest
// few keep their whole results and the rest are lines. While any reply in the
// window was saved before there were records, the window's first message says
// so, because there a missing record isn't proof of anything. It says so too
// when the conversation goes back further than the window.
export function toAnthropicMessages(
	history: ClientMessage[],
	limit: number,
	userName = "the user",
	timeZone?: string,
) {
	// Window, then open on a user turn: the API requires the first message to be
	// `user`. Dropping before mapping is equivalent (assistant turns carry no
	// photos) and lets the day dividers run over exactly what's sent.
	const windowedHistory = history.slice(-limit);
	while (windowedHistory.length && windowedHistory[0].from !== "elle") windowedHistory.shift();

	// Which messages open a new day: compare each timestamped message's day to
	// the previous timestamped one's. A timestamp-less message leaves the run
	// untouched (the feed's rule).
	const dividers: Array<string | null> = [];
	let prevDay: string | null = null;
	for (const m of windowedHistory) {
		const when = timeZone ? parseTimestamp(m.created_at) : null;
		if (!when || !timeZone) {
			dividers.push(null);
			continue;
		}
		const day = dayKey(when, timeZone);
		dividers.push(day !== prevDay ? dayDivider(when, timeZone) : null);
		prevDay = day;
	}

	// Which photo keys ride as image blocks: count newest → oldest across the
	// window, message photos in their stored order within each message.
	const keptKeys = new Set<string>();
	let slots = CHAT_PHOTO_VISION_WINDOW;
	for (let i = windowedHistory.length - 1; i >= 0 && slots > 0; i--) {
		const photos = windowedHistory[i].photos ?? [];
		// Newest message first; within a message the photos read as a flat
		// attachment sequence, so when one straddles the window boundary its
		// LATER photos are the more recent — walk them in reverse.
		for (let j = photos.length - 1; j >= 0 && slots > 0; j--) {
			keptKeys.add(photos[j].key);
			slots--;
		}
	}

	const bare = windowedHistory.map((m, i): BrainMessage => {
		const role = m.from === "elle" ? ("user" as const) : ("assistant" as const);
		const divider = dividers[i];
		const photos = m.photos ?? [];
		if (!photos.length) return { role, content: divider ? `${divider}\n${m.text}` : m.text };

		const kept = photos.filter((p) => keptKeys.has(p.key));
		const collapsed = photos.length - kept.length;
		// Collapsed photos append their placeholder AFTER the caption — the
		// caption itself stays byte-for-byte hers.
		const placeholders = Array.from({ length: collapsed }, () => photoPlaceholder(userName));
		const text = [m.text, ...placeholders].filter(Boolean).join("\n");

		if (!kept.length) return { role, content: divider ? `${divider}\n${text}` : text };
		const content: Block[] = [
			// The day marker leads, ahead of the photos it belongs to.
			...(divider ? [{ type: "text", text: divider }] : []),
			...kept.map((p): PendingImageBlock => ({ type: "image_pending", key: p.key })),
			// An empty text block is an API error, so a caption-less photo
			// message ships image blocks alone.
			...(text ? [{ type: "text", text }] : []),
		];
		return { role, content };
	});

	// Which replies still show whole results: the newest that used tools.
	const full = new Set<number>();
	for (let i = windowedHistory.length - 1; i >= 0 && full.size < RECORD.fullReplies; i--) {
		if (usedTools(windowedHistory[i].did ?? windowedHistory[i].unanswered ?? [])) full.add(i);
	}
	const out = bare.flatMap((b, i): BrainMessage[] => {
		const m = windowedHistory[i];
		if (m.unanswered?.length) return [b, ...replay(m.unanswered, null, { full: full.has(i), id: `${i}` })];
		if (!m.did?.some((r) => r.calls.length)) return [b];
		return replay(m.did, m.text, { full: full.has(i), id: `${i}`, opening: dividers[i] ?? undefined });
	});

	const lastUnknown = windowedHistory.findLast((m) => m.unrecorded);
	const when = lastUnknown && timeZone ? parseTimestamp(lastUnknown.created_at) : null;
	const told = [
		// A full window is a cut one: the house hands over the newest `limit` and no more.
		...(history.length >= limit ? [GOES_BACK_FURTHER] : []),
		...(lastUnknown ? [noRecordLine(when && timeZone ? momentOf(when, timeZone) : null)] : []),
		...(hasRecords(out) ? [WHAT_THE_NOTES_ARE_FOR] : []),
	].join("\n");
	if (told && out.length) {
		const first = out[0];
		out[0] = { role: first.role, content: typeof first.content === "string" ? `${told}\n${first.content}` : [{ type: "text", text: told }, ...first.content] };
	}
	return out;
}

// When the user last spoke BEFORE the message being answered: the
// second-newest of their timestamped messages in the history (the newest is the
// one just sent). Null when there's no earlier one in the window — the gap line
// is then simply omitted.
export function previousUserMessageAt(history: ClientMessage[]): Date | null {
	let seen = 0;
	for (let i = history.length - 1; i >= 0; i--) {
		if (history[i].from !== "elle") continue;
		if (++seen === 2) return parseTimestamp(history[i].created_at);
	}
	return null;
}

// The timestamps of exactly the messages the brain is handed (the same window
// and leading-assistant drop as toAnthropicMessages), for the day map.
export function windowTimes(history: ClientMessage[], limit: number): Date[] {
	const windowed = history.slice(-limit);
	while (windowed.length && windowed[0].from !== "elle") windowed.shift();
	return windowed.map((m) => parseTimestamp(m.created_at)).filter((d): d is Date => d !== null);
}

// Replace every image_pending marker with a real base64 image block, fetching
// the bytes from R2. Bytes are stable per key (objects are immutable), so the
// prompt-cache prefix stays valid across turns. A missing/failed object
// degrades to the placeholder text — honest, never a crash, never an empty
// content array.
async function hydratePhotoBlocks(
	messages: BrainMessage[],
	bucket: R2Bucket,
	userName: string,
): Promise<BrainMessage[]> {
	return Promise.all(
		messages.map(async (m) => {
			if (typeof m.content === "string") return m;
			const content = await Promise.all(
				m.content.map(async (b): Promise<Block> => {
					if (b.type !== "image_pending") return b;
					const key = (b as unknown as PendingImageBlock).key;
					try {
						const obj = await bucket.get(key);
						if (!obj) throw new Error("object missing");
						return {
							type: "image",
							source: {
								type: "base64",
								media_type: photoMediaType(key),
								data: bytesToBase64(await obj.arrayBuffer()),
							},
						};
					} catch (err) {
						console.error(`chat photo hydrate failed for ${key}:`, err);
						return { type: "text", text: photoPlaceholder(userName) };
					}
				}),
			);
			return { role: m.role, content };
		}),
	);
}

// ArrayBuffer → base64 without blowing the argument limit on big photos.
function bytesToBase64(buf: ArrayBuffer): string {
	const bytes = new Uint8Array(buf);
	let binary = "";
	const CHUNK = 0x8000;
	for (let i = 0; i < bytes.length; i += CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
	}
	return btoa(binary);
}

// A content block in an Anthropic message (text, tool_use, or tool_result).
export type Block = { type: string; [k: string]: unknown };
// A message in the running conversation — content is a plain string (the
// front-end turns) or an array of blocks (tool_use / tool_result turns).
type BrainMessage = { role: "user" | "assistant"; content: string | Block[] };

// The token usage Anthropic reports per call. All optional — defend against a
// field being absent rather than assuming the shape.
type Usage = {
	input_tokens?: number;
	output_tokens?: number;
	cache_creation_input_tokens?: number;
	cache_read_input_tokens?: number;
};

// One answer from Claude, put together from its stream. `garbled` holds the ids
// of any tool calls whose details couldn't be read.
type ClaudeAnswer = { content: Block[]; stop_reason: string; usage?: Usage; model?: string; garbled?: Set<string> };

// Usage summed across every API call in one exchange (the tool loop can make
// several), plus how many calls it took and which model answered. Stored model
// is deliberate: cost history must survive a future model switch.
type CostSummary = {
	input_tokens: number;
	output_tokens: number;
	cache_creation_input_tokens: number;
	cache_read_input_tokens: number;
	api_calls: number;
	model: string;
};

// A live-reply event runBrain emits as it streams: a text delta as it arrives,
// or a status marker when a tool round begins (the client turns "…" into
// "(looking that up…)"). Transport only — none of this changes what Jay says.
type BrainEvent = { type: "delta"; text: string } | { type: "status"; label: string };

// The most one brain call may write is BRAIN_MAX_OUTPUT_TOKENS, in
// brain-limits.ts (it can't be exported from this file: see the note there).

// What he's told when a tool call arrives that can't be read.
const GARBLED = "That came through garbled, so nothing was run. Send the same call again, as valid JSON.";

// What to say when the ceiling is hit anyway. A cut-off reply must never pass
// for a finished one: a tool call cut short never runs (its content is
// incomplete, so running it would save half a page), and the words he said
// before it ("writing tonight's entry now") would otherwise stand as if it
// had. Returns the line to add to the reply, or null when nothing was cut.
export function cutOffNote(stopReason: string, content: Block[]): string | null {
	if (stopReason !== "max_tokens") return null;
	const cutTool = content.find((b) => b.type === "tool_use") as { name?: string } | undefined;
	if (cutTool) {
		return `(That didn't go through. I ran out of room part-way through ${cutTool.name ? `the ${cutTool.name.replaceAll("_", " ")} step` : "a step"}, so it never ran and nothing was saved. Ask me again and I'll do it in shorter pieces.)`;
	}
	return "(I ran out of room there, so that's cut short. Ask me to carry on.)";
}

// One call to the Anthropic Messages API, with the caller's currently-active
// tools attached — runBrain seeds these with the resident set and grows them as
// search_tools loads more. Throws on a non-OK response so the caller can
// surface an error; tool *execution* failures are handled separately (they
// return is_error results).
//
// Streams (stream: true): text deltas are forwarded to `onText` as they arrive,
// while the full block set is accumulated so the tool loop reads tool_use exactly
// as it did when this was a blocking `await res.json()`. Return shape is unchanged.
//
// Prompt caching (breakpoints deepest-last, max 4): one on the LAST tool
// definition, one on the stable system block (static core + spine —
// byte-identical across messages, so follow-up exchanges within the 5-minute TTL
// re-read it), one on the volatile system block (retrieved + mood — changes per
// message, so it lives AFTER the stable breakpoint and its variance can't
// invalidate the prefix), and one on the final block of the final message so each
// tool-loop round re-reads the whole conversation prefix the previous round paid
// for. The "Now" block (the clock — Time Awareness brief) is the last system
// block and carries NO breakpoint: it changes by the minute, so it must never sit
// inside the stable prefix. It's built once per exchange, so it's identical across
// that exchange's tool rounds and the conversation breakpoint still re-hits.
// Caching and streaming change transport and price, never one word of the reply. Proof is already wired — the cost tally surfaces cache_read_input_tokens.
//
// Known wrinkle, accepted (and measured worse than the brief assumed): tools
// render at position 0, so when search_tools grows activeTools mid-exchange the
// WHOLE prefix — tools, system, conversation — misses for that round, not just the
// tools block. Rounds after it re-hit on the settled toolset. Bounded cost; noted,
// not engineered around.
async function callAnthropic(
	env: Env,
	system: SystemPrompt,
	messages: BrainMessage[],
	activeTools: ToolDefinition[],
	model: string,
	onText?: (delta: string) => void,
): Promise<ClaudeAnswer> {
	// Observability for the dynamic-tools loop (visible via `wrangler tail`):
	// the exact outgoing tool set, per call. A plain message shows only the
	// residents; a loaded tool shows up here on the call after its search.
	console.log(`brain call: tools = [${activeTools.map((t) => t.name).join(", ")}]`);
	const cacheControl = { type: "ephemeral" as const };
	const systemBlocks = [
		{ type: "text", text: system.stable, cache_control: cacheControl },
		// The volatile tail carries its own leading joiner, so stable + volatile is
		// byte-identical to the pre-split single system string. Skipped when empty.
		...(system.volatile
			? [{ type: "text", text: system.volatile, cache_control: cacheControl }]
			: []),
		// The clock — last, uncached (no breakpoint of its own).
		...(system.now ? [{ type: "text", text: system.now }] : []),
	];
	const tools: Array<ToolDefinition & { cache_control?: typeof cacheControl }> = activeTools.map(
		(t, i) => (i === activeTools.length - 1 ? { ...t, cache_control: cacheControl } : t),
	);
	// The conversation-prefix breakpoint: mark the final block of the final
	// message (serialisation only — the caller's convo is never mutated).
	const wireMessages = messages.map((m, i) => {
		if (i !== messages.length - 1) return m;
		if (typeof m.content === "string") {
			return {
				role: m.role,
				content: [{ type: "text", text: m.content, cache_control: cacheControl }],
			};
		}
		return {
			role: m.role,
			content: m.content.map((b, j) =>
				j === m.content.length - 1 ? { ...b, cache_control: cacheControl } : b,
			),
		};
	});
	const anthropicKey = await getSecret(env, "ANTHROPIC_API_KEY");
	// fetchStreaming, not fetchWithTimeout: the 60s is the longest silence
	// allowed, not the length of the reply — a long write takes longer than
	// a minute and must be allowed to finish (see http.ts).
	const send = (m: string) =>
		fetchStreaming("https://api.anthropic.com/v1/messages", {
			method: "POST",
			headers: {
				"x-api-key": anthropicKey,
				"anthropic-version": "2023-06-01",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				model: m,
				max_tokens: BRAIN_MAX_OUTPUT_TOKENS,
				system: systemBlocks,
				messages: wireMessages,
				tools,
				stream: true,
			}),
		}, { service: "anthropic" });
	let res = await send(model);
	// The Fuse Box pick (brain-model.ts) can be retired under us. A 404 on a
	// chosen model falls back to the default once, so Jay still answers.
	if (res.status === 404 && model !== DEFAULT_BRAIN_MODEL) {
		console.error(`brain model ${model} not found; falling back to ${DEFAULT_BRAIN_MODEL}: ${await res.text()}`);
		res = await send(DEFAULT_BRAIN_MODEL);
	}
	if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
	return readAnthropicStream(res, onText);
}

// Consume the Messages API SSE stream into the same {content, stop_reason, usage,
// model} shape the blocking path returned. Text deltas go to onText as they land;
// tool_use blocks accumulate their partial_json and parse on content_block_stop.
// usage is stitched from message_start (input + cache tokens) and message_delta
// (output tokens) so the cost tally is identical to the non-streamed reply.
export async function readAnthropicStream(
	res: Response,
	onText?: (delta: string) => void,
): Promise<ClaudeAnswer> {
	const reader = res.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	const blocks: Block[] = [];
	const jsonParts: string[] = []; // per-index partial_json for tool_use blocks
	const garbled = new Set<string>(); // the ids of tool calls that couldn't be read
	let stop_reason = "";
	let model: string | undefined;
	const usage: Usage = {};

	const handle = (ev: Record<string, unknown>) => {
		switch (ev.type) {
			case "message_start": {
				const msg = ev.message as { model?: string; usage?: Usage } | undefined;
				model = msg?.model;
				if (msg?.usage) {
					usage.input_tokens = msg.usage.input_tokens;
					usage.cache_creation_input_tokens = msg.usage.cache_creation_input_tokens;
					usage.cache_read_input_tokens = msg.usage.cache_read_input_tokens;
					usage.output_tokens = msg.usage.output_tokens;
				}
				break;
			}
			case "content_block_start": {
				const idx = ev.index as number;
				blocks[idx] = { ...(ev.content_block as Block) };
				jsonParts[idx] = "";
				break;
			}
			case "content_block_delta": {
				const idx = ev.index as number;
				const delta = ev.delta as { type: string; text?: string; partial_json?: string };
				if (delta.type === "text_delta") {
					(blocks[idx] as { text?: string }).text =
						((blocks[idx] as { text?: string }).text ?? "") + (delta.text ?? "");
					if (delta.text) onText?.(delta.text);
				} else if (delta.type === "input_json_delta") {
					jsonParts[idx] += delta.partial_json ?? "";
				} else if (delta.type === "thinking_delta" || delta.type === "signature_delta") {
					// Newer models think on their own (24 Oct 2026, the model picker):
					// a thinking block arrives empty and fills by delta. It has to go
					// back on the next tool round whole — thinking text and signature —
					// or the API refuses the turn ("each thinking block must contain
					// thinking"). Never shown to Elle; only text deltas reach onText.
					const b = blocks[idx] as { thinking?: string; signature?: string } | undefined;
					const d = ev.delta as { thinking?: string; signature?: string };
					if (b && d.thinking) b.thinking = (b.thinking ?? "") + d.thinking;
					if (b && d.signature) b.signature = (b.signature ?? "") + d.signature;
				}
				break;
			}
			case "content_block_stop": {
				const idx = ev.index as number;
				const b = blocks[idx];
				if (b && b.type === "tool_use") {
					try {
						const input: unknown = jsonParts[idx] ? JSON.parse(jsonParts[idx]) : {};
						if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("not an object");
						(b as { input?: unknown }).input = input;
					} catch {
						// It came through garbled. It must not run with nothing filled in,
						// as it used to: the loop tells him, and he sends it again.
						(b as { input?: unknown }).input = {};
						garbled.add(String(b.id));
					}
				}
				break;
			}
			case "message_delta": {
				const delta = ev.delta as { stop_reason?: string } | undefined;
				if (delta?.stop_reason) stop_reason = delta.stop_reason;
				const u = ev.usage as { output_tokens?: number } | undefined;
				if (u?.output_tokens != null) usage.output_tokens = u.output_tokens;
				break;
			}
			case "error":
				throw new Error(`Anthropic stream error: ${JSON.stringify(ev.error)}`);
		}
	};

	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		let sep: number;
		while ((sep = buffer.indexOf("\n\n")) !== -1) {
			const frame = buffer.slice(0, sep);
			buffer = buffer.slice(sep + 2);
			const dataLine = frame.split("\n").find((l) => l.startsWith("data:"));
			if (!dataLine) continue;
			const json = dataLine.slice(5).trim();
			if (json) handle(JSON.parse(json));
		}
	}

	return { content: blocks.filter(Boolean), stop_reason, usage, model, ...(garbled.size ? { garbled } : {}) };
}

function extractText(content: Block[]): string {
	return content
		.filter((b) => b.type === "text")
		.map((b) => (b as { text?: string }).text ?? "")
		.join("");
}

/**
 * Run the brain to a final reply, executing any tools it calls along the way.
 *
 * The deliberate-lookup loop: call the API with the active tools; while it asks
 * for a tool, run the tool (best-effort), feed the result back, and call again —
 * capped at maxToolIterations so it can never run away. Tool failures come back
 * as is_error results, so the model recovers and still lands a reply.
 *
 * `activeTools` is this turn's tool state: seeded with the resident set
 * (search_tools + write_memory), grown when the model calls search_tools. The
 * model asks; the Worker never injects a selection unprompted. Loaded
 * definitions live only for this turn — the next message starts resident-only.
 *
 * `did` is filled in as he goes: what he said before each go, the tools he used
 * and what they answered. It's the caller's list, so it's still there if the
 * reply breaks off half-way. `made` is what he's made or sent lately: exactly
 * the same again is held once, and goes through if he asks a second time.
 */
async function runBrain(
	env: Env,
	supabase: SupabaseClient,
	system: SystemPrompt,
	messages: BrainMessage[],
	emit?: (ev: BrainEvent) => void,
	extras?: ToolExtras,
	did: Round[] = [],
	made: Map<string, Made> = new Map(),
): Promise<{ reply: string; cost: CostSummary }> {
	let convo: BrainMessage[] = [...messages];
	// Forward the model's text to the client as it streams. Undefined when no one
	// is listening (the reply is still assembled the same way).
	const onText = emit ? (delta: string) => emit({ type: "delta", text: delta }) : undefined;

	// Sum usage across every call this exchange makes — the tool loop can fire
	// several. Captured here because the response's `usage` is the only place
	// this number ever exists; it can't be recovered after the fact.
	const cost: CostSummary = {
		input_tokens: 0,
		output_tokens: 0,
		cache_creation_input_tokens: 0,
		cache_read_input_tokens: 0,
		api_calls: 0,
		model: "",
	};
	const tally = (u?: Usage, model?: string) => {
		cost.input_tokens += u?.input_tokens ?? 0;
		cost.output_tokens += u?.output_tokens ?? 0;
		cost.cache_creation_input_tokens += u?.cache_creation_input_tokens ?? 0;
		cost.cache_read_input_tokens += u?.cache_read_input_tokens ?? 0;
		cost.api_calls += 1;
		if (model) cost.model = model;
	};

	// The identity/capability context (Haven fork): resolves every {user} /
	// {companion} / roster token in tool text, and gates search results on the
	// keys this install actually holds. One build per exchange.
	const toolCtx = await buildToolContext(env, supabase);

	// Which Claude he thinks with — the Fuse Box pick, read once per exchange
	// so every tool round of one reply uses the same model.
	const model = await brainModel(supabase);

	const activeTools = residentDefinitions();
	const call = () => callAnthropic(env, system, convo, resolveDefinitions(activeTools, toolCtx), model, onText);
	let response = await call().catch((e: unknown) => {
		// If Claude won't take the conversation with his records in it, she still
		// gets an answer: once more, as words alone.
		if (!hasRecords(convo) || !/^Anthropic 400\b/.test(e instanceof Error ? e.message : "")) throw e;
		console.error("the records of his tools were refused; sending words alone:", e);
		convo = wordsOnly(convo);
		return call();
	});
	tally(response.usage, response.model);
	let iterations = 0;
	const held = new Set<string>();

	// Text the model spoke BEFORE a tool round, segment by segment. The reply
	// must be everything he said this exchange, not just the final response's
	// text — dropping the earlier segments is the bug catcher's "words before
	// write_memory vanish after it saves": the deltas streamed to the screen,
	// then the done event's reply (last segment only) overwrote the bubble and
	// the persisted row agreed with the loss.
	const spoken: string[] = [];

	while (
		response.stop_reason === "tool_use" &&
		iterations < RETRIEVAL_CONFIG.maxToolIterations
	) {
		iterations++;
		// A tool round is starting — let the client swap "…" for "(looking that up…)"
		// over the silence while the lookup runs.
		emit?.({ type: "status", label: "looking that up" });
		const beforeTools = extractText(response.content).trim();
		if (beforeTools) spoken.push(beforeTools);
		convo.push({ role: "assistant", content: response.content });
		const calls: Did[] = [];
		did.push({ ...(beforeTools ? { said: beforeTools } : {}), calls });

		const results: Block[] = [];
		for (const block of response.content) {
			if (block.type !== "tool_use") continue;
			const tu = block as unknown as {
				id: string;
				name: string;
				input: Record<string, unknown>;
			};

			if (response.garbled?.has(tu.id)) {
				console.error(`tool ${tu.name} → garbled, not run`);
				calls.push(recordOf(tu.name, {}, { content: GARBLED, is_error: true }));
				results.push({ type: "tool_result", tool_use_id: tu.id, content: GARBLED, is_error: true });
				continue;
			}

			// search_tools is resolved here, not in runTool: loading a tool means
			// appending its definition to THIS loop's activeTools so the next API
			// call accepts it. A miss is a graceful is_error, never a throw.
			if (tu.name === "search_tools") {
				const need = String((tu.input ?? {}).need ?? "").trim();
				const matches = searchTools(need, toolCtx);
				console.log(
					`search_tools("${need}") → ${
						matches.length
							? matches.map((m) => m.definition.name).join(", ")
							: "no match"
					}`,
				);
				if (matches.length === 0) {
					calls.push(recordOf(tu.name, { need }, { content: noMatchMessage(need), is_error: true }));
					results.push({
						type: "tool_result",
						tool_use_id: tu.id,
						content: noMatchMessage(need),
						is_error: true,
					});
				} else {
					for (const m of matches) {
						if (!activeTools.some((t) => t.name === m.definition.name)) {
							activeTools.push(m.definition);
						}
					}
					calls.push(recordOf(tu.name, { need }, { content: foundRecord(shortlistMessage(matches, toolCtx), matches.map((m) => m.definition.name)), is_error: false }));
					results.push({
						type: "tool_result",
						tool_use_id: tu.id,
						content: shortlistMessage(matches, toolCtx),
					});
				}
				continue;
			}

			const key = isMaker(tu.name) ? keyOf(tu.name, tu.input ?? {}) : undefined;
			const before = key && !held.has(key) ? made.get(key) : undefined;
			if (key && before) {
				held.add(key);
				console.log(`tool ${tu.name} → held: exactly this was done ${before.at?.toISOString() ?? "in this reply"}`);
				const content = heldMessage(before, before.at ? `at ${clockTime(before.at, toolCtx.profile.timezone)}` : null, toolCtx.profile.user_name);
				calls.push({ ...recordOf(tu.name, tu.input ?? {}, { content, is_error: false }, isPrivate(tu.name)), result: content, held: true });
				results.push({ type: "tool_result", tool_use_id: tu.id, content });
				continue;
			}
			const r = await runTool(env, supabase, tu.name, tu.input ?? {}, extras);
			console.log(`tool ${tu.name} → ${r.is_error ? `error: ${r.content}` : "ok"}`);
			const done = recordOf(tu.name, tu.input ?? {}, r, isPrivate(tu.name), key);
			calls.push(done);
			if (done.key) made.set(done.key, { at: null, result: done.result });
			results.push({
				type: "tool_result",
				tool_use_id: tu.id,
				content: r.content,
				...(r.is_error ? { is_error: true } : {}),
			});
		}
		convo.push({ role: "user", content: results });
		// The next segment starts a fresh paragraph on the live stream, matching
		// how the segments are joined for the persisted reply below.
		if (spoken.length) onText?.("\n\n");
		response = await call();
		tally(response.usage, response.model);
	}

	const finalText = extractText(response.content).trim();
	if (finalText) spoken.push(finalText);

	// The loop above only runs a tool round on stop_reason "tool_use", so a
	// call the ceiling cut short has (rightly) not run. Say so, on the live
	// stream and in the saved reply — never let it pass for done.
	const cutOff = cutOffNote(response.stop_reason, response.content);
	if (cutOff) {
		console.error(`brain reply cut off at max_tokens (${BRAIN_MAX_OUTPUT_TOKENS}): ${cutOff}`);
		onText?.(spoken.length ? `\n\n${cutOff}` : cutOff);
		spoken.push(cutOff);
	}

	const reply = spoken.join("\n\n") || "(I got tangled looking that up — say that again?)";
	return { reply, cost };
}

// ── Serve-time identity dressing (Haven fork) ────────────────────────────────
// The repo ships neutral branding ("Haven OS" in index.html, the manifest and
// the login card); the Worker swaps in the configured house name at serve
// time, exactly the Décor injection pattern. auth.ts stays byte-identical —
// the login RESPONSE is transformed here, the login logic never is.

const escapeHtml = (s: string): string =>
	s
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");

/** Swap the neutral house name in a served HTML document. */
function dressHtmlIdentity(html: string, houseName: string): string {
	const safe = escapeHtml(houseName);
	return html
		.replaceAll("<title>Haven OS</title>", `<title>${safe}</title>`)
		.replaceAll('content="Haven OS"', `content="${safe}"`);
}

/** The login page, wearing the configured house name and the house's own look
 * (this-house.ts). Best-effort — a failed profile read serves the page without
 * the name rather than costing the front door. */
async function dressedLoginPage(env: Env, supabase: SupabaseClient): Promise<Response> {
	const page = frontDoor(await loginPage().text());
	const serve = (html: string) => new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
	try {
		const profile = await loadIdentityProfile(env, supabase);
		const safe = escapeHtml(profile.house_name);
		const html = page
			.replace(/<title>[^<]*<\/title>/, () => `<title>${safe}</title>`)
			.replace(/<h1>[^<]*<\/h1>/, () => `<h1>${safe}</h1>`);
		return serve(html);
	} catch (err) {
		console.error("login page identity dressing failed (serving plain):", err);
		return serve(page);
	}
}

// The router itself. It is wrapped by the catch-all at the foot of this file,
// which is what the Worker actually exports.
const handlers = {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const isApi = url.pathname.startsWith("/api/");

		// The gate is live in production only; the sandbox runs with no password.
		const enforceAuth = env.ENVIRONMENT === "production";

		// …so the sandbox has its own front door: it only answers the app (the
		// Vite address) and non-browser tools, never another website open in
		// the same browser. Before the preflight, so a foreign page's preflight
		// is refused too. The refusal carries no CORS headers. See sandbox.ts.
		if (!enforceAuth) {
			const refused = sandboxRefusal(request, (env as { DEV_ALLOWED_ORIGINS?: string }).DEV_ALLOWED_ORIGINS);
			if (refused) return Response.json({ ok: false, error: refused }, { status: 403 });
		}

		// Preflight.
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS });
		}

		// Fail loud, not silent, if the session secret was never set — otherwise
		// sessions would be signed with an empty, guessable key, with no clue why.
		// (VALE_PASSWORD is no longer required per se: a Haven install stores a
		// wizard-set hash instead — see setup.ts. Neither present = first-run.)
		if (enforceAuth && !env.SESSION_SECRET) {
			const msg =
				"This install is missing its SESSION_SECRET secret. Set it with: npx wrangler secret put SESSION_SECRET (or via the deploy screen).";
			return isApi
				? Response.json({ ok: false, error: msg }, { status: 500, headers: CORS })
				: new Response(msg, {
						status: 500,
						headers: { "Content-Type": "text/plain" },
					});
		}

		// A service-role client for the pre-gate paths (virgin detection, hash
		// login, identity-dressed shell). Construction is local and cheap — no
		// network until a query runs, so asset requests pay nothing for it.
		const gateDb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
			auth: { persistSession: false, autoRefreshToken: false },
		});

		// ── First-run wizard (Haven fork, 19 Jul 2026). Virgin = production, no
		// env password, no stored hash — our install (env password set) skips the
		// DB read entirely and can never present as virgin. While virgin, the
		// Worker serves the shell (the React wizard inside it) and the narrow
		// /api/setup surface; every other API answers 403. auth.ts untouched —
		// the wizard precedes the gate, it does not modify it. ─────────────────
		let setupRequiredNow = false;
		if (enforceAuth && !env.VALE_PASSWORD) {
			try {
				setupRequiredNow = await setupRequired(env, gateDb);
			} catch (err) {
				// Most likely asleep (Supabase pauses a quiet free project): say how to wake it (asleep.ts).
				return databaseAway(env.SUPABASE_URL, err, isApi, CORS);
			}
		}

		// The doorbell every boot rings: answers pre-gate on purpose (it reveals
		// only whether setup has run — the same fact the login page reveals).
		// A house being set up says more, to its owner (movingIn, below).
		if (request.method === "GET" && url.pathname === "/api/setup/status" && !setupRequiredNow) {
			return Response.json(
				{ ok: true, setup_required: false },
				{ headers: CORS },
			);
		}

		if (setupRequiredNow) {
			const handled = await movingIn(request, url, env, gateDb);
			if (handled) return handled;
			if (isApi) {
				return Response.json(
					{ ok: false, error: "This install needs first-run setup." },
					{ status: 403, headers: CORS },
				);
			}
			// Serve the shell so the wizard (inside the React app) renders. No
			// decor/identity dressing — a virgin house is neutral by definition.
			const res = await env.ASSETS.fetch(request);
			if ((res.headers.get("Content-Type") ?? "").includes("text/html")) {
				const headers = new Headers(res.headers);
				headers.set("Cache-Control", "no-cache");
				return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
			}
			return res;
		}

		// ── POST /api/login — the one route that works while logged out ────────
		if (request.method === "POST" && url.pathname === "/api/login") {
			let body: { password?: unknown };
			try {
				body = await request.json();
			} catch {
				return Response.json(
					{ ok: false, error: "Body must be JSON." },
					{ status: 400, headers: CORS },
				);
			}
			if (!enforceAuth) {
				return Response.json({ ok: true }, { headers: CORS });
			}
			// Too many wrong ones from here, and it isn't even checked (wrong-passwords.ts; off in our house).
			const waitLogin = await waitFor(gateDb, request, env.SESSION_SECRET);
			if (waitLogin) return Response.json({ ok: false, error: waitWords(waitLogin) }, { status: 429, headers: CORS });
			if (await checkHousePassword(env, gateDb, body.password)) {
				await rightOne(gateDb, request, env.SESSION_SECRET);
				return Response.json(
					{ ok: true },
					{ headers: { ...CORS, "Set-Cookie": await sessionCookie(env.SESSION_SECRET) } },
				);
			}
			const nowWait = await wrongOne(gateDb, request, env.SESSION_SECRET);
			if (nowWait) return Response.json({ ok: false, error: waitWords(nowWait) }, { status: 429, headers: CORS });
			return Response.json({ ok: false }, { status: 401, headers: CORS });
		}

		// ── POST /mcp — ChatJay's door (the Gallery's third). Sits BEFORE the
		// session gate because its caller is a connector, not a browser: it has no
		// cookie and never will. It carries its own lock instead — the
		// GALLERY_MCP_TOKEN bearer check inside handleMcp — so this placement
		// trades one gate for another, never removes one. auth.ts untouched. ─────
		if (url.pathname === "/mcp") {
			return handleMcp(request, env, ctx);
		}

		// ── A room's own outside doors (rooms.ts `outside`). Before the session
		// gate for the same reason as /mcp: whoever knocks has no cookie. Each
		// carries its own lock. ─────────────────────────────────────────────
		for (const room of HOUSE) {
			for (const door of room.outside ?? []) {
				const answer = await door(request, url, env, gateDb);
				if (answer) return answer;
			}
		}

		// The /mcp door's OAuth face (claude.ai's connector UI speaks only
		// OAuth): discovery metadata is public by spec; the authorize page
		// carries its own house-password check; codes and tokens verify
		// statelessly. Same lock, different handshake — also before the gate.
		if (url.pathname.startsWith("/.well-known/oauth-") || url.pathname.startsWith("/oauth/")) {
			return handleOAuth(request, env);
		}

		// ── The gate. Past here, the request is authenticated (or in dev). ─────
		// A valid-but-past-halfway token yields a renewal cookie, attached below to
		// the thread-heartbeat responses (/api/history + /api/message) — the
		// reliably-frequent authed JSON calls. Static-asset responses come back from
		// ASSETS with immutable headers, so they can't carry it; the heartbeat can.
		let renewCookie: string | null = null;
		if (enforceAuth) {
			const session = await sessionStatus(request, env.SESSION_SECRET);
			if (!session.valid) {
				return isApi
					? Response.json({ ok: false, error: "Not authorised." }, { status: 401, headers: CORS })
					: dressedLoginPage(env, gateDb);
			}
			if (session.renew) renewCookie = await sessionCookie(env.SESSION_SECRET);
		}

		// ── Request ids (request-ids.ts, Wave 3). A write that carries ?_rid= is
		// done at most once per id: asked again (a retry on flaky signal, a
		// second tap after "may not have saved"), it gets the first answer back
		// and nothing is made twice. Past the gate on purpose, so only someone
		// already in the house can have a remembered answer repeated. Never the
		// Fuse Box (its own lock comes next) and never the Front Room's message
		// (the brain's own path). The work itself is the rest of this router,
		// run on the same request with the id taken off.
		const rid = isApi ? requestIdOf(request.method, url) : null;
		if (rid && !url.pathname.startsWith("/api/fusebox/") && url.pathname !== "/api/message") {
			const plain = new URL(request.url);
			plain.searchParams.delete(RID_PARAM);
			const again = new Request(plain.toString(), request) as typeof request;
			return once(supabaseRequestIds(gateDb), rid, () => handlers.fetch(again, env, ctx), CORS);
		}

		// ── The Fuse Box side gate (v0.3 brief, Phase 1). Panel routes live past
		// the house gate above — you must already be *in* the house — and behind
		// a second, shorter lock: the same key, re-asked, minting a separate
		// 15-minute token (domain-separated from the house session; fusebox.ts).
		// Login and status are the only routes outside the lock. Locked 401s
		// carry `locked: true` so the client re-prompts for the panel key instead
		// of treating it as a dead house session and reloading. ─────────────────
		if (url.pathname.startsWith("/api/fusebox/")) {
			if (request.method === "POST" && url.pathname === "/api/fusebox/login") {
				let body: { password?: unknown };
				try {
					body = await request.json();
				} catch {
					return Response.json(
						{ ok: false, error: "Body must be JSON." },
						{ status: 400, headers: CORS },
					);
				}
				if (!enforceAuth) {
					// The sandbox runs open, matching the front door.
					return Response.json(
						{ ok: true, ttl_seconds: FUSEBOX_TTL_MS / 1000 },
						{ headers: CORS },
					);
				}
				const waitGate = await waitFor(gateDb, request, env.SESSION_SECRET);
				if (waitGate) return Response.json({ ok: false, error: waitWords(waitGate), locked: true }, { status: 429, headers: CORS });
				if (await checkHousePassword(env, gateDb, body.password)) {
					await rightOne(gateDb, request, env.SESSION_SECRET);
					return Response.json(
						{ ok: true, ttl_seconds: FUSEBOX_TTL_MS / 1000 },
						{ headers: { ...CORS, "Set-Cookie": await fuseboxCookie(env.SESSION_SECRET) } },
					);
				}
				const gateWait = await wrongOne(gateDb, request, env.SESSION_SECRET);
				if (gateWait) return Response.json({ ok: false, error: waitWords(gateWait), locked: true }, { status: 429, headers: CORS });
				return Response.json(
					{ ok: false, error: "Wrong key.", locked: true },
					{ status: 401, headers: CORS },
				);
			}

			const fusebox = enforceAuth
				? await fuseboxStatus(request, env.SESSION_SECRET)
				: { unlocked: true, remainingMs: FUSEBOX_TTL_MS };

			// The doorbell: reports lock state without needing the token (it's how
			// the client decides whether to prompt), so it answers 200 either way.
			if (request.method === "GET" && url.pathname === "/api/fusebox/status") {
				return Response.json(
					{
						ok: true,
						unlocked: fusebox.unlocked,
						remaining_seconds: Math.floor(fusebox.remainingMs / 1000),
					},
					{ headers: CORS },
				);
			}

			if (!fusebox.unlocked) {
				return Response.json(
					{ ok: false, error: "Fuse Box locked.", locked: true },
					{ status: 401, headers: CORS },
				);
			}

			// One service-role client for every circuit behind the side gate. Created
			// up here since the keys circuit's store-coordinate resolution (Haven
			// fork) reads preferences too.
			const fuseboxDb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
				auth: { persistSession: false, autoRefreshToken: false },
			});

			// Every circuit behind the lock, and the 404 when none of them answers.
			return handleFuseBox(request, url, env, fuseboxDb, CORS);
		}

		const supabase = createClient(
			env.SUPABASE_URL,
			env.SUPABASE_SERVICE_ROLE_KEY,
			{ auth: { persistSession: false, autoRefreshToken: false } },
		);

		// ── POST /api/message — talk to Jay. The server owns the thread now: the
		// client sends only the new message; history is loaded here (prod from
		// Supabase, dev from the module-scope thread), so two devices share one
		// conversation and a stale client can't overwrite Jay's canon. ─────────
		if (request.method === "POST" && url.pathname === "/api/message") {
			let body: { text?: unknown; photos?: unknown };
			try {
				body = await request.json();
			} catch {
				return Response.json(
					{ ok: false, error: "Body must be JSON." },
					{ status: 400, headers: CORS },
				);
			}
			const text = typeof body.text === "string" ? body.text.trim() : "";

			// Inbound photos (Inbound Images brief): optional refs to objects the
			// upload route already wrote. Validated hard — key shape, count, dims —
			// and head-checked against R2 below: never trust a client's keys into
			// the model blindly.
			let photos: PhotoAttachment[] = [];
			if (body.photos !== undefined) {
				if (!Array.isArray(body.photos) || body.photos.length > CHAT_PHOTO_MAX_PER_MESSAGE) {
					return Response.json(
						{
							ok: false,
							error: `photos must be an array of at most ${CHAT_PHOTO_MAX_PER_MESSAGE}.`,
						},
						{ status: 400, headers: CORS },
					);
				}
				for (const p of body.photos) {
					const key = (p as { key?: unknown } | null)?.key;
					const width = (p as { width?: unknown } | null)?.width;
					const height = (p as { height?: unknown } | null)?.height;
					if (typeof key !== "string" || !CHAT_PHOTO_KEY_RX.test(key)) {
						return Response.json(
							{ ok: false, error: "photos[].key is not a chat photo key." },
							{ status: 400, headers: CORS },
						);
					}
					const dimOk = (v: unknown) =>
						v === undefined || (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 10000);
					if (!dimOk(width) || !dimOk(height)) {
						return Response.json(
							{ ok: false, error: "photos[].width/height must be positive integers." },
							{ status: 400, headers: CORS },
						);
					}
					photos.push({
						key,
						...(width !== undefined ? { width: width as number } : {}),
						...(height !== undefined ? { height: height as number } : {}),
					});
				}
				if (new Set(photos.map((p) => p.key)).size !== photos.length) {
					return Response.json(
						{ ok: false, error: "photos[].key values must be unique." },
						{ status: 400, headers: CORS },
					);
				}
				// The cheap existence check: every key must already be in the bucket.
				const heads = await Promise.all(photos.map((p) => env.GALLERY.head(p.key)));
				const missing = heads.findIndex((h) => h === null);
				if (missing !== -1) {
					return Response.json(
						{ ok: false, error: `photo ${photos[missing].key} is not uploaded.` },
						{ status: 400, headers: CORS },
					);
				}
			}

			// Reject only when there is neither text nor photos — a photo with no
			// caption sends clean.
			if (!text && !photos.length) {
				return Response.json(
					{ ok: false, error: "No message to reply to." },
					{ status: 400, headers: CORS },
				);
			}

			// TODO(scene): derive include_scene from room context (Bedroom active /
			// explicit scene signal) per Memory Architecture §4. The front-end doesn't
			// send room context to /api/message yet, so default false until it does.
			const includeScene = false;
			const isProd = env.ENVIRONMENT === "production";

			// ── Pre-brain assembly. Everything that can fail with a clean HTTP status
			// happens BEFORE the stream opens — once we're streaming (200 + SSE) the
			// only way to report a failure is an in-band `error` event. So resolve
			// history and build the prompt here (dev from the module-scope thread,
			// prod from Supabase); brain output and reply-persistence stream below.
			let messages: BrainMessage[];
			let system: SystemPrompt;
			let made: Map<string, Made>;
			let conversationId = ""; // prod only
			let herId = ""; // prod only: her message's row, for what he did if the reply breaks off

			// The identity profile, read once and started now so it overlaps the
			// saves below. It carries the timezone the day dividers are drawn in
			// and the collapse-placeholder's name ("[photo Elle
			// sent]" here, the install's own user on Haven). A load failure
			// degrades to neutral (UTC days, neutral wording), never a 500.
			const profilePromise = loadIdentityProfile(env, supabase).catch(() => null);
			const historyTimeZone = async () => (await profilePromise)?.timezone ?? "UTC";
			const resolvePhotoUserName = async (historyHasPhotos: boolean) => {
				if (!historyHasPhotos) return "the user";
				return (await profilePromise)?.user_name ?? "the user";
			};
			// The exchange's clock: read once, so the Now line is the same on every
			// tool round of this reply.
			const exchangeNow = new Date();

			if (!isProd) {
				// Dev sandbox: persistence is off, so the module-scope thread stands in
				// as history — enough to give local chat short-term context.
				devThread.push({
					from: "elle",
					text,
					...(photos.length ? { photos } : {}),
					created_at: exchangeNow.toISOString(),
				});
				made = madeLately(devThread.map((m) => ({ ...m, at: parseTimestamp(m.created_at) })), exchangeNow);
				const photoUserName = await resolvePhotoUserName(
					devThread.some((m) => m.photos?.length),
				);
				messages = await hydratePhotoBlocks(
					toAnthropicMessages(
						devThread,
						RETRIEVAL_CONFIG.historyBufferMessages,
						photoUserName,
						await historyTimeZone(),
					),
					env.GALLERY,
					photoUserName,
				);
				try {
					system = await buildSystemPrompt(supabase, env, devThread.map((m) => m.text), includeScene, {
						now: exchangeNow,
						lastUserAt: previousUserMessageAt(devThread),
						historyTimes: windowTimes(devThread, RETRIEVAL_CONFIG.historyBufferMessages),
					});
				} catch (e) {
					devThread.pop(); // drop the unanswered turn so a retry doesn't double it
					return Response.json(
						{ ok: false, error: e instanceof Error ? e.message : String(e) },
						{ status: 500, headers: CORS },
					);
				}
			} else {
				// Production: Supabase owns the thread. Save Elle's turn FIRST — a brain
				// failure must never lose her words; on restore her message shows
				// unanswered, which is the truth. Unlike Jay's reply (best-effort below),
				// this save failing is a real error she should see.
				try {
					conversationId = await getOrCreateActiveConversation(supabase, "front_room");
					const hers = await saveMessage(
						supabase,
						conversationId,
						"elle",
						text,
						photos.length ? { photos } : undefined,
					);
					herId = hers.id;
				} catch (err) {
					return Response.json(
						{ ok: false, error: (err as Error).message },
						{ status: 500, headers: CORS },
					);
				}

				// Load the recent window (now including the just-saved turn) — the
				// brain's history buffer. Never the whole thread.
				let recentWindow: Awaited<ReturnType<typeof loadWindow>>;
				try {
					recentWindow = await loadWindow(
						supabase,
						conversationId,
						RETRIEVAL_CONFIG.historyBufferMessages,
					);
				} catch (err) {
					return Response.json(
						{ ok: false, error: (err as Error).message },
						{ status: 500, headers: CORS },
					);
				}
				const windowHistory = recentWindow.map((m): ClientMessage => ({
					from: m.from as "elle" | "jay",
					text: m.text,
					...(m.photos ? { photos: m.photos } : {}),
					created_at: m.created_at,
					did: m.did,
					unrecorded: m.unrecorded,
					unanswered: m.unanswered,
				}));
				made = madeLately(windowHistory.map((m) => ({ ...m, at: parseTimestamp(m.created_at) })), exchangeNow);
				const photoUserName = await resolvePhotoUserName(
					windowHistory.some((m) => m.photos?.length),
				);
				messages = await hydratePhotoBlocks(
					toAnthropicMessages(
						windowHistory,
						RETRIEVAL_CONFIG.historyBufferMessages,
						photoUserName,
						await historyTimeZone(),
					),
					env.GALLERY,
					photoUserName,
				);
				// The whole of what Jay knows before this conversation: static core +
				// always-on spine + memories retrieved for this exact moment + the clock.
				try {
					system = await buildSystemPrompt(supabase, env, recentWindow.map((m) => m.text), includeScene, {
						now: exchangeNow,
						lastUserAt: previousUserMessageAt(windowHistory),
						historyTimes: windowTimes(windowHistory, RETRIEVAL_CONFIG.historyBufferMessages),
					});
				} catch (err) {
					return Response.json(
						{ ok: false, error: (err as Error).message },
						{ status: 500, headers: CORS },
					);
				}
			}

			// ── Stream the reply as SSE. `delta` events carry text as it arrives, a
			// `status` event marks a tool round (the client swaps "…" for "looking that
			// up…"), and a final `done` carries created_at + cost. Persistence runs
			// after the stream via ctx.waitUntil (keeping the isolate alive for the
			// tail write). A mid-stream failure is an `error` event — the client keeps
			// the partial text, marks it local, and reconciles against the persisted
			// truth on the next history fetch.
			const { readable, writable } = new TransformStream();
			const writer = writable.getWriter();
			const encoder = new TextEncoder();
			const sse = (event: string, data: unknown) =>
				writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

			const streamTail = (async () => {
				const did: Round[] = [];
				let answered = false;
				try {
					const { reply, cost } = await runBrain(
						env,
						supabase,
						system,
						messages,
						(ev) => {
							if (ev.type === "delta") void sse("delta", { text: ev.text });
							else void sse("status", { label: ev.label });
						},
						// The one request-scoped extra a tool can need: generate_image's
						// pipeline outlives the tool round, and only ctx can carry it.
						{ waitUntil: (p) => ctx.waitUntil(p) },
						did,
						made,
					);
					answered = true;

					// Persist Jay's turn — best-effort: a storage hiccup logs but never
					// costs Elle the reply she's owed. created_at rides the done event so
					// the client can reconcile its optimistic bubble.
					let created_at = new Date().toISOString();
					if (!isProd) {
						devThread.push({ from: "jay", text: reply, created_at, did });
					} else {
						try {
							const saved = await saveMessage(supabase, conversationId, "jay", reply, { cost, did });
							created_at = saved.created_at;
							await touchConversation(supabase, conversationId);
						} catch (err) {
							console.error("Reply persistence failed (reply still streamed):", err);
						}
					}
					// `reply` rides along as a safety net: if a reply produced no text
					// deltas (e.g. the tangle fallback, which is synthesised rather than
					// streamed), the client can still render it from here.
					await sse("done", { created_at, cost, reply });
				} catch (e) {
					// Brain failure mid-stream. Dev drops the unanswered turn so a retry
					// doesn't double it; prod already saved Elle's, so it survives shown
					// unanswered. The partial (if any) stays on the client, marked local.
					if (!isProd) devThread.pop();
					// Something may already have been done, though. It's kept beside her
					// message, so he knows, and doesn't do it twice.
					else if (!answered && usedTools(did)) {
						await setMessageMetadata(supabase, herId, { ...(photos.length ? { photos } : {}), did_unanswered: did }).catch((err) => console.error("what he'd done before the reply broke off wasn't saved:", err));
					}
					await sse("error", { error: e instanceof Error ? e.message : String(e) });
				} finally {
					await writer.close();
				}
			})();
			ctx.waitUntil(streamTail);

			return new Response(readable, {
				headers: {
					...CORS,
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache, no-transform",
					...(renewCookie ? { "Set-Cookie": renewCookie } : {}),
				},
			});
		}

		// ── GET /api/history — restore the active Front Room conversation ──────
		// The thread heartbeat: the client refetches this on every load and
		// foreground, so it also carries the sliding-session renewal cookie. The
		// ?limit= (newest tail, capped) keeps the read path from growing forever.
		if (request.method === "GET" && url.pathname === "/api/history") {
			const historyHeaders = renewCookie ? { ...CORS, "Set-Cookie": renewCookie } : CORS;
			// Sandbox restores nothing — it has nothing to restore.
			if (env.ENVIRONMENT !== "production") {
				return Response.json({ ok: true, messages: [] }, { headers: historyHeaders });
			}
			const limit = Math.min(
				Math.max(Number(url.searchParams.get("limit")) || 200, 1),
				500,
			);
			try {
				const messages = await loadActiveConversationMessages(
					supabase,
					"front_room",
					limit,
				);
				return Response.json({ ok: true, messages }, { headers: historyHeaders });
			} catch (err) {
				return Response.json(
					{ ok: false, error: (err as Error).message },
					{ status: 500, headers: CORS },
				);
			}
		}

		// ── Every other room. Each answers its own addresses, or passes (routes/door.ts). ──
		for (const door of DOORS) {
			const answer = await door(request, url, env, supabase, CORS, { ctx, renewCookie });
			if (answer) return answer;
		}

		// Everything else: serve the built PWA from static assets.
		// (SPA fallback to index.html is handled by the assets config.)
		if (!isApi) {
			// HTML must never answer 304: a Not-Modified lets the browser reuse a
			// shell cached BEFORE the current theme, and the serve-time injection
			// below never gets a body to fill. Strip the conditional headers so
			// the shell always comes back 200 (it is ~3 KB; hashed assets keep
			// their conditional caching untouched).
			let assetRequest = request;
			if (
				request.method === "GET" &&
				(request.headers.get("Accept") ?? "").includes("text/html")
			) {
				const stripped = new Headers(request.headers);
				stripped.delete("If-None-Match");
				stripped.delete("If-Modified-Since");
				assetRequest = new Request(request.url, { method: "GET", headers: stripped });
			}
			const res = await env.ASSETS.fetch(assetRequest);
			if (isSpaFallbackForAsset(url.pathname, res.headers.get("Content-Type"))) {
				return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
			}
			// The service worker (and the manifest) must never get stuck behind
			// a cache TTL on itself, or a deploy can't replace it. no-cache means
			// the browser revalidates every time it checks for an update. The
			// manifest additionally wears the configured house name (Haven fork):
			// the repo bakes neutral "Haven OS", the Worker serves this house's.
			if (url.pathname === "/sw.js" || url.pathname === "/manifest.webmanifest") {
				const headers = new Headers(res.headers);
				headers.set("Cache-Control", "no-cache");
				if (url.pathname === "/manifest.webmanifest" && res.status === 200) {
					try {
						const profile = await loadIdentityProfile(env, gateDb);
						const manifest = JSON.parse(await res.text()) as Record<string, unknown>;
						manifest.name = profile.house_name;
						// short_name sits under a home-screen icon — launchers truncate
						// past ~12 characters (scratch-run F14: "Moonlight Bay" clips).
						// A long house name falls back to its first word, hard-capped.
						manifest.short_name =
							profile.house_name.length <= 12
								? profile.house_name
								: (profile.house_name.split(/\s+/)[0] ?? profile.house_name).slice(0, 12);
						headers.delete("Content-Length");
						headers.delete("ETag");
						headers.delete("Last-Modified");
						return new Response(JSON.stringify(manifest), {
							status: res.status,
							statusText: res.statusText,
							headers,
						});
					} catch (e) {
						console.error("manifest identity dressing failed (serving plain):", e);
						// res was consumed on the success path only if text() ran; refetch
						// to be safe rather than serving a drained body.
						const refetched = await env.ASSETS.fetch(assetRequest);
						return new Response(refetched.body, {
							status: refetched.status,
							statusText: refetched.statusText,
							headers,
						});
					}
				}
				return new Response(res.body, {
					status: res.status,
					statusText: res.statusText,
					headers,
				});
			}
			// The Décor circuit + identity dressing: fill the shell's empty
			// <style id="decor"> with the active theme, and swap the neutral house
			// name for the configured one, at serve time — so a themed, named
			// install paints right on the first frame. Navigations are NetworkOnly
			// in the service worker, so online loads always come through here; the
			// caching boundary is untouched (we transform the response, we never
			// cache anything new). Each pass is best-effort: a failed read serves
			// the shell undressed rather than not at all.
			if (
				request.method === "GET" &&
				res.status === 200 &&
				(res.headers.get("Content-Type") ?? "").includes("text/html")
			) {
				let html = await res.text();
				try {
					const active = await loadActiveDecor(env);
					if (active) {
						const bg = resolveDecor(active.tokens).colors["bg"].dark;
						html = injectDecor(html, decorCss(active.tokens), bg);
					}
				} catch (e) {
					console.error("decor shell injection failed:", e);
				}
				try {
					const profile = await loadIdentityProfile(env, gateDb);
					html = dressHtmlIdentity(html, profile.house_name);
				} catch (e) {
					console.error("shell identity dressing failed:", e);
				}
				const headers = new Headers(res.headers);
				headers.delete("Content-Length");
				// No validators on a dressed shell: an ETag here would bring the
				// 304 path back and freeze the theme into the browser cache.
				headers.delete("ETag");
				headers.delete("Last-Modified");
				headers.set("Cache-Control", "no-cache");
				return new Response(html, {
					status: res.status,
					statusText: res.statusText,
					headers,
				});
			}
			return res;
		}

		// No API route matched.
		return Response.json(
			{ ok: false, error: "Not found" },
			{ status: 404, headers: CORS },
		);
	},

	// ── The scheduled jobs (cron, every minute) ───────────────────────────────
	// Each room's are in the manifest (rooms.ts), with the minutes they're due.
	// The ones with a timetable start first, each in its own secret scope (a
	// key is read once per run); the every-minute ones run while they work; then
	// this waits for all of them. Each looks after its own failures.
	async scheduled(controller, given, _ctx): Promise<void> {
		const env = await homeEnv(given);
		// No database yet, in a house that makes its own: nothing else to do until it has one.
		if (!env.SUPABASE_URL) return whileWaiting(env);
		await knowThePlace(env);
		const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
			auth: { persistSession: false, autoRefreshToken: false },
		});
		const timed = JOBS.filter((job) => job.due?.(controller.scheduledTime)).map((job) => withSecretScope(() => job.run(env, supabase)));
		for (const job of JOBS) if (!job.due) await job.run(env, supabase);
		for (const running of timed) await running;
	},
} satisfies ExportedHandler<Env>;

// ── The catch-all (audit 4.12, Wave 3) ───────────────────────────────────────
// Anything a route throws and doesn't catch used to escape the Worker, and
// Cloudflare answered with its own HTML error page. It lands here instead and
// is answered as JSON the app can read (uncaught.ts). Routes that catch their
// own failures are unaffected.
export default {
	...handlers,
	async fetch(request, given, ctx): Promise<Response> {
		try {
			const env = await homeEnv(given);
			const early = await firstDay(request, env);
			if (early) return early;
			// Everything behind the app's addresses works in the house's own days,
			// and the page Claude connects through says whose house it is.
			if (request.method !== "OPTIONS" && /^\/(api|mcp|oauth)(\/|$)/.test(new URL(request.url).pathname)) await knowThePlace(env, ctx);
			return await handlers.fetch(request, env, ctx);
		} catch (err) {
			return uncaughtResponse(err, request, CORS);
		}
	},
} satisfies ExportedHandler<Env>;
