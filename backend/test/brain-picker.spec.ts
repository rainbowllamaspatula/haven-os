/**
 * Choosing who does the thinking, in the Fuse Box (brain-picker.ts), against
 * pretend services: good ones, ones that only say they used a tool, wrong keys,
 * empty accounts, and somebody pointing the house at their own server.
 */
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { brainOf } from "../src/brain/choice";
import { choiceFrom } from "../src/brain-picker";
import { waitingKeys } from "../src/house-asks";
import { seal } from "../src/house-keys";
import { movingIn } from "../src/moving-in";
import { handleBrain } from "../src/routes/fusebox/brain";
import { keyForAddress } from "../src/service-key";

const SECRET = "a-made-up-secret-of-thirty-characters";
const env = () => ({ SESSION_SECRET: SECRET, SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "k" }) as unknown as Env;
const BASE = "https://api.sparrow.com/v1";

type Model = { uses?: boolean; looksRight?: boolean; forces?: boolean; fills?: boolean; sees?: boolean | "refuses" };
let prefs: Map<string, unknown>;
/** What the pretend model can do. */
let model: Model;
let refuse: { status: number; message: string } | null;
let asked: { host: string; path: string; key: string; body: Record<string, unknown> | null }[];
let saves: number;

const LIST = [
	{ id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek: DeepSeek V4.1 Flash", context_length: 1048576, architecture: { input_modalities: ["text", "image"] }, pricing: { prompt: "0.000000084", completion: "0.00000024", input_cache_read: "0.00000001" }, supported_parameters: ["tools", "tool_choice"], expiration_date: null },
	{ id: "anthropic/claude-opus-5.5", name: "Anthropic: Claude Opus 5.5", context_length: 1000000, architecture: { input_modalities: ["text", "image"] }, pricing: { prompt: "0.000004", completion: "0.00002", input_cache_read: "0.0000002", input_cache_write: "0.000005" }, supported_parameters: ["tools"], expiration_date: null },
	{ id: "sparrow/blind-1", name: "Sparrow: Blind 1", context_length: 128000, architecture: { input_modalities: ["text"] }, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], expiration_date: "2027-01-28" },
	{ id: "sparrow/no-tools", name: "No tools", context_length: 128000, pricing: {}, supported_parameters: ["max_tokens"] },
	{ id: "sparrow/small", name: "Small", context_length: 8000, pricing: {}, supported_parameters: ["tools"] },
	{ id: "sparrow/blind-1:batch", name: "Batch", context_length: 128000, pricing: {}, supported_parameters: ["tools"] },
];

const sse = (o: object[]) => new Response(`${o.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });

/** Answers as either way in would, from what it's asked. */
function answer(way: "messages" | "chat", b: Record<string, unknown>): Response {
	if (refuse) return Response.json({ error: { message: refuse.message } }, { status: refuse.status });
	const flat = JSON.stringify(b.messages);
	const tools = (b.tools as { name?: string; function?: { name: string } }[]).map((t) => t.name ?? t.function!.name);
	if (b.tool_choice && (b.tool_choice as { type?: string }).type !== "auto" && model.forces === false) return Response.json({ error: { message: "this model does not support tool_choice" } }, { status: 400 });
	let call: [string, object] | null = null;
	let words = "";
	if (tools.includes("record_judgment")) {
		if (model.fills === false) words = "They are the same.";
		else call = ["record_judgment", { same: true }];
	} else if (/What colour is this square/.test(flat)) {
		if (model.sees === "refuses") return Response.json({ error: { message: "image_url is not supported" } }, { status: 400 });
		words = model.sees === false ? "Blue." : "Red.";
	} else if (model.uses === false) words = "I looked, and the number is 1234.";
	else if (!/A brass key|That didn't open/.test(flat)) call = ["open_drawer", { colour: model.looksRight === false ? "purple" : "blue" }];
	else words = model.looksRight === false ? "Done." : `It says ${/number (\d{4})/.exec(flat)?.[1]}.`;

	if (way === "chat") {
		const message = { content: words || null, ...(call ? { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : {}) };
		return b.stream ? sse([{ choices: [{ delta: message, finish_reason: call ? "tool_calls" : "stop" }] }]) : Response.json({ choices: [{ message, finish_reason: "stop" }] });
	}
	const block = call ? { type: "tool_use", id: "c1", name: call[0], input: b.stream ? {} : call[1] } : { type: "text", text: "" };
	if (!b.stream) return Response.json({ content: call ? [block] : [{ type: "text", text: words }] });
	return sse([
		{ type: "message_start", message: {} },
		{ type: "content_block_start", index: 0, content_block: block },
		{ type: "content_block_delta", index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call[1]) } : { type: "text_delta", text: words } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: {} },
	]);
}

beforeEach(async () => {
	model = {};
	refuse = null;
	asked = [];
	saves = 0;
	prefs = new Map<string, unknown>([
		["brain.model", "claude-opus-5-5"],
		["keys.health.ANTHROPIC_API_KEY", { ok: true, tested_at: "2026-12-20T00:00:00Z" }],
		["keys.health.OPENROUTER_API_KEY", { ok: true, tested_at: "2026-12-20T00:00:00Z" }],
		["keys.kept.ANTHROPIC_API_KEY", await seal(SECRET, "ANTHROPIC_API_KEY", "an-anthropic-key")],
		["keys.kept.OPENROUTER_API_KEY", await seal(SECRET, "OPENROUTER_API_KEY", "an-openrouter-key")],
	]);
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.stubGlobal("fetch", async (to: Request | string | URL, init?: RequestInit) => {
		const req = new Request(to, init);
		const url = new URL(req.url);
		if (url.host === "db.test") {
			if (url.pathname !== "/rest/v1/preferences") return Response.json([]); // No rooms yet.
			const want = url.searchParams.get("key") ?? "";
			const match = (k: string) => (want.startsWith("eq.") ? k === want.slice(3) : want.startsWith("in.") ? want.slice(4, -1).split(",").map((x) => x.replaceAll('"', "")).includes(k) : want.startsWith("like.") ? k.startsWith(want.slice(5, -1)) : true);
			if (req.method === "POST") {
				saves++;
				for (const row of [(await req.json()) as { key: string; value: unknown }].flat()) prefs.set(row.key, row.value);
				return new Response(null, { status: 201 });
			}
			if (req.method === "DELETE") {
				for (const k of [...prefs.keys()]) if (match(k)) prefs.delete(k);
				return new Response(null, { status: 204 });
			}
			return Response.json([...prefs].filter(([k]) => match(k)).map(([key, value]) => ({ key, value })));
		}
		const key = req.headers.get("x-api-key") ?? (req.headers.get("authorization") ?? "").replace("Bearer ", "");
		const body = req.method === "POST" ? ((await req.json()) as Record<string, unknown>) : null;
		asked.push({ host: url.host, path: url.pathname, key, body });
		if (key.includes("wrong")) return Response.json({ error: { message: "bad key" } }, { status: 401 });
		if (url.host === "api.anthropic.com" && url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }, { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }] });
		if (url.host === "openrouter.ai" && url.pathname === "/api/v1/models") return Response.json({ data: LIST });
		if (url.host === "openrouter.ai" && url.pathname === "/api/v1/key") return Response.json({ data: { limit: 50, limit_remaining: 41.5, limit_reset: null } });
		if (url.host === "openrouter.ai" && url.pathname === "/api/v1/messages") return answer("messages", body!);
		if (url.pathname === "/v1/chat/completions") return answer("chat", body!);
		if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "sparrow-large" }, { id: "sparrow-small" }] });
		throw new TypeError("nobody there");
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function ask(path: string, body?: object) {
	const e = env();
	const db = createClient(e.SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
	const url = new URL(`https://house.test/api/fusebox/brain${path}`);
	const res = (await handleBrain(new Request(url, body ? { method: "POST", body: JSON.stringify(body) } : {}) as never, url, e, db, {} as never))!;
	const said = await res.text();
	// Whatever happens, no key ever comes back out.
	for (const k of ["an-anthropic-key", "an-openrouter-key", "sparrow-key"]) expect(said).not.toContain(k);
	return { status: res.status, ...(JSON.parse(said) as { ok: boolean; error?: string; [k: string]: unknown }) };
}
const choose = (body: object) => ask("/choose", body);
const other = (more: object = {}) => choose({ service: "other", name: "Sparrow", base: BASE, key: "sparrow-key", model: "sparrow-large", ...more });
const thinksWith = () => [prefs.get("brain.provider"), prefs.get("brain.model")];

describe("how it stands", () => {
	it("a house from before there was a choice is on Anthropic, with its model", async () => {
		expect(await ask("")).toMatchObject({ ok: true, service: "anthropic", model: "claude-opus-5-5", picks: {}, keys: { anthropic: true, openrouter: true, other: false } });
	});

	it("a choice that's gone wrong still shows, so it can be put right", async () => {
		prefs.set("brain.provider", { service: "other", name: "Gone", base: "http://old" });
		expect(await ask("")).toMatchObject({ ok: true, service: "other", name: "Gone" });
	});
});

describe("what there is to choose from", () => {
	it("only models that can use tools and have room, the ones we've tried first", async () => {
		const { models, room } = (await ask("/openrouter")) as unknown as { models: { id: string }[]; room: unknown };
		expect(models.map((m) => m.id)).toEqual(["anthropic/claude-opus-5.5", "deepseek/deepseek-v4.1-flash", "sparrow/blind-1"]);
		expect(models[1]).toMatchObject({ name: "DeepSeek V4.1 Flash", sees: true, tried: true, leaves: null });
		expect(models[2]).toMatchObject({ name: "Sparrow: Blind 1", sees: false, tried: false, leaves: "2027-01-28", message: 0 });
		expect(room).toEqual({ left: 41.5, limit: 50, resets: null });
	});

	it("the list is asked for without a key, and the limit with the house's", async () => {
		await ask("/openrouter");
		expect(asked.map((a) => [a.path, a.key])).toEqual(expect.arrayContaining([["/api/v1/models", ""], ["/api/v1/key", "an-openrouter-key"]]));
	});

	it("what a message costs, from a real house's average", () => {
		expect(choiceFrom(LIST[1])!.message).toBeCloseTo(13_000 * 0.000005 + 12_000 * 0.0000002 + 500 * 0.00002, 6);
		expect(choiceFrom({ ...LIST[1], pricing: { prompt: "-1", completion: "-1" } })!.message).toBeNull();
	});
});

describe("choosing a model on OpenRouter", () => {
	it("is tried for real, then kept, and the next message uses it", async () => {
		expect(await choose({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" })).toMatchObject({ ok: true, sees: true, forces: true });
		expect(thinksWith()).toEqual([{ service: "openrouter", sees: true, forces: true }, "deepseek/deepseek-v4.1-flash"]);
		expect(await brainOf(env())).toMatchObject({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" });
		const sent = asked.filter((a) => a.path === "/api/v1/messages");
		expect(sent).toHaveLength(3);
		for (const s of sent) expect(s.body).toMatchObject({ model: "deepseek/deepseek-v4.1-flash", provider: { data_collection: "deny" } });
		// All of it in one save: never one company's model with another's address.
		expect(saves).toBe(1);
	});

	it("remembers that one won't be told which tool to use, and that one can't see", async () => {
		model = { forces: false };
		expect(await choose({ service: "openrouter", model: "sparrow/blind-1" })).toMatchObject({ ok: true, sees: false, forces: false });
		expect(prefs.get("brain.provider")).toEqual({ service: "openrouter", sees: false, forces: false });
	});

	it("one that can't use the house isn't kept, however nicely it talks", async () => {
		for (const bad of [{ uses: false }, { looksRight: false }, { fills: false }]) {
			model = bad;
			expect(await choose({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" })).toMatchObject({ ok: false, status: 400, error: "This model can talk, but it can't use your house. Choose another." });
		}
		expect(thinksWith()).toEqual([undefined, "claude-opus-5-5"]);
		expect(saves).toBe(0);
	});

	it("nor one that isn't on the list, or can't use tools", async () => {
		for (const m of ["made-up/nothing", "sparrow/no-tools", "claude-opus-5-5", 7]) expect((await choose({ service: "openrouter", model: m })).ok).toBe(false);
		expect(asked.some((a) => a.path === "/api/v1/messages")).toBe(false);
	});

	it("says which part is wrong", async () => {
		for (const [status, message, words] of [
			[402, "Insufficient credits", "there isn't enough credit on your OpenRouter account"],
			[404, "No endpoints found matching your data policy", "without keeping the messages. Choose another."],
			[404, "No endpoints found", "doesn't have this model"],
			[429, "Rate limited", "Try again in a minute"],
		] as const) {
			refuse = { status, message };
			const said = await choose({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" });
			expect([said.ok, said.error]).toEqual([false, expect.stringContaining(words)]);
		}
		expect(saves).toBe(0);
	});
});

describe("another service", () => {
	it("is tried with the key that was pasted, then both are kept", async () => {
		expect(await other()).toMatchObject({ ok: true, sees: true, forces: true });
		expect(thinksWith()).toEqual([{ service: "other", name: "Sparrow", base: BASE, sees: true, forces: true }, "sparrow-large"]);
		expect(await keyForAddress(env(), BASE)).toBe("sparrow-key");
		expect(JSON.stringify([...prefs])).not.toContain("sparrow-key");
		expect(asked.filter((a) => a.host === "api.sparrow.com").every((a) => a.key === "sparrow-key")).toBe(true);
		expect(await ask("")).toMatchObject({ service: "other", name: "Sparrow", base: BASE, keys: { other: true } });
		expect(saves).toBe(1);
	});

	it("finds out for itself whether it can see", async () => {
		for (const sees of [false, "refuses"] as const) {
			model = { sees };
			expect(await other()).toMatchObject({ ok: true, sees: false });
		}
	});

	it("a wrong key never replaces one that works", async () => {
		await other();
		expect(await other({ key: "a-wrong-key" })).toMatchObject({ ok: false, error: "Sparrow didn't accept that key. Copy it again, all of it, or make a new one." });
		expect(await keyForAddress(env(), BASE)).toBe("sparrow-key");
		expect(await ask("")).toMatchObject({ service: "other", keys: { other: true } });
	});

	it("another model there needs no new key", async () => {
		await other();
		expect((await other({ key: "", model: "sparrow-small" })).ok).toBe(true);
		expect(await keyForAddress(env(), BASE)).toBe("sparrow-key");
	});

	it("another address always does: nobody can send the house's key to a server of their own", async () => {
		await other();
		asked = [];
		for (const base of ["https://evil.example.net/v1", "https://api.sparrow.com.evil.net/v1", "https://api.sparrow.com/v2"]) {
			expect((await other({ base, key: "" })).error).toContain("Paste the key");
			expect((await ask("/models", { base })).error).toContain("Paste the key");
		}
		expect(asked).toHaveLength(0);
		// Even if the setting itself was changed some other way.
		prefs.set("brain.provider", { service: "other", name: "x", base: "https://evil.example.net/v1" });
		await expect(keyForAddress(env(), "https://evil.example.net/v1")).rejects.toThrow("for a different address");
	});

	it("an address at home, or with nothing there, says so", async () => {
		expect((await other({ base: "http://192.168.1.4:11434/v1" })).error).toContain("https://");
		expect((await other({ base: "https://nobody.sparrow.com/nothing" })).error).toContain("Nothing at that address");
	});

	it("its own list of models, when it has one", async () => {
		expect(await ask("/models", { base: BASE, key: "sparrow-key" })).toMatchObject({ ok: true, models: ["sparrow-large", "sparrow-small"] });
		expect((await ask("/models", { base: "https://nobody.sparrow.com/nothing", key: "sparrow-key" })).error).toContain("Type the model's name in");
	});
});

describe("going back", () => {
	it("every key stays, and each service remembers its model", async () => {
		await choose({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" });
		await other();
		expect(await choose({ service: "anthropic", model: "claude-sonnet-5-5" })).toMatchObject({ ok: true });
		expect(await brainOf(env())).toEqual({ service: "anthropic", model: "claude-sonnet-5-5" });
		expect(await ask("")).toMatchObject({
			service: "anthropic",
			picks: { anthropic: { model: "claude-sonnet-5-5" }, openrouter: { model: "deepseek/deepseek-v4.1-flash" }, other: { model: "sparrow-large", name: "Sparrow", base: BASE } },
			keys: { anthropic: true, openrouter: true, other: true },
		});
		expect((await other({ key: "" })).ok).toBe(true);
	});

	it("a house that never picked its Claude here still finds it waiting", async () => {
		expect(prefs.has("brain.picks")).toBe(false);
		await choose({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" });
		expect(await ask("")).toMatchObject({ service: "openrouter", picks: { anthropic: { model: "claude-opus-5-5" } } });
		// Moving on again, from one service to another, doesn't lose it.
		await other();
		expect(await ask("")).toMatchObject({ service: "other", picks: { anthropic: { model: "claude-opus-5-5" } } });
	});

	it("a house that left before that was remembered is offered the usual one", async () => {
		await choose({ service: "openrouter", model: "deepseek/deepseek-v4.1-flash" });
		prefs.set("brain.picks", { openrouter: { model: "deepseek/deepseek-v4.1-flash" } });
		expect(await ask("")).toMatchObject({ service: "openrouter", picks: { anthropic: { model: "claude-sonnet-4-6" } } });
	});

	it("only to a Claude the key can use", async () => {
		expect((await choose({ service: "anthropic", model: "claude-made-up" })).ok).toBe(false);
		expect((await choose({ service: "somebody" })).error).toBe("Choose a service first.");
	});
});

describe("adding a key here", () => {
	it("one that works is kept, for either of the two we know", async () => {
		for (const k of [...prefs.keys()]) if (k.startsWith("keys.")) prefs.delete(k);
		expect(await ask("")).toMatchObject({ keys: { anthropic: false, openrouter: false } });
		expect((await ask("/key", { service: "openrouter", key: " another-key \n" })).ok).toBe(true);
		expect(await ask("")).toMatchObject({ keys: { anthropic: false, openrouter: true } });
		expect((await ask("/key", { service: "anthropic", key: "and-another" })).ok).toBe(true);
		expect(await ask("")).toMatchObject({ keys: { anthropic: true, openrouter: true } });
		expect(asked.map((a) => a.key)).toEqual(["another-key", "and-another"]);
	});

	it("a wrong one never knocks out one that works: the memories use OpenRouter's too", async () => {
		const before = JSON.stringify([...prefs]);
		expect((await ask("/key", { service: "openrouter", key: "a-wrong-key" })).error).toContain("OpenRouter didn't accept that key");
		expect((await ask("/key", { service: "anthropic", key: "a-wrong-key" })).error).toContain("Anthropic didn't accept that key");
		expect((await ask("/key", { service: "other", key: "x" })).ok).toBe(false);
		expect(JSON.stringify([...prefs])).toBe(before);
	});
});

describe("a house that has never had an Anthropic key", () => {
	it("moves in on OpenRouter: one key, a model, and nothing waiting", async () => {
		prefs = new Map<string, unknown>([["setup.progress", { password: { v: 1 }, rooms: [], extras: ["memory"] }]]);
		const e = env();
		const db = () => createClient(e.SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
		const pass = (await movingIn(new Request("https://house.test/api/setup/owner", { method: "POST", body: JSON.stringify({ session_secret: SECRET }) }), new URL("https://house.test/api/setup/owner"), e, db()))!.headers.get("Set-Cookie")!.split(";")[0];
		const setup = async (path: string, body?: object) => {
			const url = new URL(`https://house.test/api/setup/${path}`);
			const res = (await movingIn(new Request(url, { headers: { Cookie: pass }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) }), url, env(), db()))!;
			return (await res.json()) as Record<string, unknown>;
		};
		expect(await setup("status")).toMatchObject({ at: "brain", thinks: false });
		expect(await setup("brain/key", { service: "openrouter", key: "a-good-key" })).toEqual({ ok: true });
		// A key by itself isn't a choice.
		expect(await setup("status")).toMatchObject({ at: "brain", thinks: false });
		model = { uses: false };
		expect(await setup("brain/choose", { service: "openrouter", model: "deepseek/deepseek-v4.1-flash" })).toMatchObject({ ok: false, error: expect.stringContaining("can't use your house") });
		expect(await setup("status")).toMatchObject({ at: "brain" });
		model = {};
		expect(await setup("brain/choose", { service: "openrouter", model: "deepseek/deepseek-v4.1-flash" })).toMatchObject({ ok: true });
		// The memories' key is the same one, so it isn't asked for twice.
		expect(await setup("status")).toMatchObject({ at: "names", thinks: true, asks: [] });
		expect(await waitingKeys(db())).toEqual([]);
		expect(asked.some((a) => a.host.includes("anthropic"))).toBe(false);
	});
});
