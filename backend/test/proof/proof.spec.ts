/**
 * Photographs of what Haven's Worker does: its addresses and their locks, its
 * answers, what it asks of the database and the outside world, its tools word
 * for word, and what each tool does. They're in ./snapshots.
 *
 * A change to one is a question, not an update: it means the house behaves
 * differently. If that was the point, say so in the pull request.
 */
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import worker from "../../src/index";
import { buildToolContext, residentDefinitions, resolveDefinitions, runTool, searchTools } from "../../src/tools";
import { buildSystemPrompt } from "../../src/prompt";
import { settleHere } from "../../src/house-place";
import { PATHS } from "./routes";
import { PROFILE, UUID, cookies, ctx, houseEnv, letGo, standStill } from "./house";

let house: ReturnType<typeof standStill>;
let cookie: Awaited<ReturnType<typeof cookies>>;
beforeAll(async () => {
	house = standStill();
	cookie = await cookies();
});
afterAll(letGo);
// at-home.ts settles a house for every test; this one reads its own from the database.
beforeEach(() => settleHere(PROFILE, Infinity));

const photo = (name: string) => `./snapshots/${name}`;
const pretty = (v: unknown) => `${JSON.stringify(v, null, "\t")}\n`;
const db = () => createClient("https://db.test", "sb_secret_made_up", { auth: { persistSession: false, autoRefreshToken: false } });
const asked = () => [...house.calls].sort();
const short = (v: unknown) => {
	const s = typeof v === "string" ? v : JSON.stringify(v);
	return s.length > 700 ? `${s.slice(0, 700)}… (${s.length} letters)` : s;
};

const ask = (method: string, path: string, headers: Record<string, string> = {}, body = "{}") =>
	worker.fetch(
		new Request(`https://haven.test${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(method === "GET" ? {} : { body }) }) as Parameters<typeof worker.fetch>[0],
		houseEnv(),
		ctx,
	);
const read = async (res: Response) => {
	// The connector's client_id is a name inside a protocol, and no news here.
	const text = (await res.text()).replace(/("client_id":)"[^"]+"/, '$1"the connector"');
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		return text;
	}
};

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

describe("the Worker's addresses", () => {
	it("what each one answers, to whom, and what it asks", async () => {
		const out: string[] = [];
		for (const path of PATHS) {
			for (const method of METHODS) {
				house.calls.length = 0;
				const res = await ask(method, path, { Cookie: cookie.fuseBox });
				const body = await read(res);
				const calls = asked();
				const nothing = res.status === 404 && typeof body === "object" && (body.error === "Not found" || body.error === "No such fuse.");
				if (nothing && path !== "/api/nothing-here") continue;
				const outside = await ask(method, path);
				await outside.text();
				const inside = await ask(method, path, { Cookie: cookie.house });
				await inside.text();
				out.push([`${method} ${path}`, `    outside ${outside.status}, in the house ${inside.status}, Fuse Box open ${res.status}`, `    → ${short(body)}`, ...calls.map((c) => `      ${c}`)].join("\n"));
			}
		}
		await expect(`${out.join("\n")}\n`).toMatchFileSnapshot(photo("addresses.txt"));
	}, 120_000);

	it("a light scene, tapped", async () => {
		house.calls.length = 0;
		const res = await ask("POST", "/api/home/scene", { Cookie: cookie.house }, JSON.stringify({ scene: "Film night" }));
		await expect(`${res.status} ${short(await read(res))}\n${asked().join("\n")}\n`).toMatchFileSnapshot(photo("light-scene.txt"));
	});

	it("knows every address the source names", () => {
		const source = (import.meta as unknown as { glob: (p: string, o: object) => unknown }).glob("../../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
		const missing: string[] = [];
		for (const [file, text] of Object.entries(source)) {
			const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
			for (const [, p] of code.matchAll(/["'`](\/(?:api|oauth|mcp)(?:\/[^"'`\s$?]*)?)["'`]/g)) if (p !== "/api/template" && !PATHS.some((q) => q === p || q.startsWith(p.endsWith("/") ? p : `${p}/`) || q.startsWith(`${p}?`))) missing.push(`${file}: ${p}`);
		}
		expect(missing).toEqual([]);
	});
});

/** Something in every named field, so a tool gets past "you must pass X". */
function args(schema: Record<string, unknown>): Record<string, unknown> {
	const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>;
	return Object.fromEntries(
		((schema.required ?? []) as string[]).map((k) => {
			const p = props[k] ?? {};
			return [k, p.enum?.[0] ?? (p.type === "number" || p.type === "integer" ? 1 : p.type === "boolean" ? true : p.type === "array" ? [] : p.type === "object" ? {} : /date|day/.test(k) ? "2026-12-14" : /id$/.test(k) ? UUID : "x")];
		}),
	);
}

const NEEDS = ["what's on the calendar", "write tonight's journal entry", "add a task", "find a notion page", "query a notion database", "read a page", "turn off the lights", "start the vacuum", "send a voice note", "make an image of us", "look at the gallery", "list every memory about family"];

describe("the companion's tools", () => {
	it("word for word, and what a search finds", async () => {
		const context = await buildToolContext(houseEnv(), db());
		const found = new Map(NEEDS.flatMap((n) => searchTools(n, context)).map((e) => [e.definition.name, e]));
		await expect(
			pretty({
				always: resolveDefinitions(residentDefinitions(), context),
				searches: Object.fromEntries(NEEDS.map((n) => [n, searchTools(n, context).map((e) => e.definition.name)])),
				found: [...found.values()].sort((a, b) => a.definition.name.localeCompare(b.definition.name)).map((e) => ({ ...resolveDefinitions([e.definition], context)[0], blurb: e.blurb })),
			}),
		).toMatchFileSnapshot(photo("tools.json"));
	});

	it("what each one does", async () => {
		const context = await buildToolContext(houseEnv(), db());
		const all = new Map([...residentDefinitions().map((d) => [d.name, d] as const), ...NEEDS.flatMap((n) => searchTools(n, context)).map((e) => [e.definition.name, e.definition] as const)]);
		const out: string[] = [];
		for (const [name, d] of [...all].sort(([a], [b]) => a.localeCompare(b))) {
			house.calls.length = 0;
			const given = args(d.input_schema);
			const r = await runTool(houseEnv(), db(), name, given);
			out.push([`${name} ${JSON.stringify(given)}`, `    → ${r.is_error ? "error: " : ""}${short(r.content)}`, ...asked().map((c) => `      ${c}`)].join("\n"));
		}
		await expect(`${out.join("\n")}\n`).toMatchFileSnapshot(photo("tool-calls.txt"));
	}, 60_000);

	/** In by the door, as an app comes: the house password, then a code, then a pass. */
	const pass = async () => {
		const redirect_uri = "https://claude.ai/api/mcp/auth_callback";
		const code_verifier = "a-made-up-verifier-that-is-long-enough";
		const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code_verifier)));
		const code_challenge = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
		const post = (path: string, fields: Record<string, string>) => ask("POST", path, {}, new URLSearchParams(fields).toString());
		const said = await post("/oauth/authorize", { response_type: "code", redirect_uri, code_challenge, code_challenge_method: "S256", password: "made-up-password" });
		const code = new URL(said.headers.get("Location")!).searchParams.get("code")!;
		return ((await read(await post("/oauth/token", { grant_type: "authorization_code", code, redirect_uri, code_verifier }))) as { access_token: string }).access_token;
	};

	it("through the connector", async () => {
		const bearer = await pass();
		const rpc = async (method: string, params: unknown) => (await read(await ask("POST", "/mcp", { Authorization: `Bearer ${bearer}` }, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })))) as { result?: Record<string, unknown>; error?: unknown };
		const { tools } = (await rpc("tools/list", {})).result as { tools: { name: string; inputSchema: Record<string, unknown> }[] };
		const out: string[] = [pretty(tools)];
		for (const t of tools) {
			house.calls.length = 0;
			const r = await rpc("tools/call", { name: t.name, arguments: args(t.inputSchema) });
			out.push([`${t.name}`, `    → ${short(r.result ?? r.error)}`, ...asked().map((c) => `      ${c}`)].join("\n"));
		}
		await expect(`${out.join("\n")}\n`).toMatchFileSnapshot(photo("connector.txt"));
	});
});

describe("what the companion is told", () => {
	it("the whole prompt, in its two parts", async () => {
		house.calls.length = 0;
		const p = await buildSystemPrompt(db(), houseEnv(), ["good evening"], true);
		await expect(`${typeof p === "string" ? p : pretty(p).replaceAll("\\n", "\n")}\n${asked().join("\n")}\n`).toMatchFileSnapshot(photo("prompt.txt"));
	});
});

describe("the scheduled job", () => {
	it("sweeps stuck pictures, checks the database is level, and nothing else", async () => {
		house.calls.length = 0;
		await worker.scheduled!({ scheduledTime: Date.UTC(2026, 11, 14, 10, 7), cron: "* * * * *", noRetry() {} } as ScheduledController, houseEnv(), ctx);
		await expect(`${asked().join("\n")}\n`).toMatchFileSnapshot(photo("every-minute.txt"));
	});
});
