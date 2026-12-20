/**
 * The four conversations the house has with Anthropic, word for word: the chat
 * itself, and the three that fill in a form (is this the same memory, the voice
 * script, the picture prompt). Taken before they all moved behind one door
 * (Any Brain, step 2, 20 Dec 2026), so that the move could be shown to change
 * nothing. Like the rest of ./snapshots, a change
 * here is a question, not an update.
 *
 * Anthropic is a pretend one that answers whatever the script says.
 */
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { startGeneration } from "../../src/gallery";
import { runTool } from "../../src/tools";
import { renderVoiceNote } from "../../src/voice";
import { settleHere } from "../../src/house-place";
import { PROFILE, UUID, cookies, ctx, houseEnv, letGo, standStill } from "./house";

type Sent = { method: string; url: string; headers: Record<string, string>; body: string };
type Answer = { status?: number; text?: string; form?: Record<string, unknown>; tool?: { name: string; input: Record<string, unknown> }; nothing?: true };

/** Every request, every letter, in order: for comparing two versions of the code by hand. */
export const raw: string[] = [];
const state = { sent: [] as Sent[], script: [] as Answer[], rows: {} as Record<string, unknown[]> };
const PHOTO = "chat/22222222-2222-4222-8222-222222222222.png";
const ONEOFF = "oneoff/33333333-3333-4333-8333-333333333333.png";

/** A bucket with two tiny pictures in it. */
const pictures = {
	head: async (k: string) => ([PHOTO, ONEOFF].includes(k) ? { size: 4 } : null),
	get: async (k: string) => ([PHOTO, ONEOFF].includes(k) ? { size: 4, httpMetadata: { contentType: "image/png" }, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer } : null),
	put: async () => null,
	delete: async () => undefined,
};
const env = () => houseEnv({ GALLERY: pictures });
const db = () => createClient("https://db.test", "sb_secret_made_up", { auth: { persistSession: false, autoRefreshToken: false } });

function answer(a: Answer, streaming: boolean): Response {
	if (a.status) return new Response("not today (made up)", { status: a.status });
	const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
	if (!streaming) return Response.json({ content: a.nothing ? [{ type: "text", text: "I'd rather chat." }] : [{ type: "tool_use", id: "f1", name: "form", input: a.form }], stop_reason: "tool_use", usage });
	const ev = (e: Record<string, unknown>) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
	const block = a.tool ? { type: "tool_use", id: "toolu_1", name: a.tool.name, input: {} } : { type: "text", text: "" };
	const delta = a.tool ? { type: "input_json_delta", partial_json: JSON.stringify(a.tool.input) } : { type: "text_delta", text: a.text };
	return new Response(
		[
			ev({ type: "message_start", message: { model: "claude-opus-5-5", usage } }),
			ev({ type: "content_block_start", index: 0, content_block: block }),
			ev({ type: "content_block_delta", index: 0, delta }),
			ev({ type: "content_block_stop", index: 0 }),
			ev({ type: "message_delta", delta: { stop_reason: a.tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } }),
		].join(""),
		{ headers: { "Content-Type": "text/event-stream" } },
	);
}

beforeAll(() => {
	standStill();
	const house = globalThis.fetch;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		if (url.host === "api.anthropic.com") {
			const body = String(init?.body);
			state.sent.push({ method, url: url.toString(), headers: Object.fromEntries(headers), body });
			raw.push(JSON.stringify(state.sent.at(-1)));
			const next = state.script.shift();
			if (!next) throw new Error("the script ran out");
			return answer(next, (JSON.parse(body) as { stream?: boolean }).stream === true);
		}
		if (url.host === "openrouter.ai") return Response.json({ data: [{ embedding: Array.from({ length: 1536 }, () => 0.01) }] });
		if (url.host === "db.test") {
			const table = url.pathname.slice("/rest/v1/".length);
			const one = (headers.get("Accept") ?? "").includes("pgrst.object");
			if (table === "messages" && method === "POST") return Response.json({ id: "row-1", created_at: "2026-12-13T02:10:00.000Z" });
			if (table === "preferences" && (url.searchParams.get("key") ?? "").includes("brain.model") && state.rows.model) return Response.json(state.rows.model);
			if (table === "images" && method === "POST") return Response.json({ id: UUID, ...(JSON.parse(String(init?.body)) as object) });
			if (table === "memories" && method === "PATCH") return Response.json([{ id: UUID }]);
			const rows = state.rows[table];
			if (rows && method !== "PATCH") return Response.json(one ? rows[0] : rows);
		}
		return house(input, init);
	});
});
afterAll(letGo);
beforeEach(() => settleHere(PROFILE, Infinity));

/** Do one thing, and hand back what it sent and what came of it. */
async function watch(script: Answer[], rows: Record<string, unknown[]>, work: () => Promise<unknown>) {
	Object.assign(state, { sent: [], script: [...script], rows });
	const came = await work().catch((e: Error) => `it stopped: ${e.message}`);
	return { sent: state.sent, came: typeof came === "string" ? came : JSON.stringify(came) };
}

/** The chat's own prompt has a photograph of its own, so here only how each part starts. */
const shown = (b: Record<string, unknown>) =>
	JSON.stringify({ ...b, system: Array.isArray(b.system) ? (b.system as { text: string }[]).map((s) => ({ ...s, text: `${s.text.trim().slice(0, 24)}…` })) : b.system, ...(b.stream ? { tools: (b.tools as { name: string }[]).map(({ name, ...rest }) => ({ name, ...("cache_control" in rest ? { cache_control: rest.cache_control } : {}) })) } : {}) }, null, 2);

const page = (title: string, { sent, came }: { sent: Sent[]; came: string }) =>
	[`████ ${title}`, ...sent.map((s, i) => `── request ${i + 1} ──\n${s.method} ${s.url}\n${Object.entries(s.headers).map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${shown(JSON.parse(s.body) as Record<string, unknown>)}`), `── what came of it ──\n${came}`].join("\n\n");

// ── The four ────────────────────────────────────────────────────────────────

const CHAT = {
	conversations: [{ id: UUID }],
	prompt_versions: [{ content: "You are Robin. (made up)" }],
	messages: [{ id: "row-1", role: "elle", content: "What's on this door?", created_at: "2026-12-13T02:10:00.000Z", metadata: { photos: [{ key: PHOTO }] } }],
	rooms: [{ id: UUID }],
};
const chat = (script: Answer[], rows: Record<string, unknown[]> = CHAT) =>
	watch(script, rows, async () => {
		const res = await worker.fetch(
			new Request("https://haven.test/api/message", { method: "POST", headers: { "Content-Type": "application/json", Cookie: (await cookies()).house }, body: JSON.stringify({ text: "What's on this door?", photos: [{ key: PHOTO }] }) }) as never,
			env(),
			ctx,
		);
		return (await res.text()).trim().split("\n\n").at(-1)!;
	});

const TWIN = { id: UUID, type: "canon", core: false, active: true, title: "Nell", content: "Nell lives in York. (made up)", tags: [], similarity: 0.9, updated_at: "2026-12-01T00:00:00.000Z" };
const remember = (script: Answer[]) => watch(script, { "rpc/match_memory_for_dedup": [TWIN] }, () => runTool(env(), db(), "write_memory", { title: "Nell", content: "Nell lives in Leeds now. (made up)", type: "canon", category: "people" }));

const speak = (script: Answer[], mode: "performance" | "verbatim") => watch(script, {}, () => renderVoiceNote(env(), "Goodnight, love. (made up)", mode));

const REFS = [{ slug: "alex", kind: "person", display_name: "Alex", description: "Short hair. (made up)", storage_path: "refs/alex.png" }];
const draw = (script: Answer[], oneoff = false) =>
	watch(script, { gallery_references: REFS }, async () => {
		const work: Promise<unknown>[] = [];
		const r = await startGeneration(
			env(),
			db(),
			{ id: "44444444-4444-4444-8444-444444444444", prompt: "a lighthouse at dusk (made up)", path: "authored", source: "vosjay", mood: "calm", ...(oneoff ? { oneoff_reference: { path: ONEOFF, note: "a red boat" } } : { reference_slugs: ["alex"] }) },
			(p) => void work.push(p),
		);
		await Promise.all(work);
		return r.kind;
	});

const prompt = (n: number) => ({ form: { prompt: "A lighthouse at dusk. ".repeat(n).trim(), reference_slugs: ["alex"], aspect_ratio: "1:1" } });

it("every conversation with Anthropic, and what comes of it", async () => {
	const out = [
		page("The chat: a photo, a tool, and the answer", await chat([{ tool: { name: "birthday_list", input: {} } }, { text: "It says 4719." }])),
		page("The chat: the chosen model has been retired", await chat([{ status: 404 }, { text: "Still here." }], { ...CHAT, model: [{ key: "brain.model", value: "claude-opus-5-5" }] })),
		page("The chat: Anthropic says no", await chat([{ status: 500 }])),
		page("A memory: the same fact", await remember([{ form: { same_fact: true, reconciled_content: "Nell lives in Leeds. (made up)", reconciled_title: "Nell" } }])),
		page("A memory: Anthropic says no, so it's kept as new", await remember([{ status: 500 }])),
		page("A memory: the form comes back empty, so it's kept as new", await remember([{ nothing: true }])),
		page("A voice note", await speak([{ form: { script: "[softly] Goodnight, love..." } }], "performance")),
		page("A voice note of words already said", await speak([{ form: { script: "[softly] Goodnight, love. (made up)..." } }], "verbatim")),
		page("A voice note: Anthropic says no", await speak([{ status: 500 }], "performance")),
		page("A voice note: the form comes back empty", await speak([{ nothing: true }], "performance")),
		page("A picture prompt", await draw([prompt(3)])),
		page("A picture prompt that's too long the first time", await draw([prompt(60), prompt(3)])),
		page("A picture prompt that looks at a picture first", await draw([prompt(3)], true)),
	];
	await expect(`${out.join("\n\n\n")}\n`).toMatchFileSnapshot("./snapshots/four-requests.txt");
});

it("nothing talks to a model except through the door", () => {
	const source = (import.meta as unknown as { glob: (p: string, o: object) => unknown }).glob("../../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
	const round = Object.entries(source)
		.filter(([, text]) => /\/v1\/messages|\/chat\/completions/.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")))
		.map(([file]) => file.split("/src/")[1])
		.sort();
	expect(round).toEqual(["brain/chat.ts", "brain/door.ts", "brain/openrouter.ts"]);
});
