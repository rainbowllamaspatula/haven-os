/**
 * OpenRouter behind the door (Any Brain, step 3), against a pretend one that
 * misbehaves on purpose: still-working notes, errors half-way, a model that
 * won't be told which tool to use, no credit, a model that's gone. A
 * house that hasn't chosen is still on Anthropic, and that's in here too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { brainFrom, brainOf, isOpenRouterModel } from "../src/brain/choice";
import { fillForm, think, turnedDown } from "../src/brain/door";
import { QUIET_MS } from "../src/brain/openrouter";
import { BrainTrouble, openRouterTrouble } from "../src/brain/trouble";

const MODEL = "mistralai/mistral-5-flash";
const key = (v: string) => ({ get: async () => v });
const env = () => ({ SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_made_up", ANTHROPIC_API_KEY: key("an-anthropic-key"), OPENROUTER_API_KEY: key("an-openrouter-key") }) as unknown as Env;
const SYSTEM = { stable: "You are Robin.", volatile: "\n\nCalm today.", now: "It's noon." };
const TOOL = { name: "kitchen_list", description: "The list", input_schema: { type: "object" } };
const FORM = { model: "claude-haiku-4-5-20251001", maxTokens: 1024, system: "Decide.", content: "Are these the same?", form: { name: "record_judgment", description: "Record it", input_schema: { type: "object" } } };
const PICTURE = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };
let sent: Sent[];
let asked: string[];
let settings: { key: string; value: unknown }[] | "down";
let answers: (() => Response)[];

const ev = (e: Record<string, unknown>) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const stream = (...parts: string[]) => () => new Response(parts.join(""), { headers: { "Content-Type": "text/event-stream" } });
const no = (status: number, message: string, type = "api_error") => () => Response.json({ type: "error", error: { type, message } }, { status });
const filled = (input: object) => () => Response.json({ content: [{ type: "thinking", thinking: "hm" }, { type: "tool_use", id: "x", name: "record_judgment", input }], usage: {} });
const START = ev({ type: "message_start", message: { model: MODEL, usage: { input_tokens: 0, output_tokens: 0 } } });
const say = (text: string) => [ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }), ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }), ev({ type: "content_block_stop", index: 0 })].join("");
const END = ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 900, output_tokens: 12, cache_read_input_tokens: 300, cost: 0.00042 } }) + ev({ type: "message_stop" });

beforeEach(() => {
	sent = [];
	asked = [];
	answers = [];
	settings = [{ key: "brain.provider", value: { service: "openrouter" } }, { key: "brain.model", value: MODEL }];
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.host === "db.test") {
			asked.push(url.search);
			return settings === "down" ? Response.json({ message: "asleep" }, { status: 500 }) : Response.json(settings);
		}
		sent.push({ url: url.toString(), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
		const next = answers.shift();
		if (!next) throw new Error("the script ran out");
		return next();
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const chat = async (e = env(), messages: Parameters<typeof think>[3] = [{ role: "user", content: "hello" }], onText?: (s: string) => void) => think(e, await brainOf(e), SYSTEM, messages, [TOOL], onText);
const trouble = async (work: Promise<unknown>) => work.then(() => null, (e: unknown) => e as BrainTrouble);

describe("who does the thinking", () => {
	it("no service chosen is Anthropic, with the default for a bad or missing model", () => {
		expect(brainFrom(undefined, undefined)).toEqual({ service: "anthropic", model: "claude-sonnet-4-6" });
		expect(brainFrom(null, "claude-opus-5-5")).toEqual({ service: "anthropic", model: "claude-opus-5-5" });
		expect(brainFrom({ service: "anthropic" }, MODEL)).toEqual({ service: "anthropic", model: "claude-sonnet-4-6" });
	});

	it("OpenRouter with a model, and what's known about it", () => {
		expect(brainFrom({ service: "openrouter" }, MODEL)).toEqual({ service: "openrouter", model: MODEL, sees: true, forces: true });
		expect(brainFrom({ service: "openrouter", sees: false, forces: false }, MODEL)).toMatchObject({ sees: false, forces: false });
	});

	it("anywhere but Anthropic, it never guesses", () => {
		for (const model of [undefined, "claude-opus-5-5", "two words/x", "/x", "x/"]) expect(() => brainFrom({ service: "openrouter" }, model)).toThrow("No OpenRouter model is chosen");
		expect(() => brainFrom({ service: "somebody-new" }, MODEL)).toThrow("doesn't know the service");
	});

	it("takes OpenRouter's names as they come", () => {
		for (const m of [MODEL, "anthropic/claude-opus-5.5", "~anthropic/claude-sonnet-latest", "meta-llama/llama-5:free", "z-ai/glm-5.3-flash"]) expect([m, isOpenRouterModel(m)]).toEqual([m, true]);
	});

	it("asks the database once a request, for both settings together", async () => {
		const e = env();
		await Promise.all([brainOf(e), brainOf(e)]);
		await brainOf(e);
		expect(asked).toHaveLength(1);
		expect(decodeURIComponent(asked[0])).toContain("key=in.(brain.model,brain.provider)");
		await brainOf(env());
		expect(asked).toHaveLength(2);
	});

	it("if the settings can't be read, it stops: it doesn't send the message to the wrong company", async () => {
		settings = "down";
		expect(await trouble(brainOf(env()))).toBeInstanceOf(BrainTrouble);
		expect(sent).toHaveLength(0);
	});
});

describe("a house on Anthropic that could choose, and hasn't", () => {
	it("sends what it always did, to where it always did", async () => {
		settings = [{ key: "brain.model", value: "claude-opus-5-5" }];
		answers = [stream(START, say("Hello."), END)];
		await chat();
		expect(sent[0].url).toBe("https://api.anthropic.com/v1/messages");
		expect(sent[0].headers.get("x-api-key")).toBe("an-anthropic-key");
		expect(sent[0].body.model).toBe("claude-opus-5-5");
		expect(sent[0].body).not.toHaveProperty("provider");
	});

	it("its forms keep their own fixed models", async () => {
		settings = [];
		answers = [filled({ same_fact: true })];
		expect(await fillForm(env(), "confirm", FORM)).toEqual({ same_fact: true });
		expect(sent[0].body).toMatchObject({ model: FORM.model, max_tokens: 1024, system: "Decide.", tool_choice: { type: "tool" } });
	});
});

describe("the chat, through OpenRouter", () => {
	it("goes to OpenRouter with its own key, the owner's model, and never to a company that keeps messages", async () => {
		answers = [stream(": OPENROUTER PROCESSING\n\n", START, say("Hello."), END)];
		const heard: string[] = [];
		const out = await chat(env(), undefined, (s) => heard.push(s));
		expect(sent[0].url).toBe("https://openrouter.ai/api/v1/messages");
		expect(sent[0].headers.get("authorization")).toBe("Bearer an-openrouter-key");
		expect(sent[0].headers.get("x-api-key")).toBeNull();
		expect(JSON.stringify([...sent[0].headers, sent[0].body])).not.toContain("an-anthropic-key");
		expect(sent[0].body).toMatchObject({ model: MODEL, max_tokens: 16000, stream: true, provider: { data_collection: "deny" } });
		expect(heard).toEqual(["Hello."]);
		expect(out.usage).toEqual({ input_tokens: 900, output_tokens: 12, cache_read_input_tokens: 300, cache_creation_input_tokens: undefined, usd: 0.00042 });
	});

	it("a model that can't see is told there was a picture, hers or a tool's", async () => {
		settings = [{ key: "brain.provider", value: { service: "openrouter", sees: false } }, { key: "brain.model", value: MODEL }];
		answers = [stream(START, say("I can't see it."), END)];
		await chat(env(), [
			{ role: "user", content: [PICTURE, { type: "text", text: "what's this?" }] },
			{ role: "assistant", content: [{ type: "tool_use", id: "a", name: "view_gallery", input: {} }] },
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "A boat" }, PICTURE] }] },
		]);
		expect(JSON.stringify(sent[0].body)).not.toContain('"type":"image"');
		expect(JSON.stringify(sent[0].body).match(/you can't see pictures/g)).toHaveLength(2);
		expect(JSON.stringify(sent[0].body)).toContain("A boat");
	});

	it("words for what went wrong, and what to do about it", async () => {
		for (const [answer, kind, words] of [
			[no(401, "Invalid API key", "authentication_error"), "key", "didn't accept the key"],
			[no(402, "This request requires more credits, or fewer max_tokens. You requested up to 16000 tokens, but can only afford 800"), "credit", "isn't enough OpenRouter credit for Robin to answer"],
			[no(403, "Key limit exceeded (total limit)"), "credit", "isn't enough OpenRouter credit"],
			[no(404, "No endpoints found for made/up"), "gone", "This model has gone from OpenRouter"],
			[no(400, "made/up is not a valid model ID"), "gone", "This model has gone"],
			[no(404, "No endpoints found matching your data policy"), "private", "without keeping the messages, so Lantern House won't use it"],
			[no(429, "Rate limit exceeded", "rate_limit_error"), "busy", "Try again in a minute"],
			[no(529, "Provider is temporarily overloaded", "overloaded_error"), "busy", "Try again in a minute"],
			[no(400, "messages.3: not like that"), "refused", "OpenRouter couldn't answer (400). messages.3: not like that"],
		] as const) {
			answers = [answer];
			const e = await trouble(chat());
			expect([kind, e?.kind, e?.message]).toEqual([kind, kind, expect.stringContaining(words)]);
		}
		expect(sent).toHaveLength(9); // Nothing was tried again, and nothing went anywhere else.
		expect(new Set(sent.map((s) => new URL(s.url).host))).toEqual(new Set(["openrouter.ai"]));
	});

	it("a conversation it turns down can go again as words alone, as on Anthropic", () => {
		expect(turnedDown(openRouterTrouble(400, "{}"))).toBe(true);
		expect(turnedDown(new Error("Anthropic 400: no"))).toBe(true);
		// The first of these is word for word what the real one said, 20 Dec 2026.
		for (const e of [openRouterTrouble(400, JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "made-up/never-was-a-model is not a valid model ID", error_type: "invalid_request" } })), openRouterTrouble(402, "{}"), openRouterTrouble(404, "{}"), new Error("Anthropic 500: 400"), null]) expect(turnedDown(e)).toBe(false);
	});

	it("an error half-way through says which kind it was", async () => {
		answers = [stream(START, say("I was just"), ev({ type: "error", error: { type: "overloaded_error", message: "Provider is temporarily overloaded", error_type: "provider_overloaded" } }))];
		expect((await trouble(chat()))?.kind).toBe("busy");
	});

	it("gives up on a model that only says it's still working", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		let n = 0;
		answers = [
			() =>
				new Response(
					new ReadableStream({
						pull(c) {
							if (++n === 1) return c.enqueue(new TextEncoder().encode(START));
							vi.setSystemTime(Date.now() + 10_000);
							c.enqueue(new TextEncoder().encode(n % 2 ? ": OPENROUTER PROCESSING\n\n" : ev({ type: "ping" })));
						},
					}),
					{ headers: { "Content-Type": "text/event-stream" } },
				),
		];
		expect((await trouble(chat()))?.kind).toBe("busy");
		expect(n * 10_000).toBeLessThan(QUIET_MS * 1.5);
	});

	it("doesn't give up on a slow one that is thinking", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const parts = [START, ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }), ...Array.from({ length: 30 }, () => ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm " } })), ev({ type: "content_block_stop", index: 0 }), say("Got it.").replaceAll('"index":0', '"index":1'), END];
		answers = [
			() =>
				new Response(
					new ReadableStream({
						pull(c) {
							const p = parts.shift();
							if (!p) return c.close();
							vi.setSystemTime(Date.now() + 10_000);
							c.enqueue(new TextEncoder().encode(p));
						},
					}),
				),
		];
		expect((await chat()).content.map((b) => b.type)).toEqual(["thinking", "text"]);
	});
});

describe("the three forms, through OpenRouter", () => {
	it("the owner's model fills them in, with room to think first", async () => {
		answers = [filled({ same_fact: true })];
		expect(await fillForm(env(), "confirm", FORM)).toEqual({ same_fact: true });
		expect(sent[0].body).toMatchObject({ model: MODEL, max_tokens: 8000, system: "Decide.", tool_choice: { type: "tool", name: "record_judgment" }, provider: { data_collection: "deny" } });
	});

	it("one that won't be told which tool to use is asked normally", async () => {
		answers = [no(404, "No endpoints found that support the provided 'tool_choice' value"), filled({ same_fact: false })];
		expect(await fillForm(env(), "confirm", FORM)).toEqual({ same_fact: false });
		expect(sent[1].body.tool_choice).toEqual({ type: "auto" });
		expect(sent[1].body.system).toContain("Answer by using the record_judgment tool");
	});

	it("and straight away, when that's already known", async () => {
		settings = [{ key: "brain.provider", value: { service: "openrouter", forces: false } }, { key: "brain.model", value: MODEL }];
		answers = [filled({ same_fact: false })];
		await fillForm(env(), "confirm", FORM);
		expect(sent).toHaveLength(1);
		expect(sent[0].body.tool_choice).toEqual({ type: "auto" });
	});

	it("any other refusal isn't tried again", async () => {
		answers = [no(402, "insufficient credits")];
		expect((await trouble(fillForm(env(), "confirm", FORM)))?.kind).toBe("credit");
		expect(sent).toHaveLength(1);
	});
});
