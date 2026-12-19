import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The service itself, so this is the whole way round: house, service, Supabase and back.
import service from "../../connect/site/_worker.js";
import worker from "../src/index";
import { forgetKnown } from "../src/house-database";

const SECRET = "the-owners-made-up-secret-of-thirty-chars";
const HOUSE = "https://house.test";
const SERVICE = "https://haven-connect.pages.dev";
const REF = "abcdefghijklmnopqrst";
const APP = { CLIENT_ID: "made-up-id", CLIENT_SECRET: "made-up-client-secret" };

function world() {
	const w = { serviceUp: true, codes: new Map<string, string>(), granted: new Set<string>(), revoked: [] as string[], asked: [] as string[], there: true };
	vi.stubGlobal("fetch", async (to: Request | string | URL, init?: RequestInit) => {
		const req = new Request(to, init);
		const url = new URL(req.url);
		w.asked.push(`${req.method} ${url.host}${url.pathname}`);
		if (url.origin === SERVICE) {
			if (!w.serviceUp) throw new Error("nobody there");
			return service.fetch(req, APP);
		}
		if (url.host === `${REF}.supabase.co`) return Response.json([{ name: "front_room" }]);
		if (url.host !== "api.supabase.com") throw new Error(`asked ${url.host}`);
		if (url.pathname === "/v1/oauth/token") {
			const f = new URLSearchParams(await req.text());
			const want = w.codes.get(f.get("code") ?? "");
			w.codes.delete(f.get("code") ?? "");
			const got = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(f.get("code_verifier") ?? ""))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
			if (!want || want !== got) return Response.json({ message: "invalid_grant" }, { status: 400 });
			w.granted.add("sba_made_up_access");
			return Response.json({ access_token: "sba_made_up_access", refresh_token: "made-up-refresh", expires_in: 86400 }, { status: 201 });
		}
		if (url.pathname === "/v1/oauth/revoke") {
			w.revoked.push(((await req.json()) as { refresh_token: string }).refresh_token);
			w.granted.clear();
			return new Response(null, { status: 204 });
		}
		if (!w.granted.has((req.headers.get("Authorization") ?? "").replace("Bearer ", ""))) return Response.json({ message: "Unauthorized" }, { status: 401 });
		if (url.pathname === "/v1/organizations") return Response.json([{ slug: "alex", name: "Alex" }]);
		if (url.pathname === "/v1/projects") return Response.json({ ref: REF }, { status: 201 });
		if (url.pathname.endsWith("/database/query")) return Response.json([], { status: 201 });
		if (url.pathname.endsWith("/api-keys")) return Response.json([{ type: "secret", api_key: "sb_secret_made_up" }]);
		return Response.json({ ref: REF, status: "ACTIVE_HEALTHY" });
	});
	return w;
}

function house() {
	const kept = new Map<string, string>();
	const env = {
		ENVIRONMENT: "production",
		SESSION_SECRET: SECRET,
		VOICE_NOTES: {
			get: async (at: string) => (kept.has(at) ? { json: async () => JSON.parse(kept.get(at)!) } : null),
			put: async (at: string, v: string) => void kept.set(at, v),
			delete: async (at: string) => void kept.delete(at),
		},
	} as unknown as Env;
	const run = worker as unknown as { fetch: (r: Request, e: Env, c: unknown) => Promise<Response>; scheduled: (c: unknown, e: Env, x: unknown) => Promise<void> };
	let cookie = "";
	const ask = async (path: string, body?: Record<string, unknown>, as = cookie) => {
		const res = await run.fetch(new Request(`${HOUSE}/api/setup/${path}`, { headers: { Cookie: as }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) }), env, { waitUntil: () => {} });
		const set = res.headers.get("Set-Cookie");
		if (set) cookie = set.split(";")[0];
		return { status: res.status, set, ...((await res.json()) as Record<string, unknown>) } as { status: number; set: string | null } & Record<string, unknown>;
	};
	return { kept, env, ask, minute: () => run.scheduled({ scheduledTime: Date.now() }, env, {}), cookie: () => cookie };
}

/** What the owner's browser does: the yes, Supabase's page, and back. What the house's address ends with, or null. */
async function throughSupabase(w: ReturnType<typeof world>, to: string, code = "made-up-code"): Promise<URLSearchParams | null> {
	const page = await service.fetch(new Request(to), APP);
	const html = await page.text();
	const field = (n: string) => new RegExp(`name="${n}" value="([^"]*)"`).exec(html)?.[1] ?? "";
	const off = await service.fetch(new Request(`${SERVICE}/go`, { method: "POST", redirect: "manual", headers: { Origin: SERVICE, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ house: field("house"), nonce: field("nonce"), challenge: field("challenge") }).toString() }), APP);
	const supabase = new URL(off.headers.get("Location")!);
	w.codes.set(code, supabase.searchParams.get("code_challenge")!);
	const back = await service.fetch(new Request(`${SERVICE}/back?${new URLSearchParams({ code, state: supabase.searchParams.get("state")! })}`, { headers: { Cookie: off.headers.get("Set-Cookie")!.split(";")[0] }, redirect: "manual" }), APP);
	const home = new URL(back.headers.get("Location")!);
	expect(home.origin).toBe(HOUSE);
	return new URLSearchParams(home.hash.slice(1));
}

beforeEach(() => forgetKnown());
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("the Connect button, all the way round", () => {
	it("gets permission, builds the database, hands the permission back and forgets it", async () => {
		const w = world();
		const h = house();
		await h.ask("owner", { session_secret: SECRET });
		const { to } = await h.ask("connect/start", {});
		expect(String(to)).toMatch(/^https:\/\/haven-connect\.pages\.dev\/\?house=https%3A%2F%2Fhouse\.test&/);
		const said = (await throughSupabase(w, String(to)))!;

		// The page has been loaded again: only the cookie knows them now.
		expect(await h.ask("status")).toMatchObject({ database: "none", owner: true });
		expect((await h.ask("connect/finish", { code: said.get("connect"), nonce: said.get("nonce") })).ok).toBe(true);
		for (const note of h.kept.values()) for (const hidden of ["sba_made_up_access", "made-up-refresh"]) expect(note).not.toContain(hidden);

		expect(await h.ask("database/look", {})).toMatchObject({ ok: true, organisations: [{ slug: "alex" }] });
		expect((await h.ask("database/make", { organisation: "alex", city: "eu-west-2" })).ok).toBe(true);
		expect((await h.ask("database/build", {})).built).toEqual({ is: "ready" });
		expect(w.revoked).toEqual(["made-up-refresh"]);
		expect([...h.kept.keys()]).toEqual(["house/database.json"]);
	});

	it("is no good to anyone with the code and not the puzzle", async () => {
		const w = world();
		const h = house();
		await h.ask("owner", { session_secret: SECRET });
		const said = (await throughSupabase(w, String((await h.ask("connect/start", {})).to)))!;
		// Somebody who saw the code starts a try in a house of their own and puts it in there.
		const theirs = house();
		await theirs.ask("owner", { session_secret: SECRET });
		const own = new URL(String((await theirs.ask("connect/start", {})).to)).searchParams.get("nonce");
		expect((await theirs.ask("connect/finish", { code: said.get("connect"), nonce: own })).status).toBe(400);
		expect(w.granted.size).toBe(0);
	});

	it("takes only the try it made, once, and within the hour", async () => {
		const w = world();
		const h = house();
		await h.ask("owner", { session_secret: SECRET });
		let said = (await throughSupabase(w, String((await h.ask("connect/start", {})).to)))!;
		expect((await h.ask("connect/finish", { code: said.get("connect"), nonce: "another" })).status).toBe(400);
		expect((await h.ask("connect/finish", { code: said.get("connect"), nonce: said.get("nonce") })).ok).toBe(true);
		expect((await h.ask("connect/finish", { code: said.get("connect"), nonce: said.get("nonce") })).status).toBe(400);

		said = (await throughSupabase(w, String((await h.ask("connect/start", {})).to), "second"))!;
		vi.useFakeTimers({ now: Date.now() + 61 * 60_000 });
		expect((await h.ask("connect/finish", { code: said.get("connect"), nonce: said.get("nonce") })).status).toBe(400);
	});

	it("says when the service isn't there, so they can use a token", async () => {
		const w = world();
		w.serviceUp = false;
		const h = house();
		await h.ask("owner", { session_secret: SECRET });
		expect(await h.ask("connect/start", {})).toMatchObject({ ok: true, to: null });
		expect(h.kept.size).toBe(0);
	});

	it("asks for permission again when there's none, or Supabase has taken it away", async () => {
		const w = world();
		const h = house();
		await h.ask("owner", { session_secret: SECRET });
		expect(await h.ask("database/look", {})).toMatchObject({ status: 400, reconnect: true });
		const said = (await throughSupabase(w, String((await h.ask("connect/start", {})).to)))!;
		await h.ask("connect/finish", { code: said.get("connect"), nonce: said.get("nonce") });
		w.granted.clear();
		expect(await h.ask("database/look", {})).toMatchObject({ status: 400, reconnect: true, error: expect.stringMatching(/Press Connect Supabase/) });
		expect(h.kept.size).toBe(0);
	});

	it("hands back permission nobody went on to use", async () => {
		const w = world();
		const h = house();
		await h.ask("owner", { session_secret: SECRET });
		const said = (await throughSupabase(w, String((await h.ask("connect/start", {})).to)))!;
		await h.ask("connect/finish", { code: said.get("connect"), nonce: said.get("nonce") });
		await h.minute();
		expect(w.revoked).toEqual([]);
		vi.useFakeTimers({ now: Date.now() + 61 * 60_000 });
		await h.minute();
		expect(w.revoked).toEqual(["made-up-refresh"]);
		expect(h.kept.size).toBe(0);
	});
});

describe("remembering the owner", () => {
	it("knows the browser that gave the secret, for the setup pages and the rest of the day", async () => {
		world();
		const h = house();
		expect(await h.ask("status")).toMatchObject({ owner: false });
		const { set } = await h.ask("owner", { session_secret: SECRET });
		expect(set).toMatch(/^haven_owner=.*HttpOnly; Secure; SameSite=Strict; Path=\/api\/setup; Max-Age=43200$/);
		expect(set).not.toContain(SECRET);
		expect(await h.ask("status")).toMatchObject({ owner: true });
		vi.useFakeTimers({ now: Date.now() + 13 * 3_600_000 });
		expect(await h.ask("status")).toMatchObject({ owner: false });
	});

	it("takes nobody else's word for it", async () => {
		const w = world();
		const h = house();
		expect((await h.ask("owner", { session_secret: "a-guess" })).set).toBeNull();
		await h.ask("owner", { session_secret: SECRET });
		const [until, sig] = h.cookie().replace("haven_owner=", "").split(".");
		for (const forged of ["", `haven_owner=${Number(until) + 1}.${sig}`, `haven_owner=${until}.${"0".repeat(64)}`, `haven_owner=${until}.`, `vale_session=${until}.${sig}`]) {
			for (const what of ["connect/start", "connect/finish", "database/look", "database/make"]) expect((await h.ask(what, {}, forged)).status, `${what} as ${forged.slice(0, 20)}`).toBe(403);
		}
		expect(w.asked).toEqual([]);
	});
});
