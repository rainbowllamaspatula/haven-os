import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetNewest, handleUpdateNotice } from "../src/routes/update-notice";

// A house on 1.0.0, and a pretend GitHub that says what the newest release is.
let world: { newest: string | null; up: boolean; asked: number };
const env = (version = "1.0.0") => ({ HAVEN_VERSION: version }) as unknown as Env;
const ask = async (path = "update", e = env()) => {
	const url = new URL(`https://haven.test/api/house/${path}`);
	const res = await handleUpdateNotice(new Request(url) as never, url, e, null as never, {}, null as never);
	return res ? ((await res.json()) as Record<string, unknown>) : null;
};

beforeEach(() => {
	forgetNewest();
	world = { newest: "1.0.1", up: true, asked: 0 };
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.stubGlobal("fetch", async () => {
		world.asked++;
		if (!world.up) return new Response("down", { status: 503 });
		return new Response(null, { status: 302, headers: { location: `https://github.com/x/y/releases${world.newest ? `/tag/v${world.newest}` : ""}` } });
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("the drawer's update line", () => {
	it("says which version is ready when there's a newer one", async () => {
		expect(await ask()).toEqual({ ok: true, ready: "1.0.1" });
	});

	it("says nothing when the house is on the newest, or newer", async () => {
		expect(await ask("update", env("1.0.1"))).toEqual({ ok: true, ready: null });
		expect(await ask("update", env("1.2.0"))).toEqual({ ok: true, ready: null });
	});

	it("says nothing when there's no release, or the sandbox has no version", async () => {
		world.newest = null;
		expect(await ask()).toEqual({ ok: true, ready: null });
		forgetNewest();
		world.newest = "1.0.1";
		expect(await ask("update", env(""))).toEqual({ ok: true, ready: null });
	});

	it("asks GitHub once in ten minutes, however often it's asked", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		await ask();
		await ask();
		expect(world.asked).toBe(1);
		vi.setSystemTime(Date.now() + 11 * 60_000);
		world.newest = "1.1.0";
		expect(await ask()).toEqual({ ok: true, ready: "1.1.0" });
		expect(world.asked).toBe(2);
	});

	it("keeps what it knew when GitHub doesn't answer", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		await ask();
		vi.setSystemTime(Date.now() + 11 * 60_000);
		world.up = false;
		expect(await ask()).toEqual({ ok: true, ready: "1.0.1" });
	});

	it("leaves every other address to the next door", async () => {
		expect(await ask("updates")).toBeNull();
	});
});
