import { describe, it, expect, vi, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveStoreConfig, listKeys, saveKey, testKey, KEY_REGISTRY } from "../src/fusebox-keys";
import { unseal } from "../src/house-keys";

// The three pieces the store client needs. Values are inert test strings.
const ENV = {
	CF_ACCOUNT_ID: "acct-1",
	CF_STORE_ID: "store-1",
	CF_SECRETS_STORE_TOKEN: "token-1",
} as unknown as Env;

// A preferences read that finds nothing — the Haven-fork fallback path when an
// env id is missing. Rows can be supplied for the config-resolution test;
// health rows (keys.health.*) for the tested-flag merge (F7/F8).
const dbWithRows = (
	rows: Array<{ key: string; value: unknown }>,
	healthRows: Array<{ key: string; value: unknown }> = [],
): SupabaseClient =>
	({
		from: () => ({
			select: () => ({
				in: async () => ({ data: rows, error: null }),
				like: async (_c: string, what: string) => ({ data: what.startsWith("keys.health.") ? healthRows : [], error: null }),
			}),
		}),
	}) as unknown as SupabaseClient;
const EMPTY_DB = dbWithRows([]);

const envelope = (result: unknown, success = true, errors: Array<{ message: string }> = []) =>
	new Response(JSON.stringify({ success, result, errors }), {
		status: success ? 200 : 400,
		headers: { "Content-Type": "application/json" },
	});

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const spy = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
		handler(String(url), init),
	);
	vi.stubGlobal("fetch", spy);
	return spy;
}

afterEach(() => vi.unstubAllGlobals());

describe("the registry", () => {
	it("holds exactly the managed outbound keys — no locks, no inbound credentials", () => {
		expect(KEY_REGISTRY.map((k) => k.name)).toEqual(["ANTHROPIC_API_KEY", "ELEVENLABS_API_KEY", "GETIMG_API_KEY", "HA_MCP_URL", "HA_TOKEN", "NOTION_TOKEN", "OPENROUTER_API_KEY"]);
		// The inbound-credential rule, as a test: these names must never appear.
		for (const forbidden of ["VALE_PASSWORD", "SESSION_SECRET", "GALLERY_MCP_TOKEN"]) {
			expect(KEY_REGISTRY.some((k) => k.name === forbidden)).toBe(false);
		}
	});

	it("names are store-legal and canonical: no spaces (API rule), uppercase (the binding-name convention, F6)", () => {
		for (const k of KEY_REGISTRY) {
			expect(k.name).not.toMatch(/\s/);
			expect(k.name).toBe(k.name.toUpperCase());
		}
	});
});

describe("resolveStoreConfig - env first, preferences second, fail loud by name", () => {
	it.each([
		["CF_ACCOUNT_ID", { ...ENV, CF_ACCOUNT_ID: "" }],
		["CF_STORE_ID", { ...ENV, CF_STORE_ID: "" }],
		["CF_SECRETS_STORE_TOKEN", { ...ENV, CF_SECRETS_STORE_TOKEN: "" }],
	])("names %s when it is missing everywhere", async (name, env) => {
		const cfg = await resolveStoreConfig(env as unknown as Env, EMPTY_DB);
		expect(cfg).toEqual({ missing: name });
	});

	it("returns the config when all three pieces exist in env", async () => {
		expect(await resolveStoreConfig(ENV, EMPTY_DB)).toEqual({
			accountId: "acct-1",
			storeId: "store-1",
			token: "token-1",
		});
	});

	it("falls back to the cf.* preferences rows when the env vars are absent (Haven install)", async () => {
		const db = dbWithRows([
			{ key: "cf.account_id", value: "acct-row" },
			{ key: "cf.store_id", value: "store-row" },
		]);
		const cfg = await resolveStoreConfig(
			{ ...ENV, CF_ACCOUNT_ID: "", CF_STORE_ID: "" } as unknown as Env,
			db,
		);
		expect(cfg).toEqual({ accountId: "acct-row", storeId: "store-row", token: "token-1" });
	});
});

describe("listKeys - registry merged with store metadata", () => {
	it("marks stored keys set (with modified) and absent keys not set — legacy lowercase rows match", async () => {
		stubFetch(() =>
			envelope([
				{ id: "id-a", name: "anthropic_api_key", modified: "2026-07-18T02:00:00Z" },
				{ id: "id-x", name: "some_unmanaged_secret", modified: "2026-07-01T00:00:00Z" },
			]),
		);
		const listed = await listKeys(ENV, EMPTY_DB);
		expect(listed.ok).toBe(true);
		if (!listed.ok) return;
		expect(listed.keys).toHaveLength(KEY_REGISTRY.length);
		const anthropic = listed.keys.find((k) => k.name === "ANTHROPIC_API_KEY");
		expect(anthropic).toMatchObject({
			set: true,
			modified: "2026-07-18T02:00:00Z",
			// The actual store row name is reported, whatever its case.
			secret_name: "anthropic_api_key",
		});
		const notion = listed.keys.find((k) => k.name === "NOTION_TOKEN");
		expect(notion).toMatchObject({ set: false, modified: null, secret_name: "NOTION_TOKEN" });
		// Unmanaged store rows never leak into the registry view.
		expect(listed.keys.some((k) => k.secret_name === "some_unmanaged_secret")).toBe(false);
	});

	it("matches button-created UPPERCASE rows too (F6: one key, either case)", async () => {
		stubFetch(() => envelope([{ id: "id-a", name: "ANTHROPIC_API_KEY", modified: "2026-07-26T02:00:00Z" }]));
		const listed = await listKeys(ENV, EMPTY_DB);
		expect(listed.ok).toBe(true);
		if (!listed.ok) return;
		const anthropic = listed.keys.find((k) => k.name === "ANTHROPIC_API_KEY");
		expect(anthropic).toMatchObject({ set: true, secret_name: "ANTHROPIC_API_KEY" });
	});

	it("merges the recorded test verdict; an untested key reads tested: null (F8)", async () => {
		stubFetch(() => envelope([{ id: "id-a", name: "ANTHROPIC_API_KEY" }]));
		const health = [
			{
				key: "keys.health.ANTHROPIC_API_KEY",
				value: { ok: true, tested_at: "2026-07-26T03:00:00Z", detail: "Anthropic accepted the key." },
			},
		];
		const listed = await listKeys(ENV, dbWithRows([], health));
		expect(listed.ok).toBe(true);
		if (!listed.ok) return;
		const anthropic = listed.keys.find((k) => k.name === "ANTHROPIC_API_KEY");
		expect(anthropic?.tested).toMatchObject({ ok: true, tested_at: "2026-07-26T03:00:00Z" });
		// Set in the store but never tested: exactly the state the scratch run's
		// placeholder secrets were in — visible as unproven, not as ready.
		const notion = listed.keys.find((k) => k.name === "NOTION_TOKEN");
		expect(notion?.tested).toBeNull();
	});

	it("shows the house's own keys when there's no Cloudflare store to ask", async () => {
		const spy = stubFetch(() => envelope([]));
		const db = {
			from: () => ({
				select: () => ({
					in: async () => ({ data: [], error: null }),
					like: async (_c: string, what: string) => ({ data: what.startsWith("keys.kept.") ? [{ key: "keys.kept.NOTION_TOKEN", updated_at: "2026-12-19T06:00:00Z" }] : [], error: null }),
				}),
			}),
		} as unknown as SupabaseClient;
		const listed = await listKeys({ SESSION_SECRET: "x" } as unknown as Env, db);
		if (!listed.ok) throw new Error(listed.error);
		expect(listed.keys.filter((k) => k.set).map((k) => [k.name, k.modified])).toEqual([["NOTION_TOKEN", "2026-12-19T06:00:00Z"]]);
		expect(spy).not.toHaveBeenCalled();
	});
});

describe("saveKey - fixed registry, kept in the house", () => {
	it("refuses a name outside the registry without touching the API", async () => {
		const spy = stubFetch(() => envelope([]));
		const saved = await saveKey(ENV, EMPTY_DB, "GALLERY_MCP_TOKEN", "sneaky");
		expect(saved).toEqual({ ok: false, error: "GALLERY_MCP_TOKEN is not a managed key." });
		expect(spy).not.toHaveBeenCalled();
	});

	it("refuses an empty value", async () => {
		const saved = await saveKey(ENV, EMPTY_DB, "NOTION_TOKEN", "   ");
		expect(saved).toEqual({ ok: false, error: "A new value is required." });
	});

	it("keeps it in the house's own place, trimmed, and never asks Cloudflare", async () => {
		const spy = stubFetch(() => envelope([]));
		const put: Array<{ key: string; value: unknown }> = [];
		const db = {
			from: () => ({
				select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
				upsert: async (row: { key: string; value: unknown }) => {
					put.push(row);
					return { error: null };
				},
			}),
		} as unknown as SupabaseClient;
		const saved = await saveKey({ ...ENV, SESSION_SECRET: "a-made-up-secret" } as unknown as Env, db, "NOTION_TOKEN", "  made-up-value\n");
		expect(saved).toEqual({ ok: true, created: true });
		expect(put[0].key).toBe("keys.kept.NOTION_TOKEN");
		expect(await unseal("a-made-up-secret", "NOTION_TOKEN", put[0].value)).toBe("made-up-value");
		expect(JSON.stringify(put)).not.toContain("made-up-value");
		expect(spy).not.toHaveBeenCalled();
	});
});

describe("testKey", () => {
	it("refuses a name outside the registry", async () => {
		const tested = await testKey(ENV, "SUPABASE_SERVICE_ROLE_KEY");
		expect(tested).toEqual({ ok: false, detail: "SUPABASE_SERVICE_ROLE_KEY is not a managed key." });
	});

	// Post-cutover, testKey resolves values through the binding — tests stub the
	// binding shape ({ get }), exactly what secrets.ts requires. A plain string
	// must be REFUSED (the no-silent-fallback seam), tested last.
	const bindingOf = (value: string) => ({ get: async () => value });

	it("reports a rejected key honestly, naming the service and status", async () => {
		stubFetch(() => new Response("unauthorized", { status: 401 }));
		const tested = await testKey(
			{ ...ENV, NOTION_TOKEN: bindingOf("bad"), NOTION_VERSION: "2025-09-03" } as unknown as Env,
			"NOTION_TOKEN",
		);
		expect(tested.ok).toBe(false);
		expect(tested.detail).toContain("Notion");
		expect(tested.detail).toContain("401");
	});

	it("reports an accepted key", async () => {
		stubFetch(() => new Response("{}", { status: 200 }));
		const tested = await testKey(
			{ ...ENV, ELEVENLABS_API_KEY: bindingOf("good") } as unknown as Env,
			"ELEVENLABS_API_KEY",
		);
		expect(tested).toEqual({ ok: true, detail: "ElevenLabs accepted the key." });
	});

	it("refuses a pre-cutover plain-string env value rather than quietly reading it", async () => {
		const spy = stubFetch(() => new Response("{}", { status: 200 }));
		const tested = await testKey(
			{ ...ENV, ELEVENLABS_API_KEY: "a-plain-string" } as unknown as Env,
			"ELEVENLABS_API_KEY",
		);
		expect(tested.ok).toBe(false);
		expect(tested.detail).toContain("isn't set");
		expect(spy).not.toHaveBeenCalled();
	});
});
