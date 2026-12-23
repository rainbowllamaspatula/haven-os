import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { asksFor } from "../src/house-asks";
import { handleWaitingKeys } from "../src/routes/fusebox/waiting-keys";
import { movingIn, settleRooms } from "../src/moving-in";
import { checkHousePassword, setupRequired } from "../src/setup";
import { HOUSE_ROOMS } from "../../shared/house-rooms";

const SECRET = "the-owners-made-up-secret-of-thirty-chars";
const ROOMS = HOUSE_ROOMS.map((r) => r.id);

/** Enough of a database, over the wire: the settings, the rooms, and the function that puts a room in. */
function house(good: Record<string, boolean> = {}) {
	const prefs = new Map<string, unknown>();
	const rooms = new Set(["front_room"]);
	const files: { room: string; version: number }[] = [{ room: "core", version: 99 }];
	const prompts: string[] = [];
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (to: Request | string | URL, init?: RequestInit) => {
		const req = new Request(to, init);
		const url = new URL(req.url);
		const q = url.searchParams;
		if (url.host !== "db.test") {
			asked.push(`${url.host} ${req.headers.get("x-api-key") ?? req.headers.get("xi-api-key") ?? req.headers.get("Authorization")}`);
			if (url.host === "api.elevenlabs.io" && good["api.elevenlabs.io"]) return Response.json({ voices: [{ voice_id: "v1", name: "Wren" }] });
			if (url.host === "api.anthropic.com" && good[url.host]) return Response.json({ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }, { id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6" }] });
			return good[url.host] ? Response.json({ results: [], data: [] }) : Response.json({}, { status: 401 });
		}
		const table = url.pathname.replace("/rest/v1/", "");
		if (table === "rpc/apply_room_file") {
			const b = (await req.json()) as { p_room: string; p_version: number };
			files.push({ room: b.p_room, version: b.p_version });
			if (ROOMS.includes(b.p_room)) rooms.add(b.p_room);
			return Response.json({ applied: true });
		}
		if (table === "rpc/save_prompt_version") {
			prompts.push(((await req.json()) as { p_content: string }).p_content);
			return Response.json(null);
		}
		if (table === "rooms") return Response.json([...rooms].map((name) => ({ name })));
		if (table === "room_files") return Response.json(files);
		if (table !== "preferences") throw new Error(`asked for ${table}`);
		const want = q.get("key") ?? "";
		const match = (k: string) => (want.startsWith("eq.") ? k === want.slice(3) : want.startsWith("in.") ? want.slice(4, -1).split(",").map((x) => x.replaceAll('"', "")).includes(k) : want.startsWith("like.") ? k.startsWith(want.slice(5, -1)) : true);
		if (req.method === "POST") {
			for (const row of [(await req.json()) as { key: string; value: unknown }].flat()) if (!(req.headers.get("prefer")?.includes("ignore") && prefs.has(row.key))) prefs.set(row.key, row.value);
			return new Response(null, { status: 201 });
		}
		if (req.method === "DELETE") {
			for (const k of [...prefs.keys()]) if (match(k)) prefs.delete(k);
			return new Response(null, { status: 204 });
		}
		return Response.json([...prefs].filter(([k]) => match(k)).map(([key, value]) => ({ key, value, updated_at: "2026-12-19T00:00:00Z" })));
	});
	const env = { SESSION_SECRET: SECRET, SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "k", NOTION_VERSION: "2025-09-03" } as unknown as Env;
	return { prefs, rooms, prompts, asked, env, good };
}
async function client(env: Env): Promise<SupabaseClient> {
	const { createClient } = await import("@supabase/supabase-js");
	return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

type Said = Record<string, unknown> & { status: number };
async function owner(h: ReturnType<typeof house>) {
	let cookie = "";
	const ask = async (path: string, body?: Record<string, unknown>, as?: string): Promise<Said> => {
		const url = new URL(`https://house.test/api/setup/${path}`);
		const res = await movingIn(new Request(url, { headers: { Cookie: as ?? cookie }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) }), url, h.env, await client(h.env));
		if (!res) return { status: 0 };
		cookie = res.headers.get("Set-Cookie")?.split(";")[0] ?? cookie;
		return { status: res.status, ...((await res.json()) as Record<string, unknown>) };
	};
	expect((await ask("owner", { session_secret: SECRET })).ok).toBe(true);
	return ask;
}
/** The usual choice: Anthropic's key, and the usual Claude. */
async function onAnthropic(ask: Awaited<ReturnType<typeof owner>>, key = "k") {
	expect((await ask("brain/key", { service: "anthropic", key })).ok).toBe(true);
	expect((await ask("brain/choose", { service: "anthropic" })).ok).toBe(true);
	return ask("status");
}
const WHO = { house_name: "Lantern House", companion_name: "Robin", user_name: "Alex", timezone: "Europe/London", static_prompt: "You are Robin." };

afterEach(() => vi.unstubAllGlobals());

describe("which keys a house asks for", () => {
	const ids = (rooms: string[], extras: string[] = []) => asksFor(rooms, extras).map((a) => a.id);
	it("is none, for a house with only the Front Room: what the companion thinks with is a choice of its own", () => {
		expect(asksFor([], [])).toEqual([]);
		expect(ids(["noticeboard", "kitchen", "wardrobe"])).toEqual([]);
	});
	it("is every key there is, when they choose everything", () => {
		const all = asksFor(ROOMS, ["memory", "voice"]);
		expect(all.flatMap((a) => a.keys).sort()).toEqual(["ELEVENLABS_API_KEY", "GETIMG_API_KEY", "HA_MCP_URL", "HA_TOKEN", "NOTION_TOKEN", "OPENROUTER_API_KEY"]);
	});
	it("asks once for a key, and for an address and its token together", () => {
		expect(asksFor(["workshop"], [])[0]).toMatchObject({ keys: ["NOTION_TOKEN"], rooms: ["workshop"] });
		expect(asksFor(["hearth"], [])[0]).toMatchObject({ keys: ["HA_MCP_URL", "HA_TOKEN"], rooms: ["hearth"] });
	});
});

describe("a house being set up", () => {
	it("goes step by step, and comes back to the one it had got to", async () => {
		const h = house({ "api.anthropic.com": true, "api.notion.com": true, "api.elevenlabs.io": true });
		const ask = await owner(h);
		const at = async () => (await ask("status")).at;
		expect(await at()).toBe("password");
		expect((await ask("password", { password: "a-good-password" })).at).toBe("rooms");
		expect(await at()).toBe("rooms");

		const rooms = await ask("rooms", { rooms: ["workshop", "gallery", "the-moon"], extras: ["voice", "wings"] });
		expect(rooms).toMatchObject({ at: "brain", thinks: false, rooms: ["workshop", "gallery"], extras: ["voice"] });
		expect([...h.rooms].sort()).toEqual(["front_room", "gallery", "workshop"]);
		expect((rooms.asks as { id: string }[]).map((a) => a.id)).toEqual(["ELEVENLABS_API_KEY", "NOTION_TOKEN", "GETIMG_API_KEY"]);

		expect(await onAnthropic(ask, " sk-ant-made-up \n")).toMatchObject({ at: "keys", thinks: true });
		expect(h.asked.at(-1)).toBe("api.anthropic.com sk-ant-made-up");
		expect(h.prefs.get("brain.model")).toBe("claude-sonnet-4-6");
		await ask("keys", { id: "ELEVENLABS_API_KEY", values: { ELEVENLABS_API_KEY: "el" } });
		await ask("keys", { id: "NOTION_TOKEN", values: { NOTION_TOKEN: "ntn" } });
		expect((await ask("later", { id: "GETIMG_API_KEY" })).at).toBe("notion");
		expect(await ask("notion")).toMatchObject({ status: 200, ok: true, choices: { tasks: [] } });
		expect((await ask("notion/done", {})).at).toBe("names");
		expect(await ask("voices")).toMatchObject({ voices: [{ id: "v1", name: "Wren" }] });

		expect(await setupRequired(h.env, await client(h.env))).toBe(true);
		expect((await ask("finish", { ...WHO, voice_id: "v1" })).ok).toBe(true);
		const db = await client(h.env);
		expect(await setupRequired(h.env, db)).toBe(false);
		expect(await checkHousePassword(h.env, db, "a-good-password")).toBe(true);
		expect(h.prompts).toEqual(["You are Robin."]);
		expect(h.prefs.get("identity.profile")).toMatchObject({ companion_name: "Robin", timezone: "Europe/London" });
		expect(h.prefs.get("identity.voice")).toMatchObject({ voice_id: "v1" });
		expect(h.prefs.has("setup.progress")).toBe(false);
	});

	it("keeps no password anyone could read, and opens no door with it until the end", async () => {
		const h = house();
		const ask = await owner(h);
		await ask("password", { password: "a-good-password" });
		expect(JSON.stringify([...h.prefs])).not.toContain("a-good-password");
		expect(await checkHousePassword(h.env, await client(h.env), "a-good-password")).toBe(false);
		expect(JSON.stringify(await ask("status"))).not.toContain("salt");
	});

	it("keeps a key only if it works, and says why when it doesn't", async () => {
		const h = house();
		const ask = await owner(h);
		await ask("password", { password: "a-good-password" });
		await ask("rooms", { rooms: [], extras: [] });
		for (const [service, who] of [["anthropic", "Anthropic"], ["openrouter", "OpenRouter"]]) {
			expect(await ask("brain/key", { service, key: "wrong" })).toMatchObject({ status: 400, ok: false, error: `${who} didn't accept that key. Copy it again, all of it, or make a new one.` });
		}
		expect([...h.prefs.keys()]).toEqual(["setup.progress"]);
		expect((await ask("status")).at).toBe("brain");
		h.good["api.anthropic.com"] = true;
		expect(await onAnthropic(ask, "right")).toMatchObject({ at: "names" });
	});

	it("can't open with nothing to think with, and won't take a key nothing needs", async () => {
		const h = house({ "api.getimg.ai": true });
		const ask = await owner(h);
		await ask("password", { password: "a-good-password" });
		await ask("rooms", { rooms: [] });
		expect((await ask("later", { id: "ANTHROPIC_API_KEY" })).status).toBe(400);
		expect((await ask("keys", { id: "GETIMG_API_KEY", values: { GETIMG_API_KEY: "x" } })).status).toBe(400);
		expect((await ask("brain/key", { service: "anthropic", key: " " })).error).toBe("Paste the key first.");
		expect((await ask("finish", WHO)).error).toMatch(/nothing to think with/);
		expect(h.asked).toEqual([]);
	});

	it("lets them change their mind about rooms, and asks again for what was left for later", async () => {
		const h = house({ "api.anthropic.com": true });
		const ask = await owner(h);
		await ask("password", { password: "a-good-password" });
		await ask("rooms", { rooms: ["gallery", "kitchen"] });
		await onAnthropic(ask);
		expect((await ask("later", { id: "GETIMG_API_KEY" })).at).toBe("names");
		const again = await ask("rooms", { rooms: ["gallery"] });
		expect(again).toMatchObject({ at: "keys", rooms: ["gallery"] });
		expect(h.prefs.get("house.rooms_taken_out")).toContain("kitchen");
		expect((again.asks as { id: string; done: boolean; later: boolean }[]).map((a) => [a.id, a.done, a.later])).toEqual([["GETIMG_API_KEY", false, false]]);
	});

	it("can't be finished before its steps, and says what's missing", async () => {
		const h = house({ "api.anthropic.com": true });
		const ask = await owner(h);
		expect((await ask("finish", WHO)).error).toMatch(/a step before this one/);
		expect((await ask("password", { password: "short" })).error).toMatch(/at least 8/);
		await ask("password", { password: "a-good-password" });
		await ask("rooms", { rooms: [] });
		await onAnthropic(ask);
		expect((await ask("finish", { ...WHO, static_prompt: " " })).error).toMatch(/who your companion is/);
		expect((await ask("finish", { ...WHO, companion_name: "" })).status).toBe(400);
		expect(await setupRequired(h.env, await client(h.env))).toBe(true);
	});

	it("tells a stranger only that it isn't set up, and does nothing for them", async () => {
		const h = house({ "api.anthropic.com": true });
		const ask = await owner(h);
		await ask("password", { password: "a-good-password" });
		const before = JSON.stringify([...h.prefs]);
		expect(await ask("status", undefined, "")).toEqual({ status: 200, ok: true, setup_required: true, owner: false });
		for (const what of ["password", "rooms", "keys", "later", "notion/done", "notion/save", "brain/key", "brain/choose", "brain/models", "finish"]) expect((await ask(what, { password: "another-password", rooms: [], id: "ANTHROPIC_API_KEY", values: { ANTHROPIC_API_KEY: "x" }, ...WHO }, "haven_owner=1.2")).status, what).toBe(403);
		for (const what of ["voices", "notion", "notion/databases", "brain", "brain/anthropic", "brain/openrouter"]) expect((await ask(what, undefined, "")).status, what).toBe(403);
		expect((await ask("owner", { session_secret: "a-guess" }, "")).status).toBe(403);
		expect(JSON.stringify([...h.prefs])).toBe(before);
	});

	it("answers nothing that isn't a step", async () => {
		const ask = await owner(house());
		expect((await ask("complete", {})).status).toBe(0);
		expect((await ask("notion/everything", {})).status).toBe(0);
		expect((await ask("brain/everything", {})).status).toBe(0);
	});
});

it("puts in the rooms picked, with what they stand on, and leaves the rest", async () => {
	const h = house();
	await settleRooms(await client(h.env), ["hearth"]);
	expect([...h.rooms].sort()).toEqual(["front_room", "hearth"]);
});

describe("keys that wait in the Fuse Box", () => {
	const keysPage = (h: ReturnType<typeof house>) => async (body?: unknown) => {
		const url = new URL("https://house.test/api/fusebox/waiting");
		const res = (await handleWaitingKeys(new Request(url, body ? { method: "POST", body: JSON.stringify(body) } : {}) as never, url, h.env, await client(h.env), {}))!;
		return { status: res.status, ...((await res.json()) as { ok: boolean; error?: string; waiting?: { id: string }[] }) };
	};
	const ids = (said: { waiting?: { id: string }[] }) => said.waiting?.map((a) => a.id);

	it("what was skipped waits, a voice too, and goes when it's added", async () => {
		const h = house({ "api.anthropic.com": true });
		const ask = await owner(h);
		await ask("password", { password: "a-front-door-key" });
		await ask("rooms", { rooms: ["gallery"], extras: ["voice"] });
		await onAnthropic(ask, "sk-good");
		await ask("later", { id: "ELEVENLABS_API_KEY" });
		await ask("later", { id: "GETIMG_API_KEY" });
		expect(await ask("finish", WHO)).toMatchObject({ ok: true });

		const page = keysPage(h);
		expect(ids(await page())).toEqual(["ELEVENLABS_API_KEY", "GETIMG_API_KEY"]);
		// One that doesn't work isn't kept, and goes on waiting.
		expect(await page({ id: "ELEVENLABS_API_KEY", values: { ELEVENLABS_API_KEY: "sk_bad" } })).toMatchObject({ status: 400, ok: false });
		expect(h.prefs.has("keys.kept.ELEVENLABS_API_KEY")).toBe(false);
		expect(ids(await page())).toEqual(["ELEVENLABS_API_KEY", "GETIMG_API_KEY"]);
		h.good["api.elevenlabs.io"] = true;
		expect(ids(await page({ id: "ELEVENLABS_API_KEY", values: { ELEVENLABS_API_KEY: "sk_good" } }))).toEqual(["GETIMG_API_KEY"]);
		expect(h.prefs.has("keys.kept.ELEVENLABS_API_KEY")).toBe(true);
		expect((await page({ id: "ELEVENLABS_API_KEY", values: { ELEVENLABS_API_KEY: "sk_good" } })).status).toBe(404);
	});
	it("a room taken out stops asking, and one added asks for its own", async () => {
		const h = house();
		const page = keysPage(h);
		h.prefs.set("keys.health.ANTHROPIC_API_KEY", { ok: true, tested_at: "2026-12-19T00:00:00Z" });
		expect(ids(await page())).toEqual([]);
		h.rooms.add("hearth");
		expect((await page()).waiting).toEqual([{ id: "HA_MCP_URL", keys: ["HA_MCP_URL", "HA_TOKEN"], rooms: ["hearth"] }]);
		h.prefs.set("house.rooms_taken_out", ["hearth"]);
		expect(ids(await page())).toEqual([]);
	});
	it("Anthropic's waits only for a house that thinks with it", async () => {
		const h = house();
		expect(ids(await keysPage(h)())).toEqual(["ANTHROPIC_API_KEY"]);
		for (const service of ["openrouter", "other"]) {
			h.prefs.set("brain.provider", { service });
			expect(ids(await keysPage(h)())).toEqual([]);
		}
	});
	it("a key that's in and failing isn't waiting: the list under it says so", async () => {
		const h = house();
		h.prefs.set("keys.health.ANTHROPIC_API_KEY", { ok: false, tested_at: "2026-12-19T00:00:00Z" });
		expect(ids(await keysPage(h)())).toEqual([]);
	});
	it("a key a new version brought waits under its own name", async () => {
		const h = house();
		h.prefs.set("keys.health.ANTHROPIC_API_KEY", { ok: true, tested_at: "2026-12-19T00:00:00Z" });
		h.prefs.set("keys.wanted", ["SOMETHING_NEW_KEY"]);
		expect(ids(await keysPage(h)())).toEqual(["SOMETHING_NEW_KEY"]);
	});
});
