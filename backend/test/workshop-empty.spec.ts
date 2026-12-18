import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { handleWorkshopCircuit } from "../src/routes/fusebox/workshop";

// The Bug Catcher's "Workshop: blocks not mapping in the Fuse Box". A house that has
// never saved its Workshop settings has no rows for them. The panel was told "nothing",
// read that as "not answering", and never showed the builder, so nothing could be mapped.
const emptyHouse = {
	from: () => ({
		select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
	}),
} as unknown as SupabaseClient;

const ask = async (path: string) => {
	const url = new URL(`https://house.test/api/fusebox/${path}`);
	const res = await handleWorkshopCircuit(new Request(url) as never, url, {} as Env, emptyHouse, {});
	return (await res!.json()) as Record<string, unknown>;
};

describe("a house that has never saved its Workshop settings", () => {
	it("has no blocks yet, so the builder can start", async () => {
		expect(await ask("workshop/blocks")).toEqual({ ok: true, blocks: [] });
	});

	it("has no mappings yet, so the form can start", async () => {
		expect(await ask("workshop")).toEqual({ ok: true, mappings: {} });
	});
});
