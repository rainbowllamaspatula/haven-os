/**
 * A pretend house, for photographing what the Worker does (proof.spec.ts).
 * Every key is made up, and every outside call is stopped here and written
 * down, with what it sent. Nothing reaches a real database or a real service.
 *
 * The database answers like an almost empty one. Notion answers with a small
 * made-up workspace, because the Workshop's Projects, blocks, journal and tasks
 * live there. The clock stands still.
 */
import { vi } from "vitest";
import { mintToken } from "../../src/auth";
import { mintFuseboxToken } from "../../src/fusebox";
import { DEFAULT_SETTINGS } from "../../src/kitchen/rules";

export const UUID = "11111111-1111-4111-8111-111111111111";
export const NOW = new Date("2026-12-13T14:10:00.000Z");
const SESSION_SECRET = "made-up-session-secret";

const KEYS = ["ANTHROPIC_API_KEY", "ELEVENLABS_API_KEY", "GETIMG_API_KEY", "HA_MCP_URL", "HA_TOKEN", "NOTION_TOKEN", "OPENROUTER_API_KEY"];

export const PROFILE = { house_name: "Lantern House", companion_name: "Robin", user_name: "Alex", companion_role: "partner", timezone: "Europe/London" };

const ds = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-2222-4222-8222-222222222222`;
export const BLOCK = {
	name: "Reading",
	icon: "ti-book",
	sources: [{ data_source_id: ds(5), accent: "teal", properties: ["Due", "Tag"] }],
	sort: { property: "Due", direction: "asc" },
};

const SETTINGS: Record<string, unknown> = {
	// The door is open, everything is ticked, and an app may change things (connect-door.ts).
	"connect.settings": { on: true, change: true, rooms: ["kitchen", "wardrobe", "birthdays", "noticeboard", "gallery"], topics: ["health", "people"], turn: "the-made-up-turn" },
	"identity.profile": PROFILE,
	"identity.voice": { voice_id: "voice", model_id: "eleven_v3" },
	"hearth.registry": { scene_lights: ["Lamp", "Shelf"], scenes: [{ name: "Film night", icon: "ti-movie", values: [30, 0] }, { name: "Reading", icon: "ti-book", values: [80, 40] }], goodnight: { light: "Lamp", brightness: 20 } },
	"hearth.vacuums": [{ name: "Robo", areas: ["Kitchen", "Hallway"] }],
	"hearth.audio": { everywhere: null, areas: [{ area: "Kitchen", speakers: ["Kitchen speaker"] }] },
	"workshop.mappings": { journal_ds: ds(1), projects_db: ds(2), projects_ds: ds(3), jayhq_page: ds(6), snugglezone_page: ds(7), tasks_ds: ds(4) },
	// The owner's picks on the Notion page (Wave 7b, item 3), matched to the pretend Notion's own columns.
	"workshop.notion": {
		tasks: [{ id: ds(4), title: "Tasks", columns: { title: "Title", due: "Due", category: "Tag" } }],
		projects: [{ id: ds(3), title: "Projects", columns: { title: "Project", status: "Status", priority: "Priority", category: "Category", target: "Target", completed: "Completion Date" } }],
		journal: [{ id: ds(1), title: "Journal", columns: { title: "Title", date: "Due", tags: "Tag" } }],
		roots: { companion: ds(6), workspace: ds(7) },
	},
	"workshop.blocks": [BLOCK],
	// As a new house has it: no quick button until an item is named.
	"kitchen.settings": DEFAULT_SETTINGS,
};

const ROOMS = [
	["front_room", "Front Room", "ti-message-circle"],
	["workshop", "Workshop", "ti-tools"],
	["hearth", "The Hearth", "ti-home"],
	["gallery", "Gallery", "ti-photo"],
	["kitchen", "The Kitchen", "ti-tools-kitchen-2"],
	["wardrobe", "The Dressing Room", "ti-hanger"],
	["noticeboard", "Noticeboard", "ti-pin"],
].map(([name, display_name, icon], i) => ({ id: UUID, name, display_name, icon, sort_order: i + 1, status: "live", state: {}, last_entered_at: null }));

const bucket = {
	get: async () => null,
	head: async () => null,
	put: async () => null,
	delete: async () => undefined,
	list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
};

export function houseEnv(over: Record<string, unknown> = {}): Env {
	return {
		ENVIRONMENT: "production",
		SUPABASE_URL: "https://db.test",
		SUPABASE_SERVICE_ROLE_KEY: "sb_secret_made_up",
		NOTION_VERSION: "2025-09-03",
		CF_ACCOUNT_ID: "account",
		CF_STORE_ID: "store",
		CF_SECRETS_STORE_TOKEN: "made-up",
		GALLERY_BUCKET: "gallery",
		R2_ACCESS_KEY_ID: "made-up",
		R2_SECRET_ACCESS_KEY: "made-up",
		VALE_PASSWORD: "made-up-password",
		SESSION_SECRET,
		ASSETS: {
			fetch: async (r: Request) => {
				const { pathname } = new URL(r.url);
				const type = pathname === "/sw.js" ? "text/javascript" : pathname === "/manifest.webmanifest" ? "application/manifest+json" : "text/html";
				return new Response(type === "text/html" ? '<html><head><title>Haven OS</title><style id="decor"></style></head></html>' : type.includes("json") ? '{"name":"Haven OS"}' : "", { headers: { "Content-Type": type } });
			},
		},
		VOICE_NOTES: bucket,
		GALLERY: bucket,
		...Object.fromEntries(KEYS.map((k) => [k, { get: async () => (k.endsWith("_URL") ? `https://${k.slice(0, -4).toLowerCase().replaceAll("_", "-")}.test` : `made-up-${k}`) }])),
		...over,
	} as unknown as Env;
}

export const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

export async function cookies() {
	const house = `vale_session=${encodeURIComponent(await mintToken(SESSION_SECRET))}`;
	return { house, fuseBox: `${house}; vale_fusebox=${encodeURIComponent(await mintFuseboxToken(SESSION_SECRET))}` };
}

function rowsFor(url: URL): unknown[] {
	const table = url.pathname.slice("/rest/v1/".length);
	if (table === "rooms") return ROOMS;
	// Its database is level with the code (house-rooms.spec.ts has one that isn't).
	if (table === "room_files") return ["core", "workshop", "hearth", "gallery", "kitchen", "birthdays", "wardrobe", "noticeboard"].map((room) => ({ room, version: 99 }));
	if (table === "prompt_versions") return [{ id: UUID, content: "You are {companion}, {user}'s {companion_role}. You live in {house}.", label: "The first one", is_active: true, created_at: NOW.toISOString() }];
	if (table === "preferences") {
		const key = url.searchParams.get("key") ?? "";
		const setting = key.slice("eq.".length);
		if (setting in SETTINGS) return [{ key: setting, value: SETTINGS[setting] }];
		if (key.startsWith("in.")) return key.slice(4, -1).split(",").map((k) => k.replaceAll('"', "")).filter((k) => k in SETTINGS).map((k) => ({ key: k, value: SETTINGS[k] }));
		if (key.startsWith("like.keys.health.")) return KEYS.map((k) => ({ key: `keys.health.${k}`, value: { ok: true, tested_at: NOW.toISOString(), detail: "" } }));
	}
	return [];
}

// ── The made-up Notion ──────────────────────────────────────────────────────

const words = (s: string) => [{ type: "text", plain_text: s, text: { content: s } }];
const page = (id: string, properties: Record<string, unknown>) => ({ object: "page", id, url: `https://notion.test/${id}`, created_time: NOW.toISOString(), last_edited_time: NOW.toISOString(), parent: { type: "data_source_id", data_source_id: ds(3) }, properties });
const PAGES: Record<string, unknown[]> = {
	[ds(3)]: [
		page("p1", { Project: { type: "title", title: words("Paint the shed") }, Status: { type: "status", status: { name: "In progress" } }, Priority: { type: "select", select: { name: "High" } }, Category: { type: "multi_select", multi_select: [{ name: "Home" }] }, Target: { type: "date", date: { start: "2027-01-31", end: null } }, "Completion Date": { type: "date", date: null } }),
		page("p2", { Project: { type: "title", title: [] }, Status: { type: "status", status: null } }),
	],
	[ds(5)]: [
		page("b1", { Title: { type: "title", title: words("Chapter two") }, Due: { type: "date", date: { start: "2026-12-20", end: null } }, Tag: { type: "multi_select", multi_select: [{ name: "Novel", color: "blue" }] } }),
		page("b2", { Title: { type: "title", title: words("Chapter one") }, Due: { type: "date", date: { start: "2026-12-14", end: null } }, Tag: { type: "select", select: { name: "Poem", color: "red" } } }),
	],
};
/** What a search finds: a journal entry, a page on its own, and a project's row (which the finder leaves out). */
const titled = (s: string) => ({ Name: { type: "title", title: words(s) } });
const FOUND = [
	{ ...page("j1", titled("A quiet evening")), parent: { type: "data_source_id", data_source_id: ds(1) } },
	{ ...page("w1", titled("Plans")), parent: { type: "workspace", workspace: true } },
	...PAGES[ds(3)],
];
function notion(method: string, path: string, sent: string): unknown {
	const [, what, id, more] = path.slice("/v1".length).split("/");
	if (what === "data_sources" && more === "query") return { object: "list", results: PAGES[id] ?? [], has_more: false, next_cursor: null };
	if (what === "data_sources") return { object: "data_source", id, title: words("A source"), properties: { Title: { name: "Title", type: "title" }, Due: { name: "Due", type: "date" }, Tag: { name: "Tag", type: "multi_select" }, Sum: { name: "Sum", type: "formula" } } };
	if (what === "search") return { object: "list", results: sent.includes('"data_source"') ? [{ object: "data_source", id: ds(3), title: words("Projects"), url: "https://notion.test/ds", parent: { type: "database_id", database_id: ds(2) } }] : FOUND, has_more: false, next_cursor: null };
	if (what === "pages") return page(method === "POST" ? "new-page" : id, (PAGES[ds(3)][0] as { properties: Record<string, unknown> }).properties);
	if (what === "blocks") return { object: "list", results: method === "GET" ? [{ object: "block", id: "k1", type: "paragraph", has_children: false, paragraph: { rich_text: words("Two coats.") } }] : [], has_more: false, next_cursor: null };
	return { object: what, id };
}

/** Stop the clock, the random ids and every outside call. `calls` collects what the Worker sent. */
export function standStill() {
	const state = { calls: [] as string[] };
	vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
	vi.spyOn(crypto, "randomUUID").mockReturnValue(UUID);
	vi.spyOn(crypto, "getRandomValues").mockImplementation((into) => {
		if (into) new Uint8Array(into.buffer, into.byteOffset, into.byteLength).fill(7);
		return into;
	});
	vi.spyOn(Math, "random").mockReturnValue(0.5);
	for (const level of ["error", "warn", "log"] as const) vi.spyOn(console, level).mockImplementation(() => {});
	const wait = globalThis.setTimeout;
	vi.stubGlobal("setTimeout", (fn: () => void, _ms?: number, ...rest: []) => wait(fn, 0, ...rest));
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		const sent = typeof init?.body === "string" ? init.body : "";
		const query = [...url.searchParams].map(([k, v]) => `${k}=${v}`).join("&");
		state.calls.push(`${method} ${url.host}${decodeURIComponent(url.pathname)}${query && `?${query}`}${sent && ` ${sent.length > 600 ? `${sent.slice(0, 600)}… (${sent.length} letters)` : sent}`}`);
		if (url.host === "api.notion.com") return Response.json(notion(method, url.pathname, sent));
		if (url.host !== "db.test") return new Response("not here", { status: 503 });
		if (url.pathname.startsWith("/rest/v1/rpc/")) return Response.json(null);
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		if (method !== "GET" && method !== "HEAD" && !(headers.get("Prefer") ?? "").includes("return=representation")) return new Response(null, { status: 201 });
		const rows = method === "GET" ? rowsFor(url) : [];
		if ((headers.get("Accept") ?? "").includes("pgrst.object")) {
			return rows.length === 1
				? Response.json(rows[0])
				: Response.json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: "", hint: null }, { status: 406 });
		}
		return Response.json(rows, { headers: { "Content-Range": `${rows.length ? `0-${rows.length - 1}` : "*"}/${rows.length}` } });
	});
	return state;
}

export function letGo() {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
}
