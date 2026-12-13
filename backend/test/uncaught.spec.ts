import { describe, it, expect, vi } from "vitest";
import { env } from "cloudflare:test";
import worker from "../src/index";
import { UNCAUGHT_MESSAGE, uncaughtResponse } from "../src/uncaught";

// The router's catch-all (Wave 3, 6 Dec 2026). A failure that escapes a route
// used to escape the Worker, and Cloudflare answered with its own HTML error
// page. Now it lands in one place and is answered as JSON the app can read.

const CORS = { "Access-Control-Allow-Origin": "*" };

describe("the answer to an escaped failure", () => {
	it("an API request gets JSON in the app's own shape, with a 500", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const res = uncaughtResponse(new Error("boom"), new Request("https://vale.test/api/tasks"), CORS);
		expect(res.status).toBe(500);
		expect(res.headers.get("Content-Type")).toContain("application/json");
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*"); // readable from the sandbox too
		expect(await res.json()).toEqual({ ok: false, error: UNCAUGHT_MESSAGE });
		quiet.mockRestore();
	});

	it("never repeats the error's own words to whoever asked", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const secret = "connection to db.internal:5432 refused for role service_role";
		const res = uncaughtResponse(new Error(secret), new Request("https://vale.test/api/login", { method: "POST" }), CORS);
		expect(await res.text()).not.toContain("service_role");
		quiet.mockRestore();
	});

	it("but the log gets the route and the real error", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const err = new Error("boom");
		uncaughtResponse(err, new Request("https://vale.test/api/kitchen/log", { method: "POST" }), CORS);
		expect(log).toHaveBeenCalledWith("uncaught in the router: POST /api/kitchen/log", err);
		log.mockRestore();
	});

	it("a page request gets plain words, not JSON", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const res = uncaughtResponse("not even an Error", new Request("https://vale.test/"), CORS);
		expect(res.status).toBe(500);
		expect(res.headers.get("Content-Type")).toContain("text/plain");
		expect(await res.text()).toContain("Reload");
		quiet.mockRestore();
	});
});

describe("through the real router", () => {
	const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

	it("a failure thrown deep inside the router comes back as JSON, not as a crash", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		// An environment that blows up the moment the router reaches for the
		// database address: as unexpected as a failure gets.
		const broken = new Proxy(env as Record<string, unknown>, {
			get(target, key) {
				if (key === "SUPABASE_URL") throw new Error("the floor fell in");
				return target[key as string];
			},
		});
		const res = await worker.fetch(new Request("https://vale.test/api/rooms"), broken as never, ctx);
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ ok: false, error: UNCAUGHT_MESSAGE });
		quiet.mockRestore();
	});

	it("and an ordinary request is untouched by it", async () => {
		const res = await worker.fetch(new Request("https://vale.test/api/no-such-route"), env as never, ctx);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ ok: false, error: "Not found" });
	});
});
