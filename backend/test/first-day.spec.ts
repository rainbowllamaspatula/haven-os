import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { forgetKnown, homeEnv, whereItIs } from "../src/house-database";
import { unseal } from "../src/house-keys";
import EXAMPLE from "../../.env.example?raw";

const SECRET = "the-owners-made-up-secret-of-thirty-chars";
const TOKEN = "sbp_made_up_token";
const REF = "abcdefghijklmnopqrst";
const KEY = "sb_secret_made_up";

/** One bucket, in your head. */
function bucket() {
	const kept = new Map<string, string>();
	return {
		kept,
		bucket: {
			get: async (at: string) => (kept.has(at) ? { json: async () => JSON.parse(kept.get(at)!) } : null),
			put: async (at: string, v: string) => void kept.set(at, v),
			delete: async (at: string) => void kept.delete(at),
		},
	};
}

/** A made-up Supabase account, and the project in it once there is one. */
function supabase() {
	const account = {
		asked: [] as string[],
		sent: [] as { name: string; region_selection: { code: string }; db_pass: string }[],
		full: false,
		permits: true,
		status: "COMING_UP",
		there: true,
		sqlFails: false,
		hidden: false,
		rest: 200,
		sql: [] as string[],
	};
	vi.stubGlobal("fetch", async (to: Request | string | URL, init?: RequestInit) => {
		const url = new URL(to instanceof Request ? to.url : String(to));
		const method = init?.method ?? "GET";
		account.asked.push(`${method} ${url.host}${url.pathname}`);
		if (url.host === `${REF}.supabase.co`) return account.rest === 200 ? Response.json([{ name: "front_room" }]) : Response.json({ message: "not yet" }, { status: account.rest });
		if (url.host !== "api.supabase.com") throw new Error(`asked ${url.host}`);
		if (new Headers(init?.headers).get("Authorization") !== `Bearer ${TOKEN}`) return Response.json({ message: "Unauthorized" }, { status: 401 });
		if (!account.permits) return Response.json({ message: "Forbidden" }, { status: 403 });
		if (url.pathname === "/v1/organizations") return Response.json([{ slug: "made-up-org", name: "Alex" }]);
		if (url.pathname === "/v1/projects") {
			if (account.full) return Response.json({ message: "members have reached their maximum limits for the number of active free projects", error: { code: "entitlement_required", feature: "free_project_limit" } }, { status: 400 });
			account.sent.push(JSON.parse(String(init?.body)));
			return Response.json({ ref: REF, status: "COMING_UP" }, { status: 201 });
		}
		if (!account.there) return Response.json({ message: "Project not found" }, { status: 404 });
		if (url.pathname.endsWith("/database/query")) {
			if (account.sqlFails) return Response.json({ message: "connection refused" }, { status: 500 });
			account.sql.push(JSON.parse(String(init?.body)).query);
			return Response.json([], { status: 201 });
		}
		if (url.pathname.endsWith("/api-keys")) return Response.json([{ type: "publishable", name: "default", api_key: "sb_publishable_x" }, { type: "secret", name: "default", api_key: account.hidden ? "sb_secret_ab···" : KEY }]);
		return Response.json({ ref: REF, status: account.status });
	});
	return account;
}

function house(more: Record<string, unknown> = {}) {
	const b = bucket();
	const env = {
		ENVIRONMENT: "production",
		SESSION_SECRET: SECRET,
		VOICE_NOTES: b.bucket,
		ASSETS: { fetch: async () => new Response("<html>the app</html>", { headers: { "Content-Type": "text/html" } }) },
		...more,
	} as unknown as Env;
	const ask = async (path: string, body?: Record<string, unknown>, as: Env = env) => {
		const res = await (worker as unknown as { fetch: (r: Request, e: Env, c: unknown) => Promise<Response> }).fetch(
			new Request(`https://house.test${path}`, body ? { method: "POST", body: JSON.stringify(body) } : {}),
			as,
			{ waitUntil: () => {} },
		);
		const text = await res.text();
		return { status: res.status, text, ...(text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : {}) } as { status: number; text: string } & Record<string, unknown>;
	};
	const owner = (path: string, more: Record<string, unknown> = {}) => ask(`/api/setup/${path}`, { session_secret: SECRET, token: TOKEN, ...more });
	return { env, ask, owner, kept: b.kept };
}
const CITY = { organisation: "made-up-org", city: "ap-southeast-2" };

beforeEach(() => forgetKnown());
afterEach(() => vi.unstubAllGlobals());

describe("a house with no database yet", () => {
	it("shows its wizard, says where it's got to, and opens nothing else", async () => {
		supabase();
		const { ask } = house();
		expect((await ask("/")).text).toContain("the app");
		expect(await ask("/api/setup/status")).toMatchObject({ ok: true, setup_required: true, database: "none" });
		for (const path of ["/api/history", "/api/fusebox/keys", "/mcp", "/oauth/authorize"]) expect((await ask(path)).status, path).toBe(403);
		expect((await ask("/api/login", { password: "x" })).status).toBe(403);
	});

	it("does nothing for anyone without its secret, and never asks Supabase on their word", async () => {
		const account = supabase();
		const { ask, kept } = house();
		for (const what of ["owner", "database/look", "database/make", "database/build"]) {
			expect((await ask(`/api/setup/${what}`, { session_secret: "a-guess", token: TOKEN, ...CITY })).status, what).toBe(403);
		}
		expect(account.asked).toEqual([]);
		expect(kept.size).toBe(0);
	});

	it("does nothing each minute until it has one", async () => {
		const account = supabase();
		await (worker as unknown as { scheduled: (c: unknown, e: Env, x: unknown) => Promise<void> }).scheduled({ scheduledTime: Date.now() }, house().env, {});
		expect(account.asked).toEqual([]);
	});

	it("leaves alone a house that was given one at Deploy", async () => {
		const given = { SUPABASE_URL: "https://mine.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k" };
		const { env } = house({ ...given, VOICE_NOTES: null });
		expect(await homeEnv(env)).toEqual(env);
	});
});

describe("building it", () => {
	it("makes the project, waits for it, builds, and keeps the key scrambled", async () => {
		const account = supabase();
		const { owner, env, kept, ask } = house();
		expect(await owner("database/look")).toMatchObject({ ok: true, database: "none", organisations: [{ slug: "made-up-org", name: "Alex" }] });
		expect((await owner("database/make", CITY)).ok).toBe(true);
		expect(account.sent[0]).toMatchObject({ organization_slug: "made-up-org", region_selection: { type: "specific", code: "ap-southeast-2" } });
		expect(await ask("/api/setup/status")).toMatchObject({ database: "made" });

		expect((await owner("database/build")).built).toMatchObject({ is: "waiting", for: "project" });
		expect(account.sql).toEqual([]);
		account.status = "ACTIVE_HEALTHY";
		account.sqlFails = true;
		expect((await owner("database/build")).built).toMatchObject({ is: "waiting", for: "tables", why: "connection refused" });
		account.sqlFails = false;
		account.rest = 404;
		expect((await owner("database/build")).built).toMatchObject({ is: "waiting", for: "key" });
		expect((await whereItIs(env)).is).toBe("made");
		account.rest = 200;
		expect((await owner("database/build")).built).toEqual({ is: "ready" });
		expect(account.sql[0]).toContain("apply_room_file");

		const note = kept.get("house/database.json")!;
		for (const hidden of [KEY, TOKEN, account.sent[0].db_pass, SECRET]) expect(note).not.toContain(hidden);
		expect(await unseal(SECRET, "SUPABASE_SERVICE_ROLE_KEY", JSON.parse(note).key)).toBe(KEY);
		expect(await homeEnv(env)).toMatchObject({ SUPABASE_URL: `https://${REF}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: KEY });
	});

	it("goes on with the one it started, however often it's asked", async () => {
		const account = supabase();
		const { owner } = house();
		await owner("database/make", CITY);
		await owner("database/make", CITY);
		expect(account.sent).toHaveLength(1);
		expect(await owner("database/look")).toMatchObject({ database: "made" });
	});

	it("says an account is full, and makes nothing", async () => {
		const account = supabase();
		account.full = true;
		const { owner, kept } = house();
		const said = await owner("database/make", CITY);
		expect(said.status).toBe(400);
		expect(said.error).toMatch(/already has its two free projects/);
		expect(kept.size).toBe(0);
	});

	it("says what's wrong with a token, and never with a 401, which the app would reload at", async () => {
		const account = supabase();
		const { owner } = house();
		expect(await owner("database/look", { token: "sbp_wrong" })).toMatchObject({ status: 400, error: expect.stringMatching(/didn't accept that token/) });
		account.permits = false;
		expect(await owner("database/look")).toMatchObject({ status: 400, error: expect.stringMatching(/isn't allowed to/) });
		expect(await owner("database/look", { token: " " })).toMatchObject({ status: 400 });
	});

	it("won't keep a key it was only shown half of", async () => {
		const account = supabase();
		const { owner, env } = house();
		await owner("database/make", CITY);
		Object.assign(account, { status: "ACTIVE_HEALTHY", hidden: true });
		expect((await owner("database/build")).error).toMatch(/secret part hidden/);
		expect((await whereItIs(env)).is).toBe("made");
	});

	it("starts over when the project was deleted before it was finished", async () => {
		const account = supabase();
		const { owner, env } = house();
		await owner("database/make", CITY);
		account.there = false;
		expect((await owner("database/build")).error).toMatch(/Let's make it again/);
		expect((await whereItIs(env)).is).toBe("none");
	});

	it("takes only a city it offered", async () => {
		const account = supabase();
		expect((await house().owner("database/make", { ...CITY, city: "the-moon" })).status).toBe(400);
		expect(account.sent).toEqual([]);
	});
});

describe("a lived-in house whose secret has changed", () => {
	const livedIn = async () => {
		const account = supabase();
		account.status = "ACTIVE_HEALTHY";
		const was = house();
		await was.owner("database/make", CITY);
		await was.owner("database/build");
		forgetKnown();
		account.sql.length = 0;
		const env = { ...was.env, SESSION_SECRET: "another-secret-altogether-of-thirty" } as Env;
		const now = (path: string, more: Record<string, unknown> = {}) => was.ask(`/api/setup/${path}`, { session_secret: "another-secret-altogether-of-thirty", token: TOKEN, ...more }, env);
		return { account, env, now, ask: (path: string) => was.ask(path, undefined, env) };
	};

	it("says it's shut, and never offers a new database", async () => {
		const { account, now, ask } = await livedIn();
		expect(await ask("/api/setup/status")).toMatchObject({ database: "shut" });
		await now("database/make", CITY);
		expect(account.sent).toHaveLength(1);
	});

	it("opens the same one again, and touches nothing in it", async () => {
		const { account, now, env } = await livedIn();
		expect((await now("database/build")).built).toEqual({ is: "ready" });
		expect(account.sql).toEqual([]);
		expect(await whereItIs(env)).toMatchObject({ is: "ready", ref: REF, key: KEY });
	});

	it("keeps hold of it when the token is from somebody else's account", async () => {
		const { account, now, env } = await livedIn();
		account.there = false;
		expect((await now("database/build")).error).toMatch(/can't see your house's own project/);
		expect((await whereItIs(env)).is).toBe("shut");
	});

	it("never takes a note it can't read for no note at all", async () => {
		supabase();
		const { env, kept } = house();
		kept.set("house/database.json", "{}");
		await expect(whereItIs(env)).rejects.toThrow();
	});
});

describe("a secret anybody could guess", () => {
	it("doesn't make whoever has it the owner, and says what to do", async () => {
		const { isOwner, isOwnerHere, notOwner, ownerPass } = await import("../src/owner");
		const example = /^SESSION_SECRET=(.+)$/m.exec(EXAMPLE)![1];
		for (const easy of [example, "short", "               "]) {
			const env = { SESSION_SECRET: easy } as Env;
			expect(isOwner(env, easy), easy).toBe(false);
			const pass = await ownerPass(env);
			expect(await isOwnerHere(new Request("https://house.test", { headers: { Cookie: pass.split(";")[0] } }), env), easy).toBe(false);
			expect(notOwner(env)).toContain("30 characters or more");
		}
		const env = { SESSION_SECRET: SECRET } as Env;
		expect(isOwner(env, SECRET)).toBe(true);
		expect(notOwner(env)).toContain("isn't this house's session secret");
	});
});
