/** The door an AI app comes in by, from outside: who gets in, what they're offered, and what they can't do. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { SHAREABLE, connectDoor, disconnectAll, loadDoor, saveDoor } from "../src/connect-door";
import { MEMORIES_READ, TOPICS } from "../src/connect-memories";
import { CATEGORIES } from "../src/tools";
import { mintFuseboxToken } from "../src/fusebox";
import { mintToken } from "../src/auth";
import { HOUSE as MANIFEST } from "../src/rooms";
import { chatTools } from "../src/room-code";
import { CALLBACK, PASSWORD, doorHouse, type Memory } from "./door-house";

const ALL = SHAREABLE.map((s) => s.id);
const TURN = "the-first-turn";
const set = (over: Record<string, unknown> = {}) => ({ "connect.settings": { on: true, change: false, rooms: ALL, turn: TURN, ...over } });
const db = () => createClient("https://db.test", "made-up", { auth: { persistSession: false, autoRefreshToken: false } });
const toolsOf = async (h: Awaited<ReturnType<typeof doorHouse>>, bearer: string) => (await h.rpc(bearer, "tools/list")).result!.tools!;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a door nobody has opened", () => {
	it("is shut every way round, whatever key is tried", async () => {
		const h = await doorHouse();
		expect((await h.knock("made-up-mcp-token", "tools/list")).status).toBe(503);
		expect((await h.ask("/.well-known/oauth-protected-resource")).status).toBe(503);
		expect((await h.ask("/oauth/token", { method: "POST", body: "grant_type=refresh_token" })).status).toBe(503);
		const page = await h.page();
		expect(page.status).toBe(503);
		expect(await page.text()).toContain("This door is shut");
		// The right password doesn't open it either.
		expect((await h.type(PASSWORD)).status).toBe(503);
	});
	it("stays shut when the house can't tell how it's set", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const h = await doorHouse(set());
		const { access_token } = await h.signIn();
		expect((await h.knock(access_token, "ping")).status).toBe(200);
		h.house.broken = true;
		expect((await h.knock(access_token, "ping")).status).toBe(503);
		expect((await h.type(PASSWORD)).status).toBe(503);
	});
	it("starts shut, with nothing ticked and nothing to change", async () => {
		await doorHouse();
		expect(await loadDoor(db())).toEqual({ on: false, change: false, rooms: [], topics: [], turn: "" });
	});
	it("a switch without a turn isn't open: there'd be nothing to tell a good pass by", async () => {
		const h = await doorHouse(set({ turn: "" }));
		expect((await h.page()).status).toBe(503);
	});
});

describe("coming in", () => {
	it("the whole way: the page, the password, the pass, the tools, a look, and a new pass", async () => {
		const h = await doorHouse(set());
		expect(await (await h.ask("/.well-known/oauth-protected-resource/mcp")).json()).toMatchObject({ resource: "https://house.test/mcp" });
		expect(await (await h.ask("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: [CALLBACK] }) })).json()).toMatchObject({ client_id: "haven-os" });

		const said = await h.type(PASSWORD);
		expect(said.status).toBe(302);
		const to = new URL(said.headers.get("Location")!);
		expect([to.origin + to.pathname, to.searchParams.get("state")]).toEqual([CALLBACK, "st4te"]);

		const pass = (await (await h.swap(h.codeFrom(said))).json()) as { access_token: string; refresh_token: string };
		expect((await h.rpc(pass.access_token, "initialize")).result!.serverInfo!.name).toBe("haven-os");
		expect((await toolsOf(h, pass.access_token)).length).toBeGreaterThan(5);
		const looked = await h.rpc(pass.access_token, "tools/call", { name: "birthday_list", arguments: {} });
		expect(looked.result!.isError).toBeFalsy();

		const again = (await (await h.refresh(pass.refresh_token)).json()) as { access_token: string };
		expect((await h.knock(again.access_token, "ping")).status).toBe(200);
	});

	it("the page says what's shared, and isn't kept or shown inside another page", async () => {
		const h = await doorHouse(set({ rooms: ["kitchen", "birthdays"] }));
		const res = await h.page();
		expect([res.headers.get("Cache-Control"), res.headers.get("Content-Security-Policy")]).toEqual(["no-store", "frame-ancestors 'none'"]);
		const html = await res.text();
		expect(html).toContain("It can look at: The Kitchen and Birthdays. It can't change anything.");
		// In this house's colours, not the first house's.
		expect(html).not.toMatch(/#1B7B7E|#0F1717|#C44545|Fraunces/i);
		expect(html).toContain("width:min(396px,92vw);box-sizing:border-box}");
		h.prefs.set("connect.settings", set({ rooms: ["kitchen"], change: true })["connect.settings"]);
		expect(await (await h.page()).text()).toContain("It can look at: The Kitchen. It can change things there too.");
		h.prefs.set("connect.settings", set({ rooms: [] })["connect.settings"]);
		expect(await (await h.page()).text()).toContain("Nothing is shared with it yet.");
		h.prefs.set("connect.settings", set({ rooms: [], topics: ["work", "health"], change: true })["connect.settings"]);
		const memories = await (await h.page()).text();
		expect(memories).toContain("It can read memories about: health and work. It can't change them.");
		expect(memories).not.toContain("It can look at");
	});

	it("only Claude's own address gets an answer", async () => {
		const h = await doorHouse(set());
		expect((await h.type(PASSWORD, { redirect_uri: "https://elsewhere.test/callback" })).status).toBe(400);
	});

	it("five wrong passwords, and it waits, even for the right one", async () => {
		const h = await doorHouse(set());
		for (let i = 0; i < 4; i++) {
			const no = await h.type("not-it");
			expect(no.status).toBe(401);
			expect(await no.text()).toContain("That's not the house password.");
		}
		expect(await (await h.type("not-it")).text()).toContain("Too many wrong passwords.");
		const right = await h.type(PASSWORD);
		expect([right.status, right.headers.get("Location")]).toEqual([401, null]);
		// The front door counts the same tries.
		const front = await h.ask("/api/login", { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.7" }, body: JSON.stringify({ password: PASSWORD }) });
		expect(front.status).toBe(429);
	});

	it("a made-up pass, a code used as a pass, and the wrong verifier get nowhere", async () => {
		const h = await doorHouse(set());
		const code = h.codeFrom(await h.type(PASSWORD));
		for (const bad of ["", "fake.token", "made-up-mcp-token", code]) {
			const res = await h.knock(bad, "tools/list");
			expect(res.status).toBe(401);
			expect(res.headers.get("WWW-Authenticate")).toContain("oauth-protected-resource");
		}
		expect((await h.swap(code, "a-different-verifier-entirely-not-the-real-one")).status).toBe(400);
	});

	it("a pass for this door opens nothing else in the house", async () => {
		const h = await doorHouse(set());
		const { access_token } = await h.signIn();
		for (const headers of [{ Authorization: `Bearer ${access_token}` }, { Cookie: `vale_session=${encodeURIComponent(access_token)}; vale_fusebox=${encodeURIComponent(access_token)}` }] as Record<string, string>[]) {
			expect((await h.ask("/api/history", { headers })).status).toBe(401);
			expect((await h.ask("/api/fusebox/connect", { headers })).status).toBe(401);
		}
	});
});

describe("ending it", () => {
	it("disconnecting stops every pass at once: the one in use, the one kept for later, and a code on its way", async () => {
		const h = await doorHouse(set());
		const pass = await h.signIn();
		const code = h.codeFrom(await h.type(PASSWORD));
		await disconnectAll(db());
		expect((await h.knock(pass.access_token, "ping")).status).toBe(401);
		expect(await (await h.refresh(pass.refresh_token)).json()).toEqual({ error: "invalid_grant" });
		expect((await h.swap(code)).status).toBe(400);
		// And the password lets it back in.
		expect((await h.knock((await h.signIn()).access_token, "ping")).status).toBe(200);
	});
	it("switching off only pauses it", async () => {
		const h = await doorHouse(set());
		const { access_token } = await h.signIn();
		await saveDoor(db(), { on: false, change: false, rooms: ALL });
		expect((await h.knock(access_token, "ping")).status).toBe(503);
		await saveDoor(db(), { on: true, change: false, rooms: ALL });
		expect((await h.knock(access_token, "ping")).status).toBe(200);
	});
});

describe("what it's offered", () => {
	it("every tool that can reach the door has been decided on, and nothing here is made up", () => {
		const atTheDoor = ["generate_image", "list_recent_images", ...chatTools(MANIFEST).map(({ tool }) => tool.name)].sort();
		expect(SHAREABLE.flatMap((s) => Object.keys(s.tools)).sort()).toEqual(atTheDoor);
	});
	it("only what's ticked, and a tick for a room that's been taken out shares nothing", async () => {
		const h = await doorHouse(set({ rooms: ["noticeboard", "kitchen"] }));
		const { access_token } = await h.signIn();
		expect((await toolsOf(h, access_token)).map((t) => t.name)).toEqual(["kitchen_today", "kitchen_suggest", "kitchen_pantry", "kitchen_recipes", "kitchen_list", "noticeboard_read"].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)));
		h.prefs.set("house.rooms_taken_out", ["kitchen"]);
		expect((await toolsOf(h, access_token)).map((t) => t.name)).toEqual(["noticeboard_read"]);
		expect((await h.rpc(access_token, "tools/call", { name: "kitchen_today", arguments: {} })).error!.message).toContain("Unknown tool");
	});
	it("with nothing ticked there's nothing there, and a tool that isn't shared answers like one that doesn't exist", async () => {
		const h = await doorHouse(set({ rooms: [] }));
		const { access_token } = await h.signIn();
		expect(await toolsOf(h, access_token)).toEqual([]);
		for (const name of ["birthday_list", "generate_image", MEMORIES_READ, "enumerate_memories_by_category", "write_memory", "toString"]) {
			expect((await h.rpc(access_token, "tools/call", { name, arguments: {} })).error).toEqual({ code: -32602, message: `Unknown tool "${name}"` });
		}
	});
});

const ORDER = chatTools(MANIFEST).map(({ tool }) => tool.name);
const LOOKS = SHAREABLE.flatMap((s) => Object.entries(s.tools)).filter(([, kind]) => kind !== "change").map(([name]) => name);
const CHANGES = SHAREABLE.flatMap((s) => Object.entries(s.tools)).filter(([, kind]) => kind === "change").map(([name]) => name);

describe("looking only", () => {
	it("offers what looks, marked as looking, and nothing that changes things", async () => {
		const h = await doorHouse(set());
		const tools = await toolsOf(h, (await h.signIn()).access_token);
		expect(tools.map((t) => t.name).sort()).toEqual([...LOOKS].sort());
		expect(tools.every((t) => t.annotations!.readOnlyHint)).toBe(true);
	});
	it("asked by name anyway, nothing that changes things runs", async () => {
		const h = await doorHouse(set());
		const { access_token } = await h.signIn();
		h.writes.length = 0;
		for (const name of CHANGES) expect((await h.rpc(access_token, "tools/call", { name, arguments: { action: "read" } })).error!.message).toContain("Unknown tool");
		for (const [name, asked] of [
			["kitchen_list", { action: "add", labels: ["Milk"] }],
			["kitchen_list", { action: " ADD ", labels: ["Milk"] }],
			["kitchen_list", { action: { toString: "read" } }],
			["wardrobe_basics", { set: "Socks" }],
			["wardrobe_basics", { set: [{ name: "Socks", qty: 3 }] }],
			["wardrobe_basics", { adjust: [{ name: "Socks", by: 1 }] }],
			["wardrobe_basics", { remove: ["Socks"] }],
		] as const) {
			const r = await h.rpc(access_token, "tools/call", { name, arguments: asked });
			expect([r.result!.isError, r.result!.content![0].text]).toEqual([true, expect.stringContaining("only lets you look")]);
		}
		expect(h.writes).toEqual([]);
	});
	it("no looking tool writes anything down", async () => {
		const h = await doorHouse(set());
		const { access_token } = await h.signIn();
		const wrote: Record<string, string[]> = {};
		for (const name of LOOKS) {
			h.writes.length = 0;
			await h.rpc(access_token, "tools/call", { name, arguments: {} });
			if (h.writes.length) wrote[name] = [...h.writes];
		}
		expect(wrote).toEqual({});
	});
	it("one question stays well inside the 50 outside calls a free house gets", async () => {
		const h = await doorHouse(set());
		const { access_token } = await h.signIn();
		const most = { name: "", calls: 0 };
		for (const name of LOOKS) {
			h.calls.length = 0;
			await h.rpc(access_token, "tools/call", { name, arguments: {} });
			if (h.calls.length > most.calls) Object.assign(most, { name, calls: h.calls.length });
		}
		expect(most.calls).toBeLessThan(35);
	});
});

describe("changing things, once the owner says so", () => {
	it("offers everything in the ticked rooms, each marked for what it does", async () => {
		const h = await doorHouse(set({ change: true, rooms: ["birthdays", "wardrobe"] }));
		const { access_token } = await h.signIn();
		const tools = await toolsOf(h, access_token);
		const hint = (name: string) => tools.find((t) => t.name === name)?.annotations?.readOnlyHint;
		expect([hint("birthday_list"), hint("birthday_save"), hint("wardrobe_basics"), hint("kitchen_log")]).toEqual([true, false, false, undefined]);
		h.writes.length = 0;
		await h.rpc(access_token, "tools/call", { name: "birthday_save", arguments: { name: "Sam", date: "04-03" } });
		expect(h.writes).toEqual(["POST db.test/rest/v1/birthdays"]);
	});
});

describe("memories", () => {
	const memory = (over: Partial<Memory>): Memory => ({ id: over.title ?? "m", title: "A title", content: "Some words.", type: "canon", category: "health", active: true, entry_date: null, updated_at: "2026-01-01T10:00:00Z", ...over });
	const read = async (h: Awaited<ReturnType<typeof doorHouse>>, bearer: string, args: Record<string, unknown> = {}) => {
		const text = (await h.rpc(bearer, "tools/call", { name: MEMORIES_READ, arguments: args })).result!.content![0].text;
		return { text, titles: text.startsWith("{") ? (JSON.parse(text) as { memories: { title: string }[] }).memories.map((m) => m.title) : null };
	};

	it("the topics are the ones a memory can be filed under, each with its own words", () => {
		expect(TOPICS.map((t) => t.id)).toEqual(CATEGORIES);
		expect(new Set(TOPICS.map((t) => t.what)).size).toBe(TOPICS.length);
	});

	it("with every room ticked and no topic, there's no such tool and nothing asks for a memory", async () => {
		const h = await doorHouse(set({ change: true }));
		const { access_token } = await h.signIn();
		expect((await toolsOf(h, access_token)).map((t) => t.name)).not.toContain(MEMORIES_READ);
		expect((await h.rpc(access_token, "tools/call", { name: MEMORIES_READ, arguments: { topic: "health" } })).error!.message).toContain("Unknown tool");
		expect(h.asked).toEqual([]);
	});

	it("only the ticked topics come out, and never what's archived, finished or roleplay", async () => {
		const h = await doorHouse(set({ rooms: [], topics: ["health", "work"] }));
		h.house.memories = [
			memory({ title: "Sleeps badly", updated_at: "2026-01-03T10:00:00Z" }),
			memory({ title: "The Monday shift", category: "work", type: "anchor", updated_at: "2026-01-02T10:00:00Z" }),
			memory({ title: "A day", type: "daily", entry_date: "2025-12-31" }),
			memory({ title: "Not ticked", category: "people" }),
			memory({ title: "Archived", active: false }),
			memory({ title: "Finished", type: "resolved" }),
			memory({ title: "A scene", type: "roleplay" }),
			memory({ title: "A kind nobody has decided on", type: "secret" }),
		];
		const { access_token } = await h.signIn();
		const all = await read(h, access_token);
		expect(all.titles).toEqual(["Sleeps badly", "The Monday shift", "A day"]);
		expect(JSON.parse(all.text)).toEqual({
			topics_shared: ["health", "work"],
			memories: [
				{ title: "Sleeps badly", memory: "Some words.", topic: "health", date: "2026-01-03" },
				{ title: "The Monday shift", memory: "Some words.", topic: "work", date: "2026-01-02" },
				{ title: "A day", memory: "Some words.", topic: "health", date: "2025-12-31" },
			],
		});
		expect((await read(h, access_token, { topic: " Work " })).titles).toEqual(["The Monday shift"]);
		expect((await read(h, access_token, { words: "monday" })).titles).toEqual(["The Monday shift"]);
		expect((await read(h, access_token, { words: "monday badly" })).titles).toEqual([]);
	});

	it("asking for a topic that isn't ticked gets the ones that are, and the database is never asked", async () => {
		const h = await doorHouse(set({ rooms: [], topics: ["health"] }));
		h.house.memories = [memory({ title: "Not ticked", category: "people" })];
		const { access_token } = await h.signIn();
		for (const topic of ["people", "nonsense", "health,people", "health)"]) expect((await read(h, access_token, { topic })).text).toBe(`Nothing is shared under "${topic}". Shared: health.`);
		expect(h.asked).toEqual([]);
	});

	it("whatever is asked, the question keeps to the ticked topics", async () => {
		const h = await doorHouse(set({ rooms: [], topics: ["health"] }));
		h.house.memories = [memory({ title: "Not ticked", category: "people" }), memory({ title: "Archived", active: false })];
		const { access_token } = await h.signIn();
		for (const args of [{ words: "*),category.eq.people,(title.ilike.*" }, { words: "ticked&category=in.(people)" }, { topic: ["people"] }, { topic: { toString: "people" } }, { category: "people", active: false }, { page: -4 }, { page: "x" }, { words: 7 }])
			expect((await read(h, access_token, args)).titles, JSON.stringify(args)).toEqual([]);
		for (const q of h.asked) {
			expect([q.getAll("category"), q.getAll("active"), q.getAll("type")]).toEqual([["in.(health)"], ["eq.true"], ["in.(anchor,canon,daily,weekly)"]]);
			for (const or of q.getAll("or")) expect(or).toMatch(/^\(title\.ilike\.\*[\p{L}\p{N}]+\*,content\.ilike\.\*[\p{L}\p{N}]+\*\)$/u);
		}
		expect(h.asked.length).toBe(8);
	});

	it("comes a page at a time", async () => {
		const h = await doorHouse(set({ rooms: [], topics: ["health"] }));
		h.house.memories = Array.from({ length: 31 }, (_, i) => memory({ id: String(i), title: `Number ${i}`, updated_at: new Date(Date.UTC(2026, 0, 1, 0, 60 - i)).toISOString() }));
		const { access_token } = await h.signIn();
		const first = await read(h, access_token);
		expect([first.titles!.length, JSON.parse(first.text).more]).toEqual([30, "Ask for page 2."]);
		const second = await read(h, access_token, { page: 2 });
		expect([second.titles, JSON.parse(second.text).more]).toEqual([["Number 30"], undefined]);
	});

	it("is only ever a tool that looks, even where changes are allowed, and unticking takes it away at once", async () => {
		const h = await doorHouse(set({ rooms: ["birthdays"], topics: ["health"], change: true }));
		const { access_token } = await h.signIn();
		const tool = (await toolsOf(h, access_token)).find((t) => t.name === MEMORIES_READ)!;
		expect(tool.annotations!.readOnlyHint).toBe(true);
		expect(JSON.stringify(tool)).not.toMatch(/people|\{user\}|\{companion\}/);
		h.writes.length = 0;
		await read(h, access_token);
		expect(h.writes).toEqual([]);
		await saveDoor(db(), { on: true, change: true, rooms: ["birthdays"], topics: [] });
		expect((await toolsOf(h, access_token)).map((t) => t.name)).not.toContain(MEMORIES_READ);
	});
});

describe("the Fuse Box page's side of it", () => {
	const cookie = async (h: Awaited<ReturnType<typeof doorHouse>>) => {
		const secret = (h.env as unknown as { SESSION_SECRET: string }).SESSION_SECRET;
		return `vale_session=${encodeURIComponent(await mintToken(secret))}; vale_fusebox=${encodeURIComponent(await mintFuseboxToken(secret))}`;
	};
	it("shows the door shut, opens it, and never says the turn", async () => {
		const h = await doorHouse();
		const Cookie = await cookie(h);
		const send = async (path: string, body?: unknown) => {
			const res = await h.ask(`/api/fusebox/${path}`, { headers: { Cookie }, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
			return { status: res.status, said: (await res.json()) as { ok: boolean; on: boolean; address: string; rooms: { id: string; shared: boolean }[]; topics: { id: string; shared: boolean }[] } };
		};
		const before = await send("connect");
		expect(before.said).toMatchObject({ ok: true, on: false, change: false, address: "https://house.test/mcp" });
		expect(before.said.rooms.map((r) => [r.id, r.shared])).toEqual(ALL.map((id) => [id, false]));
		expect(before.said.topics.map((t) => [t.id, t.shared])).toEqual(CATEGORIES.map((id) => [id, false]));

		const after = await send("connect/save", { on: true, change: false, rooms: ["kitchen"] });
		expect(after.said.rooms.filter((r) => r.shared).map((r) => r.id)).toEqual(["kitchen"]);
		const kept = h.prefs.get("connect.settings") as { turn: string };
		expect(kept).toMatchObject({ on: true, change: false, rooms: ["kitchen"] });
		expect(kept.turn).not.toBe("");
		expect(JSON.stringify(after.said)).not.toContain(kept.turn);

		const { access_token } = await h.signIn();
		expect((await send("connect/disconnect", {})).said).toMatchObject({ ok: true, on: true });
		expect((await h.knock(access_token, "ping")).status).toBe(401);

		expect((await send("connect/save", { on: true, change: false, rooms: [], topics: ["work"] })).said.topics.filter((t) => t.shared).map((t) => t.id)).toEqual(["work"]);
		// A page from before there were topics leaves them as they were, and so does disconnecting.
		await send("connect/save", { on: true, change: false, rooms: ["kitchen"] });
		expect((await send("connect/disconnect", {})).said.topics.filter((t) => t.shared).map((t) => t.id)).toEqual(["work"]);

		for (const bad of [{ on: true, change: false, rooms: [], topics: ["secrets"] }, { on: true, change: false, rooms: [], topics: "work" }, {}, { on: "yes", change: false, rooms: [] }, { on: true, change: false, rooms: ["cellar"] }, { on: true, change: false, rooms: [7] }]) expect((await send("connect/save", bad)).status).toBe(400);
	});
	it("a locked Fuse Box changes nothing", async () => {
		const h = await doorHouse();
		const res = await h.ask("/api/fusebox/connect/save", { method: "POST", body: JSON.stringify({ on: true, change: true, rooms: ALL }) });
		expect(res.status).toBe(401);
		expect(h.prefs.has("connect.settings")).toBe(false);
	});
	it("a room that isn't in the house isn't on the page", async () => {
		const h = await doorHouse({ "house.rooms_taken_out": ["wardrobe"] });
		const res = await h.ask("/api/fusebox/connect", { headers: { Cookie: await cookie(h) } });
		expect(((await res.json()) as { rooms: { id: string }[] }).rooms.map((r) => r.id)).toEqual(ALL.filter((id) => id !== "wardrobe"));
	});
});

it("what it calls itself is Haven, never the house's name", () => expect(connectDoor.name).toBe("haven-os"));
