import { describe, it, expect, vi, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_BRAIN_MODEL, brainModel, isModelId, listAnthropicModels } from "../src/brain-model";

// A preferences table that answers one maybeSingle() read.
function prefsDb(result: { data: unknown; error: { message: string } | null }): SupabaseClient {
	const chain = {
		select: () => chain,
		eq: () => chain,
		maybeSingle: async () => result,
	};
	return { from: () => chain } as unknown as SupabaseClient;
}

describe("isModelId", () => {
	it("takes real ids and refuses junk", () => {
		expect(isModelId("claude-opus-5-5")).toBe(true);
		expect(isModelId("claude-haiku-4-5-20251001")).toBe(true);
		expect(isModelId("")).toBe(false);
		expect(isModelId("two words")).toBe(false);
		expect(isModelId(42)).toBe(false);
	});
});

describe("brainModel", () => {
	it("uses the saved pick", async () => {
		expect(await brainModel(prefsDb({ data: { value: "claude-opus-5-5" }, error: null }))).toBe("claude-opus-5-5");
	});

	it("falls back to the default with no row, a bad value, or a failed read", async () => {
		expect(await brainModel(prefsDb({ data: null, error: null }))).toBe(DEFAULT_BRAIN_MODEL);
		expect(await brainModel(prefsDb({ data: { value: { nope: 1 } }, error: null }))).toBe(DEFAULT_BRAIN_MODEL);
		expect(await brainModel(prefsDb({ data: null, error: { message: "down" } }))).toBe(DEFAULT_BRAIN_MODEL);
	});
});

describe("listAnthropicModels", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("walks every page and keeps the API's order", async () => {
		const pages = [
			{ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-09-01" }], has_more: true, last_id: "claude-opus-5-5" },
			{ data: [{ id: "claude-sonnet-4-6", display_name: "", created_at: "2026-02-01" }], has_more: false, last_id: "claude-sonnet-4-6" },
		];
		const urls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (url: string) => {
			urls.push(url);
			return Response.json(pages[urls.length - 1]);
		}));
		const models = await listAnthropicModels("k");
		expect(models.map((m) => m.id)).toEqual(["claude-opus-5-5", "claude-sonnet-4-6"]);
		expect(models[1].display_name).toBe("claude-sonnet-4-6"); // blank name shows the id
		expect(urls[1]).toContain("after_id=claude-opus-5-5");
	});

	it("throws with the API's words when the key is refused", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response("invalid x-api-key", { status: 401 })));
		await expect(listAnthropicModels("bad")).rejects.toThrow(/401: invalid x-api-key/);
	});
});
