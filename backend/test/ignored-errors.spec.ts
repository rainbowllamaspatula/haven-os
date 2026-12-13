import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env } from "cloudflare:test";
import worker from "../src/index";

// The ignored database errors.
//
// A Supabase call never throws when the database says no: it hands back
// { data, error }. Code that doesn't look at `error` carries on as if it had
// worked. These routes did that, and answered "ok".
//
// Here the real router runs against a database that answers every request
// with a refusal, the way Postgres does when a query fails. (A refusal, not a
// dead connection: the client retries a dead connection for several seconds
// before giving up, which is true to life but far too slow for a test.)

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const noDatabase = env;

beforeEach(() => {
	vi.stubGlobal("fetch", async () =>
		Response.json({ code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null }, { status: 500 }),
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

const ask = async (method: string, path: string, body?: unknown) => {
	const res = await worker.fetch(
		new Request(`https://vale.test${path}`, {
			method,
			headers: body === undefined ? undefined : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
		noDatabase as never,
		ctx,
	);
	const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
	return { status: res.status, ok: data?.ok, error: data?.error ?? "" };
};

describe("with the database not answering", () => {
	it("readiness fails, instead of answering ok with every room \"not set up\"", async () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const r = await ask("GET", "/api/readiness");
		expect(r.ok).toBe(false);
		quiet.mockRestore();
	});
});
