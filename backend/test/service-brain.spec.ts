/**
 * The OpenAI style behind the door (Any Brain, step 4), against a pretend
 * service that misbehaves every way the real ones are known to: pieces out of
 * order, missing ids, garbled calls, settings it doesn't know, a web page where
 * an answer should be.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/this-house", async (real) => ({ ...(await real<typeof import("../src/this-house")>()), otherBrainKey: async () => "a-service-key" }));

import { serviceAddress } from "../src/brain/address";
import { brainFrom, brainOf, isServiceModel } from "../src/brain/choice";
import { fillForm, think, turnedDown } from "../src/brain/door";
import { QUIET_MS } from "../src/brain/elsewhere";
import type { BrainMessage } from "../src/brain/shapes";
import { serviceTrouble, type BrainTrouble } from "../src/brain/trouble";

const key = (v: string) => ({ get: async () => v });
const env = () => ({ SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_made_up", ANTHROPIC_API_KEY: key("an-anthropic-key"), OPENROUTER_API_KEY: key("an-openrouter-key") }) as unknown as Env;
const SYSTEM = { stable: "You are Robin.", volatile: "\n\nCalm today.", now: "\n\nIt's noon." };
const TOOL = { name: "kitchen_list", description: "The list", input_schema: { type: "object", properties: { label: { type: "string" } } } };
const FORM = { model: "claude-haiku-4-5-20251001", maxTokens: 1024, system: "Decide.", content: "Are these the same?", form: { name: "record_judgment", description: "Record it", input_schema: { type: "object" } } };
const PICTURE = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
const BASE = "https://api.service.com/v1";

type Msg = { role: string; content: unknown; tool_calls?: { id: string; function: { name: string; arguments: string }; [k: string]: unknown }[]; tool_call_id?: string; [k: string]: unknown };
type Sent = { url: string; headers: Headers; redirect?: string; body: Record<string, unknown> & { messages: Msg[] } };
let sent: Sent[];
let asked: number;
let settings: { key: string; value: unknown }[];
let answers: (() => Response)[];
let n = 0;

/** A service of its own for each test, so what's learned about one doesn't carry over. */
const use = (more: object = {}) => {
	settings = [{ key: "brain.provider", value: { service: "other", name: "Sparrow", base: BASE, ...more } }, { key: "brain.model", value: `sparrow-${++n}` }];
};

const sse = (...parts: string[]) => () => new Response(parts.join(""), { headers: { "Content-Type": "text/event-stream" } });
const ev = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
const d = (delta: object, finish_reason: string | null = null, more: object = {}) => ev({ model: "sparrow", choices: [{ index: 0, delta, finish_reason }], ...more });
const DONE = "data: [DONE]\n\n";
const no = (status: number, body: unknown) => () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const err = (status: number, message: string) => no(status, { error: { message } });
const whole = (message: object, finish_reason = "stop") => () => Response.json({ model: "sparrow", choices: [{ message, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
const call = (index: number | undefined, id: string | undefined, name: string | undefined, args: unknown, more: object = {}) => ({ ...(index === undefined ? {} : { index }), ...(id ? { id } : {}), type: "function", function: { ...(name ? { name } : {}), arguments: args }, ...more });
const slowly = (parts: string[]) => () =>
	new Response(
		new ReadableStream({
			pull(c) {
				const p = parts.shift();
				if (p === undefined) return c.close();
				vi.setSystemTime(Date.now() + 10_000);
				c.enqueue(new TextEncoder().encode(p));
			},
		}),
		{ headers: { "Content-Type": "text/event-stream" } },
	);

beforeEach(() => {
	sent = [];
	asked = 0;
	answers = [];
	use();
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.host === "db.test") {
			asked++;
			return Response.json(settings);
		}
		sent.push({ url: url.toString(), headers: new Headers(init?.headers), redirect: init?.redirect, body: JSON.parse(String(init?.body)) as Sent["body"] });
		const next = answers.shift();
		if (!next) throw new TypeError("nobody there");
		return next();
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const HELLO: BrainMessage[] = [{ role: "user", content: "hello" }];
const chat = async (messages = HELLO, onText?: (s: string) => void) => {
	const e = env();
	return think(e, await brainOf(e), SYSTEM, messages, [TOOL], onText);
};
const trouble = async (work: Promise<unknown>) => work.then(() => null, (e: unknown) => e as BrainTrouble);
const calls = (a: { content: { type: string; [k: string]: unknown }[] }) => a.content.filter((b) => b.type === "tool_use").map((b) => [b.name, b.input]);

describe("the address", () => {
	it("is kept the same way however it was pasted", () => {
		for (const typed of [BASE, `${BASE}/`, ` ${BASE}/chat/completions `, `${BASE}/chat/completions/`, `${BASE}?a=b#c`]) expect(serviceAddress(typed)).toEqual({ ok: true, base: BASE });
		expect(serviceAddress("https://api.deepseek.com")).toEqual({ ok: true, base: "https://api.deepseek.com" });
		expect(serviceAddress("https://ai.mine.org:8443/openai/v1")).toEqual({ ok: true, base: "https://ai.mine.org:8443/openai/v1" });
	});

	it("has to be https, public, and only an address", () => {
		for (const bad of ["", null, 7, "api.service.com", "http://api.service.com/v1", "https://me:secret@api.service.com", "https://localhost:11434/v1", "https://192.168.1.20/v1", "https://10.0.0.5", "https://0x7f000001/", "https://2130706433/", "https://[::1]/v1", "https://ollama/v1", "https://pc.local/v1", "https://nas.home.arpa", "https://pc.local./v1", "file:///etc/passwd"]) expect([bad, serviceAddress(bad).ok]).toEqual([bad, false]);
	});
});

describe("who does the thinking", () => {
	it("another service, with its name, address and model", () => {
		expect(brainFrom({ service: "other", name: " Sparrow ", base: `${BASE}/` }, "sparrow-large")).toEqual({ service: "other", name: "Sparrow", base: BASE, model: "sparrow-large", sees: true, forces: true });
		expect(brainFrom({ service: "other", base: BASE, sees: false }, "m")).toMatchObject({ name: "api.service.com", sees: false });
	});

	it("never with an address that isn't safe, even a saved one, or with no model", () => {
		expect(() => brainFrom({ service: "other", base: "http://api.service.com" }, "m")).toThrow("https://");
		for (const model of [undefined, "", " x", "a\nb"]) expect(() => brainFrom({ service: "other", base: BASE }, model)).toThrow("No model is chosen");
		expect(isServiceModel("accounts/fireworks/models/x 70B")).toBe(true);
	});
});

describe("what it's sent", () => {
	it("goes to its own address, with its own key, and follows nobody anywhere else", async () => {
		answers = [sse(d({ content: "Hello." }), d({}, "stop"), DONE)];
		await chat();
		expect(sent[0].url).toBe(`${BASE}/chat/completions`);
		expect(sent[0].headers.get("authorization")).toBe("Bearer a-service-key");
		expect(sent[0].redirect).toBe("manual");
		for (const other of ["an-anthropic-key", "an-openrouter-key"]) expect(JSON.stringify([...sent[0].headers, sent[0].body])).not.toContain(other);
		expect(sent[0].body).toEqual({
			model: `sparrow-${n}`,
			messages: [{ role: "system", content: "You are Robin.\n\nCalm today.\n\nIt's noon." }, { role: "user", content: "hello" }],
			tools: [{ type: "function", function: { name: "kitchen_list", description: "The list", parameters: TOOL.input_schema } }],
			max_tokens: 16000,
			stream: true,
			stream_options: { include_usage: true },
		});
		expect(asked).toBe(1);
	});

	it("OpenRouter's own address still means companies that don't keep the messages", async () => {
		use({ base: "https://openrouter.ai/api/v1" });
		answers = [sse(d({ content: "Hi." }, "stop"), DONE)];
		await chat();
		expect(sent[0].body.provider).toEqual({ data_collection: "deny" });
	});

	it("each result in a message of its own, failures marked, and pictures after them", async () => {
		answers = [sse(d({ content: "Right." }, "stop"), DONE)];
		await chat([
			{ role: "user", content: [{ type: "text", text: "— Sunday —" }, PICTURE, { type: "text", text: "what's this?" }] },
			{ role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "did_6cded5a3-39fb-4a27-b4e3-fe2aa5e42d24_0", name: "view_gallery", input: { count: 1 } }, { type: "tool_use", id: "theirs", name: "ha_turn_off", input: {} }] },
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "did_6cded5a3-39fb-4a27-b4e3-fe2aa5e42d24_0", content: [{ type: "text", text: "A boat" }, PICTURE] }, { type: "tool_result", tool_use_id: "theirs", content: "No answer.", is_error: true }] },
			{ role: "assistant", content: "It's a boat." },
			{ role: "user", content: "thanks" },
		]);
		const m = sent[0].body.messages.slice(1);
		expect(m.map((x) => x.role)).toEqual(["user", "assistant", "tool", "tool", "user", "assistant", "user"]);
		expect(m[0].content).toEqual([{ type: "text", text: "— Sunday —" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }, { type: "text", text: "what's this?" }]);
		expect(m[1].tool_calls!.map((c) => c.id)).toEqual(["call00000", "theirs"]);
		expect(m[1].tool_calls![0].function).toEqual({ name: "view_gallery", arguments: '{"count":1}' });
		expect([m[2], m[3]]).toEqual([{ role: "tool", tool_call_id: "call00000", content: "A boat" }, { role: "tool", tool_call_id: "theirs", content: "Error: No answer." }]);
		expect(JSON.stringify(m[4].content)).toContain("image_url");
	});

	it("a model that can't see is told there was a picture", async () => {
		use({ sees: false });
		answers = [sse(d({ content: "I can't see it." }, "stop"), DONE)];
		await chat([{ role: "user", content: [PICTURE, { type: "text", text: "what's this?" }] }]);
		expect(JSON.stringify(sent[0].body)).not.toContain("image_url");
		expect(sent[0].body.messages[1].content).toContain("you can't see pictures");
	});
});

describe("putting an answer together", () => {
	it("words as they come, and what it used", async () => {
		answers = [sse(": still working\n\n", d({ role: "assistant", content: "" }), d({ content: "Oat " }), d({ content: "milk." }), d({}, "stop"), ev({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 300 } } }), DONE)];
		const heard: string[] = [];
		const a = await chat(HELLO, (s) => heard.push(s));
		expect(heard).toEqual(["Oat ", "milk."]);
		expect(a).toEqual({ content: [{ type: "text", text: "Oat milk." }], stop_reason: "end_turn", usage: { input_tokens: 600, output_tokens: 12, cache_read_input_tokens: 300 }, model: "sparrow" });
	});

	it("two calls in pieces, mixed together, one with no id, and called finished", async () => {
		answers = [sse(d({ tool_calls: [call(0, "a", "kitchen_list", '{"la')] }), d({ tool_calls: [call(1, undefined, "kitchen_list", "")] }), d({ tool_calls: [call(1, undefined, undefined, '{"label":"Eggs"}'), call(0, undefined, undefined, 'bel":"Milk"}')] }), d({}, "stop"), DONE)];
		const a = await chat();
		expect(a.stop_reason).toBe("tool_use");
		expect(calls(a)).toEqual([["kitchen_list", { label: "Milk" }], ["kitchen_list", { label: "Eggs" }]]);
		const ids = a.content.map((b) => b.id);
		expect(new Set(ids).size).toBe(2);
		// The one it made up goes out and comes back as the same nine letters.
		answers = [sse(d({ content: "Both on." }, "stop"), DONE)];
		await chat([...HELLO, { role: "assistant", content: a.content }, { role: "user", content: ids.map((id) => ({ type: "tool_result", tool_use_id: id, content: "ok" })) }]);
		expect(sent[1].body.messages.slice(-2).map((m) => m.tool_call_id)).toEqual(sent[1].body.messages.at(-3)!.tool_calls!.map((c) => c.id));
		expect(sent[1].body.messages.at(-1)!.tool_call_id).toMatch(/^[A-Za-z0-9]{9}$/);
	});

	it("calls with no numbers at all, and details that aren't text", async () => {
		answers = [sse(d({ tool_calls: [call(undefined, "a", "kitchen_list", '{"label":')] }), d({ tool_calls: [call(undefined, undefined, undefined, '"Milk"}')] }), d({ tool_calls: [call(undefined, "b", "kitchen_list", { label: "Eggs" })] }, "tool_calls"), DONE)];
		expect(calls(await chat())).toEqual([["kitchen_list", { label: "Milk" }], ["kitchen_list", { label: "Eggs" }]]);
	});

	it("a garbled call is marked, so it never runs with nothing filled in", async () => {
		answers = [sse(d({ tool_calls: [call(0, "a", "kitchen_list", '{"label": Milk')] }, "tool_calls"), DONE)];
		const a = await chat();
		expect([...a.garbled!]).toEqual(["a"]);
	});

	it("cut off by the limit is said to be, and its call doesn't count as asked for", async () => {
		answers = [sse(d({ tool_calls: [call(0, "a", "kitchen_list", '{"label":"Mi')] }, "length"), DONE)];
		expect((await chat()).stop_reason).toBe("max_tokens");
	});

	it("an answer that stops in the middle doesn't pass for a whole one", async () => {
		answers = [sse(d({ content: "I was just" }))];
		expect((await trouble(chat()))?.kind).toBe("busy");
	});

	it("a service that answers all at once is understood too", async () => {
		answers = [whole({ content: "Hello.", tool_calls: [call(undefined, "a", "kitchen_list", "{}"), call(undefined, "b", "kitchen_list", "{}")] })];
		const a = await chat();
		expect(a.content.map((b) => b.type)).toEqual(["text", "tool_use", "tool_use"]);
	});
});

describe("thinking goes back the way it came, and the owner never sees it", () => {
	const again = async (...parts: string[]) => {
		const heard: string[] = [];
		answers = [sse(...parts, d({ tool_calls: [call(0, "a", "kitchen_list", "{}", { extra_content: { google: { thought_signature: "sig" } } })] }, "tool_calls"), DONE), sse(d({ content: "Done." }, "stop"), DONE)];
		const a = await chat(HELLO, (s) => heard.push(s));
		await chat([...HELLO, { role: "assistant", content: a.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] }]);
		expect(heard.join("")).toBe("On it.");
		return sent[1].body.messages[2];
	};

	it("as a field beside the words (DeepSeek), and with Google's mark on the call", async () => {
		const m = await again(d({ reasoning_content: "She wants " }), d({ reasoning_content: "milk." }), d({ content: "On it." }));
		expect(m).toMatchObject({ reasoning_content: "She wants milk.", content: "On it." });
		expect(m.tool_calls![0].extra_content).toEqual({ google: { thought_signature: "sig" } });
	});

	it("as numbered pieces (OpenRouter)", async () => {
		const m = await again(d({ reasoning: "She ", reasoning_details: [{ type: "reasoning.text", index: 0, text: "She " }] }), d({ reasoning: "does.", reasoning_details: [{ type: "reasoning.text", index: 0, text: "does.", signature: "s" }] }), d({ content: "On it." }));
		expect(m.reasoning_details).toEqual([{ type: "reasoning.text", index: 0, text: "She does.", signature: "s" }]);
		expect(m).not.toHaveProperty("reasoning");
	});

	it("as parts of the message (Mistral)", async () => {
		const th = (t: string) => d({ content: [{ type: "thinking", thinking: [{ type: "text", text: t }] }] });
		const m = await again(th("She wants "), th("milk."), d({ content: [{ type: "text", text: "On " }] }), d({ content: "it." }));
		expect(m.content).toEqual([{ type: "thinking", thinking: [{ type: "text", text: "She wants milk." }] }, { type: "text", text: "On it." }]);
	});

	it("out loud, in the words themselves", async () => {
		const m = await again(d({ content: "\n<thi" }), d({ content: "nk>She wants milk.</th" }), d({ content: "ink>\n" }), d({ content: "\nOn it." }));
		expect(m.content).toBe("\n<think>She wants milk.</think>\n\nOn it.");
	});

	it("words that only look like it are words", async () => {
		const m = await again(d({ content: "On" }), d({ content: " it." }));
		expect(m.content).toBe("On it.");
	});
});

describe("a service that doesn't know a setting is asked again without it, and it's remembered", () => {
	const HI = () => sse(d({ content: "Hi." }, "stop"), DONE);

	it("the count, the limit, and both", async () => {
		answers = [err(422, "Extra inputs are not permitted: stream_options"), err(400, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead."), HI(), HI()];
		await chat();
		expect(sent[2].body).not.toHaveProperty("stream_options");
		expect(sent[2].body).not.toHaveProperty("max_tokens");
		expect(sent[2].body.max_completion_tokens).toBe(16000);
		await chat();
		expect(sent).toHaveLength(4);
		expect(sent[3].body).toEqual(sent[2].body);
	});

	it("a limit it can't reach is left to the service", async () => {
		answers = [err(400, "max_tokens must be at most 8192"), HI()];
		await chat();
		expect(Object.keys(sent[1].body).filter((k) => /max/.test(k))).toEqual([]);
	});

	it("one that wants its thinking on every earlier reply (DeepSeek): the gap is marked, and if that won't do, thinking goes off", async () => {
		const before: BrainMessage[] = [...HELLO, { role: "assistant", content: "Hello." }, { role: "user", content: "and?" }];
		const say = "The `reasoning_content` in the thinking mode must be passed back to the API.";
		answers = [err(400, say), HI()];
		await chat(before);
		expect(sent[1].body.messages[2]).toEqual({ role: "assistant", reasoning_content: "(not kept)", content: "Hello." });
		use();
		answers = [err(400, say), err(400, say), HI()];
		await chat(before);
		expect(sent[4].body.thinking).toEqual({ type: "disabled" });
		expect(JSON.stringify(sent[4].body.messages)).not.toContain("reasoning_content");
	});

	it("one that won't take a picture after a tool is told there was one", async () => {
		const looked: BrainMessage[] = [...HELLO, { role: "assistant", content: [{ type: "tool_use", id: "a", name: "view_gallery", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "A boat" }, PICTURE] }] }];
		answers = [err(400, "Unexpected role 'user' after role 'tool'"), HI()];
		await chat(looked);
		expect(sent[1].body.messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("A boat\n[a picture was here") as string });
	});

	it("it can't go round for ever", async () => {
		answers = Array.from({ length: 9 }, () => err(400, "stream_options max_tokens max_completion_tokens reasoning_content: no"));
		expect((await trouble(chat()))?.kind).toBe("refused");
		expect(sent).toHaveLength(5);
	});
});

describe("when it can't answer", () => {
	it("says which part is wrong, and what to do about it", async () => {
		for (const [answer, kind, words] of [
			[err(401, "Incorrect API key provided: sk-ab***"), "key", "Sparrow didn't accept the key"],
			[err(402, "Insufficient Balance"), "credit", "There isn't enough credit at Sparrow for Robin to answer"],
			[err(429, "You exceeded your current quota (insufficient_quota)"), "credit", "isn't enough credit"],
			[err(404, "The model `x` does not exist or you do not have access to it."), "gone", "Sparrow doesn't have this model"],
			[err(400, "Model Not Exist"), "gone", "Choose another"],
			// Word for word what the real DeepSeek said, 23 Dec 2026. Its pages give the one above.
			[err(400, "The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed made-up/never-was-a-model."), "gone", "Sparrow doesn't have this model"],
			[no(404, "404 page not found"), "address", "Check the address"],
			[no(404, "<!DOCTYPE html><title>Not found</title>"), "address", "Nothing at Sparrow's address answers like an AI service"],
			[no(302, ""), "address", "Check the address"],
			[no(530, "error code: 1016"), "address", "Check the address"],
			[() => new Response("<html>Welcome!</html>", { headers: { "Content-Type": "text/html" } }), "address", "Check the address"],
			[() => Response.json({ hello: "there" }), "address", "Check the address"],
			[err(429, "Too many requests"), "busy", "Sparrow is busy"],
			[err(503, "Overloaded"), "busy", "Try again in a minute"],
			[no(400, { message: "that's too long", type: "x" }), "refused", "Sparrow couldn't answer (400). that's too long"],
		] as const) {
			answers = [answer];
			sent = [];
			const e = await trouble(chat());
			expect([kind, e?.kind, e?.message]).toEqual([kind, kind, expect.stringContaining(words)]);
			expect(sent).toHaveLength(1);
		}
	});

	it("nothing there at all", async () => {
		expect((await trouble(chat()))?.kind).toBe("address");
	});

	it("an error half-way through", async () => {
		answers = [sse(d({ content: "I was just" }), ev({ error: { message: "Overloaded", code: 503 } }))];
		expect((await trouble(chat()))?.kind).toBe("busy");
	});

	it("a conversation it turns down can go again as words alone", () => {
		expect(turnedDown(serviceTrouble("Sparrow", 400, "{}"))).toBe(true);
		expect(turnedDown(serviceTrouble("Sparrow", 422, "{}"))).toBe(true);
		expect(turnedDown(serviceTrouble("Sparrow", 400, '{"error":{"message":"Model Not Exist"}}'))).toBe(false);
	});

	it("gives up on one that only says it's still working, and waits for one that's thinking", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		answers = [slowly(Array.from({ length: 40 }, (_, i) => (i % 2 ? ": still working\n\n" : d({ role: "assistant", content: "" }))))];
		const t0 = Date.now();
		expect((await trouble(chat()))?.kind).toBe("busy");
		expect(Date.now() - t0).toBeLessThan(QUIET_MS * 1.5);
		answers = [slowly([...Array.from({ length: 30 }, () => d({ reasoning_content: "hm " })), d({ content: "Got it." }, "stop"), DONE])];
		expect((await chat()).content.at(-1)).toEqual({ type: "text", text: "Got it." });
	});
});

describe("the three forms", () => {
	const filled = (args: unknown, name = "record_judgment") => whole({ content: null, tool_calls: [call(0, "x", name, args)] });

	it("the owner's model fills them in, with room to think first", async () => {
		answers = [filled('{"same_fact":true}')];
		expect(await fillForm(env(), "confirm", FORM)).toEqual({ same_fact: true });
		expect(sent[0].body).toMatchObject({ model: `sparrow-${n}`, max_tokens: 8000, tool_choice: { type: "function", function: { name: "record_judgment" } } });
		expect(sent[0].body).not.toHaveProperty("stream");
		expect(sent[0].body).not.toHaveProperty("stream_options");
	});

	it("one that won't be told which tool to use is asked normally", async () => {
		answers = [err(400, "deepseek-reasoner does not support this tool_choice"), filled('{"same_fact":false}')];
		expect(await fillForm(env(), "confirm", FORM)).toEqual({ same_fact: false });
		expect(sent[1].body).not.toHaveProperty("tool_choice");
		expect(sent[1].body.messages[0].content).toContain("Answer by using the record_judgment tool");
	});

	it("words, a garbled form, or another tool is no answer", async () => {
		for (const bad of [whole({ content: "They're the same." }), filled("{same"), filled("{}", "kitchen_list")]) {
			answers = [bad];
			expect(await fillForm(env(), "confirm", FORM)).toBeUndefined();
		}
	});
});
