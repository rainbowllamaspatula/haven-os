/**
 * Anthropic's own format, the Messages API: how a request is put together, sent
 * and read back. Moved here word for word from index.ts, tools.ts, voice.ts and
 * gallery.ts (Any Brain, step 2); test/proof/four-requests.spec.ts holds the
 * photograph that shows nothing changed. OpenRouter speaks it too
 * (openrouter.ts), with a few things of its own added.
 */
import { fetchStreaming, fetchWithTimeout } from "../http";
import type { SystemPrompt } from "../prompt";
import type { ToolDefinition } from "../tool-types";
import type { BrainAnswer, BrainMessage, Block, Usage } from "./shapes";

/** Who's being asked: the address, the key, and whose patience (http.ts) and name to use. */
export type Service = {
	url: string;
	headers: Record<string, string>;
	name: string;
	/** Anything else it wants told with every request. Anthropic: nothing. */
	extra?: Record<string, unknown>;
};

/** The whole of a chat request, before it's put in this format. */
export type Chat = { model: string; maxTokens: number; system: SystemPrompt; messages: BrainMessage[]; tools: ToolDefinition[] };

/** A form to be filled in: the model has to use this one tool, and what it passes is the answer. */
export type Form = { model: string; maxTokens: number; system: string; content: string | Block[]; form: ToolDefinition; /** For a model that won't be told which tool to use: it's only offered. */ ask?: "normally" };

const HEADERS = { "anthropic-version": "2023-06-01", "content-type": "application/json" };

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
export async function sendChat(service: Service, { model, maxTokens, system, messages, tools: activeTools }: Chat): Promise<Response> {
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
	// fetchStreaming, not fetchWithTimeout: the 60s is the longest silence
	// allowed, not the length of the reply — a long write takes longer than
	// a minute and must be allowed to finish (see http.ts).
	return fetchStreaming(service.url, {
		method: "POST",
		headers: { ...service.headers, ...HEADERS },
		body: JSON.stringify({
			model,
			max_tokens: maxTokens,
			system: systemBlocks,
			messages: wireMessages,
			tools,
			stream: true,
			...service.extra,
		}),
	}, { service: service.name });
}

/** Ask for a form, all at once (no stream). */
export async function sendForm(service: Service, { model, maxTokens, system, content, form, ask }: Form): Promise<Response> {
	return fetchWithTimeout(service.url, {
		method: "POST",
		headers: { ...service.headers, ...HEADERS },
		body: JSON.stringify({
			model,
			max_tokens: maxTokens,
			system,
			messages: [{ role: "user", content }],
			tools: [form],
			tool_choice: ask === "normally" ? { type: "auto" } : { type: "tool", name: form.name },
			...service.extra,
		}),
	}, { service: service.name });
}

/** What was put in the form, or undefined if it came back without one. */
export async function readForm(res: Response): Promise<Record<string, unknown> | undefined> {
	const data = (await res.json()) as { content?: { type: string; input?: Record<string, unknown> }[] };
	return (data.content ?? []).find((b) => b.type === "tool_use")?.input;
}

/** What's different about reading a service that only speaks like Anthropic. */
export type OtherReader = {
	/** The longest it may go with nothing but "still working" notes, in ms, and what to throw then. */
	quietMs: number;
	wentQuiet: () => Error;
	/** What an error half-way through means. */
	broke: (said: string) => Error;
};

// Consume the Messages API SSE stream into the same {content, stop_reason, usage,
// model} shape the blocking path returned. Text deltas go to onText as they land;
// tool_use blocks accumulate their partial_json and parse on content_block_stop.
// usage is stitched from message_start (input + cache tokens) and message_delta
// (output tokens) so the cost tally is identical to the non-streamed reply.
export async function readAnthropicStream(
	res: Response,
	onText?: (delta: string) => void,
	other?: OtherReader,
): Promise<BrainAnswer> {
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
				// Others only know what went in once it's over, and some say what it cost.
				if (other && u) {
					const all = u as Usage & { cost?: unknown };
					usage.input_tokens = all.input_tokens ?? usage.input_tokens;
					usage.cache_read_input_tokens = all.cache_read_input_tokens ?? usage.cache_read_input_tokens;
					usage.cache_creation_input_tokens = all.cache_creation_input_tokens ?? usage.cache_creation_input_tokens;
					if (typeof all.cost === "number") usage.usd = all.cost;
				}
				break;
			}
			case "error":
				throw other ? other.broke(JSON.stringify({ error: ev.error })) : new Error(`Anthropic stream error: ${JSON.stringify(ev.error)}`);
		}
	};

	let heard = Date.now();
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		if (other && Date.now() - heard > other.quietMs) {
			void reader.cancel().catch(() => {});
			throw other.wentQuiet();
		}
		buffer += decoder.decode(value, { stream: true });
		let sep: number;
		while ((sep = buffer.indexOf("\n\n")) !== -1) {
			const frame = buffer.slice(0, sep);
			buffer = buffer.slice(sep + 2);
			const dataLine = frame.split("\n").find((l) => l.startsWith("data:"));
			if (!dataLine) continue;
			const json = dataLine.slice(5).trim();
			if (!json || (other && json === "[DONE]")) continue;
			const ev = JSON.parse(json) as Record<string, unknown>;
			if (ev.type !== "ping") heard = Date.now();
			handle(ev);
		}
	}

	return { content: blocks.filter(Boolean), stop_reason, usage, model, ...(garbled.size ? { garbled } : {}) };
}
