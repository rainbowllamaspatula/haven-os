import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pretendDb, type Pretend } from "./pretend-db";
import { FILES } from "../src/house-files";
import { newer } from "../src/house-updates";
import { handleUpdatesCircuit } from "../src/routes/fusebox/updates";

// A house on 1.0.0, a pretend GitHub with 1.2.0 on it, and a pretend Cloudflare.
const MINE = "11111111-2222-4333-8444-555555555555";
const NEXT = "bbbbbbbb-2222-4333-8444-555555555555";
const TRIGGER = "aaaaaaaa-2222-4333-8444-555555555555";
const LEVEL = FILES.map((f) => ({ room: f.room, version: f.version }));
const up = (room: string) => FILES.find((f) => f.room === room)!.version + 1;

let house: Pretend;
let world: { newest: string | null; github: boolean; token: number; built: { status: string; build_outcome: string | null }; log: unknown; asked: string[] };
const env = (over: Record<string, string> = {}) => ({ HAVEN_VERSION: "1.0.0", HAVEN_BUILD: MINE, HAVEN_BRANCH: "main", CF_SECRETS_STORE_TOKEN: "made-up", ...over }) as unknown as Env;
const ask = async (method: string, path: string, e = env()) => {
	const url = new URL(`https://haven.test/api/fusebox/${path}`);
	const res = (await handleUpdatesCircuit(new Request(url, { method }) as never, url, e, house.db(), {}))!;
	return { status: res.status, ...((await res.json()) as Record<string, unknown>) } as Record<string, any>;
};

beforeEach(() => {
	house = pretendDb({ rooms: [{ name: "front_room" }, { name: "gallery" }], preferences: [{ key: "cf.account_id", value: "acct" }], room_files: structuredClone(LEVEL) });
	world = { newest: "1.2.0", github: true, token: 200, built: { status: "running", build_outcome: null }, log: null, asked: [] };
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const call = `${init?.method ?? "GET"} ${url.pathname}`;
		if (url.host === "github.com") {
			if (!world.github) return new Response("down", { status: 503 });
			return new Response(null, { status: 302, headers: { location: `https://github.com/x/y/releases${world.newest ? `/tag/v${world.newest}` : ""}` } });
		}
		if (url.host === "raw.githubusercontent.com") {
			if (call.endsWith("whats-new.json")) return Response.json({ releases: ["1.3.0", "1.2.0", "1.1.0", "1.0.0"].map((version) => ({ version, date: "2027-01-01", new: [`What ${version} brings`] })) });
			const room = call.match(/(\w+)\.sql$/)![1];
			// The new version brings a newer core and a newer Gallery.
			return new Response(`-- room: ${room}\n-- version: ${up(room)}\nselect 1;`);
		}
		world.asked.push(`${call}${init?.body ? ` ${init.body}` : ""}`);
		if (world.token !== 200) return Response.json({ success: false, errors: [{ message: "Invalid token" }] }, { status: world.token });
		if (call.endsWith("/logs")) return Response.json({ success: true, result: world.log });
		if (call.startsWith("POST")) return Response.json({ success: true, result: { build_uuid: NEXT, status: "queued", build_outcome: null } });
		return Response.json({ success: true, result: call.includes(MINE) ? { build_uuid: MINE, status: "stopped", build_outcome: "success", trigger: { trigger_uuid: TRIGGER } } : { build_uuid: NEXT, ...world.built } });
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("which version is newer", () => {
	it("goes by the numbers, not the letters", () => {
		expect([newer("1.10.0", "1.9.9"), newer("2.0.0", "1.99.99"), newer("1.0.1", "1.0.0")]).toEqual([true, true, true]);
		expect([newer("1.0.0", "1.0.0"), newer("1.0.0", "1.0.1"), newer("next", "1.0.0")]).toEqual([false, false, false]);
		expect(newer("1.0.0", "")).toBe(true);
	});
});

describe("the page", () => {
	it("says which version this is, that one is waiting, and what each since brings", async () => {
		expect(await ask("GET", "updates")).toMatchObject({ ok: true, running: "1.0.0", newest: "1.2.0", waiting: true, now: null, needs: null });
		expect((await ask("GET", "updates")).news.map((r: { version: string }) => r.version)).toEqual(["1.2.0", "1.1.0"]);
	});
	it("says when there's nothing newer", async () => {
		world.newest = "1.0.0";
		expect(await ask("GET", "updates")).toMatchObject({ waiting: false, news: [] });
		world.newest = null;
		expect(await ask("GET", "updates")).toMatchObject({ newest: null, waiting: false });
	});
	it("still answers when GitHub doesn't", async () => {
		world.github = false;
		expect(await ask("GET", "updates")).toMatchObject({ ok: true, running: "1.0.0", waiting: false, problem: expect.stringContaining("503") });
	});
	it("says an older house needs its paste", async () => {
		delete house.tables.room_files;
		expect(await ask("GET", "updates")).toMatchObject({ ok: true, needs: "paste" });
	});
});

describe("pressing Update", () => {
	it("gives the database what's new for the rooms that are in, then asks Cloudflare to build", async () => {
		const r = await ask("POST", "updates/start");
		expect(r).toMatchObject({ ok: true, now: { to: "1.2.0", state: "building" } });
		expect(house.applied).toEqual([`core ${up("core")}`, `gallery ${up("gallery")}`]);
		expect(world.asked).toEqual([`GET /client/v4/accounts/acct/builds/builds/${MINE}`, `POST /client/v4/accounts/acct/builds/triggers/${TRIGGER}/builds {"branch":"main"}`]);
		expect(house.setting("house.update")).toMatchObject({ to: "1.2.0", build: NEXT });
	});
	it("twice starts one build", async () => {
		await ask("POST", "updates/start");
		world.asked = [];
		expect(await ask("POST", "updates/start")).toMatchObject({ ok: true, now: { state: "building" } });
		expect(world.asked.some((a) => a.startsWith("POST"))).toBe(false);
	});
	it("stops before touching anything when the token can't do it", async () => {
		for (const no of [401, 403]) {
			world.token = no;
			expect(await ask("POST", "updates/start")).toMatchObject({ status: 502, ok: false, needs: "token" });
		}
		expect(house.applied).toEqual([]);
		expect(house.setting("house.update")).toBeUndefined();
	});
	it("builds nothing when the database says no", async () => {
		house.refuses = "gallery";
		expect(await ask("POST", "updates/start")).toMatchObject({ ok: false, error: expect.stringContaining("gallery") });
		expect(world.asked.some((a) => a.startsWith("POST"))).toBe(false);
		expect(house.setting("house.update")).toBeUndefined();
	});
	it("says an older house needs its paste, and builds nothing", async () => {
		delete house.tables.room_files;
		expect(await ask("POST", "updates/start")).toMatchObject({ ok: false, needs: "paste" });
		expect(world.asked.some((a) => a.startsWith("POST"))).toBe(false);
	});
	it("says no when there's nothing newer, and in a house Cloudflare didn't build", async () => {
		world.newest = "1.0.0";
		expect(await ask("POST", "updates/start")).toMatchObject({ ok: false, error: expect.stringContaining("newest version already") });
		expect(await ask("POST", "updates/start", env({ HAVEN_BUILD: "" }))).toMatchObject({ ok: false, error: expect.stringContaining("wasn't built by Cloudflare") });
	});
});

describe("how it's going", () => {
	beforeEach(() => ask("POST", "updates/start"));
	const now = async (e = env()) => (await ask("GET", "updates", e)).now;

	it("is building until the new version is the one answering", async () => {
		expect(await now()).toMatchObject({ state: "building" });
		world.built = { status: "stopped", build_outcome: "success" };
		expect(await now()).toMatchObject({ state: "building" });
		expect(await now(env({ HAVEN_VERSION: "1.2.0" }))).toMatchObject({ state: "done", to: "1.2.0" });
	});
	it("says why a build stopped, and lets it be tried again", async () => {
		world.built = { status: "stopped", build_outcome: "fail" };
		world.log = { lines: [[1, "haven: building Haven v1.2.0"], [2, "haven stopped: This release wants a bucket this house hasn't got: ATTIC."], [3, "haven stopped: the build didn't finish."]] };
		expect(await now()).toMatchObject({ state: "failed", to: "1.2.0", why: "This release wants a bucket this house hasn't got: ATTIC." });
		world.log = null;
		expect(await now()).toMatchObject({ state: "failed", why: "Cloudflare didn't finish building it." });
		world.asked = [];
		expect(await ask("POST", "updates/start")).toMatchObject({ ok: true, now: { state: "building" } });
		expect(world.asked.some((a) => a.startsWith("POST"))).toBe(true);
	});
	it("doesn't wait for ever", async () => {
		(house.setting("house.update") as { at: string }).at = new Date(Date.now() - 31 * 60_000).toISOString();
		expect(await now()).toMatchObject({ state: "failed" });
	});
	it("a token that stops working doesn't lose the page", async () => {
		world.token = 403;
		expect(await ask("GET", "updates")).toMatchObject({ ok: true, now: { state: "building" } });
	});
});
