/**
 * A made-up house to knock at from outside: its settings and rooms are kept in
 * memory, the password is the hashed kind the setup wizard keeps, and nothing
 * leaves it. `calls` is every outside call it made, `writes` the ones that changed something.
 */
import { vi } from "vitest";
import worker from "../src/index";
import { hashPassword } from "../src/setup";

export const HOUSE = "https://house.test";
export const PASSWORD = "made-up-house-password";
export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "a-made-up-verifier-that-is-long-enough-for-pkce";
const ROOMS = ["front_room", "workshop", "hearth", "gallery", "kitchen", "wardrobe", "noticeboard"];

export type Rpc = { result?: { tools?: { name: string; annotations?: { readOnlyHint: boolean } }[]; content?: { text: string }[]; isError?: boolean; serverInfo?: { name: string } }; error?: { code: number; message: string } };

export type Memory = { id: string; title: string; content: string; type: string; category: string; active: boolean; entry_date: string | null; updated_at: string };

/** The memories a question asks for, the way the database reads it. */
function found(rows: Memory[], q: URLSearchParams): Memory[] {
	const among = (column: string) => q.get(column)?.match(/^in\.\((.*)\)$/)?.[1].split(",") ?? [];
	const has = (m: Memory) => q.getAll("or").every((or) => [...or.matchAll(/(title|content)\.ilike\.\*(.*?)\*/g)].some(([, column, word]) => m[column as "title" | "content"].toLowerCase().includes(word.toLowerCase())));
	const from = Number(q.get("offset") ?? 0);
	return rows
		.filter((m) => String(m.active) === q.get("active")?.slice(3) && among("type").includes(m.type) && among("category").includes(m.category) && has(m))
		.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
		.slice(from, from + Number(q.get("limit") ?? 1000));
}

export async function doorHouse(settings: Record<string, unknown> = {}) {
	const prefs = new Map<string, unknown>(Object.entries({ "house.set_up": true, "auth.password": await hashPassword(PASSWORD), ...settings }));
	const house = { prefs, rooms: [...ROOMS], calls: [] as string[], writes: [] as string[], broken: false, memories: [] as Memory[], asked: [] as URLSearchParams[] };

	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const method = init?.method ?? "GET";
		const call = `${method} ${url.host}${url.pathname}`;
		house.calls.push(call);
		// Reading the calendar is a question put to the database, asked as a POST.
		if (method !== "GET" && method !== "HEAD" && !url.pathname.endsWith("/rpc/read_calendar")) house.writes.push(call);
		if (url.host !== "db.test") return new Response("not here", { status: 503 });
		const table = url.pathname.slice("/rest/v1/".length);
		if (table === "rooms") return Response.json(house.rooms.map((name) => ({ id: name, name, display_name: name, status: "live" })));
		if (table === "memories") {
			house.asked.push(url.searchParams);
			return Response.json(found(house.memories, url.searchParams));
		}
		if (table !== "preferences") return Response.json([]);
		const key = url.searchParams.get("key") ?? "";
		if (house.broken && key.includes("connect.settings")) return Response.json({ message: "the database is asleep" }, { status: 500 });
		if (method === "POST") {
			const row = JSON.parse(String(init?.body)) as { key: string; value: unknown };
			prefs.set(row.key, row.value);
			return new Response(null, { status: 201 });
		}
		if (method === "DELETE") {
			if (key.startsWith("eq.")) prefs.delete(key.slice(3));
			return new Response(null, { status: 204 });
		}
		const wanted = key.startsWith("eq.") ? [key.slice(3)] : key.startsWith("in.") ? key.slice(4, -1).split(",").map((k) => k.replaceAll('"', "")) : [];
		return Response.json(wanted.filter((k) => prefs.has(k)).map((k) => ({ key: k, value: prefs.get(k) })));
	});

	const env = {
		ENVIRONMENT: "production",
		SUPABASE_URL: "https://db.test",
		SUPABASE_SERVICE_ROLE_KEY: "made-up",
		SESSION_SECRET: "made-up-session-secret",
		// Left over from another way in. It opens nothing here.
		GALLERY_MCP_TOKEN: "made-up-mcp-token",
	} as unknown as Env;
	const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
	const ask = (path: string, init?: RequestInit) => worker.fetch(new Request(`${HOUSE}${path}`, { redirect: "manual", ...init }) as Parameters<typeof worker.fetch>[0], env, ctx);

	const form = async (over: Record<string, string> = {}) => {
		const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER)));
		const code_challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		return new URLSearchParams({ response_type: "code", client_id: "haven-os", redirect_uri: CALLBACK, state: "st4te", code_challenge, code_challenge_method: "S256", ...over });
	};
	/** The page the owner sees when Claude knocks. */
	const page = async (over?: Record<string, string>) => ask(`/oauth/authorize?${await form(over)}`);
	/** The password, typed on that page. */
	const type = async (password: string, over: Record<string, string> = {}) =>
		ask("/oauth/authorize", { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.7" }, body: (await form({ ...over, password })).toString() });
	const token = (fields: Record<string, string>) => ask("/oauth/token", { method: "POST", body: new URLSearchParams(fields).toString() });
	const swap = (code: string, verifier = VERIFIER) => token({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: verifier });
	const refresh = (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token });
	const codeFrom = (res: Response) => new URL(res.headers.get("Location")!).searchParams.get("code")!;
	/** The whole way in, as Claude and the owner do it between them. */
	const signIn = async () => (await (await swap(codeFrom(await type(PASSWORD)))).json()) as { access_token: string; refresh_token: string };
	const knock = (bearer: string, method: string, params: unknown = {}) =>
		ask("/mcp", { method: "POST", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
	const rpc = async (bearer: string, method: string, params?: unknown) => (await (await knock(bearer, method, params)).json()) as Rpc;

	return { ...house, house, env, ask, page, type, swap, refresh, codeFrom, signIn, knock, rpc };
}
