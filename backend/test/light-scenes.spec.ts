import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SCENES_KEY, adoptScenes, loadLightScenes, validateLightScenes } from "../src/light-scenes";

// Light scenes made in the house. They used to be part of the Hearth registry's
// row; a house that has them there must never lose them.

const GOOD = {
	scene_lights: ["Lamp", "Shelf", "Window"],
	scenes: [
		{ name: "Film night", icon: "ti-movie", values: [30, 0, 15] },
		{ name: "All off", icon: "ti-bulb-off", values: [0, 0, 0] },
	],
};

/** The preferences table, as one object. */
const db = (rows: Record<string, unknown>) =>
	({
		from: () => ({
			select: () => ({ eq: (_: string, key: string) => ({ maybeSingle: async () => ({ data: key in rows ? { value: structuredClone(rows[key]) } : null, error: null }) }) }),
			upsert: async (row: { key: string; value: unknown }) => {
				rows[row.key] = row.value;
				return { error: null };
			},
		}),
	}) as unknown as SupabaseClient;

describe("validateLightScenes", () => {
	it("takes a good set as it is", () => {
		expect(validateLightScenes(GOOD)).toEqual({ ok: true, value: GOOD });
	});

	it("takes none at all: Home Assistant's own may be enough", () => {
		expect(validateLightScenes({ scene_lights: [], scenes: [] }).ok).toBe(true);
	});

	it("wants one value for each light, in every scene", () => {
		const v = validateLightScenes({ ...GOOD, scenes: [{ name: "Short", icon: "ti-bulb", values: [1, 2] }] });
		expect(v).toEqual({ ok: false, error: 'scene "Short" needs exactly 3 values — one per scene light, in order' });
	});

	it("refuses a brightness outside 0 to 100", () => {
		for (const n of [-1, 101, NaN]) expect(validateLightScenes({ ...GOOD, scenes: [{ name: "x", icon: "ti-bulb", values: [0, n, 0] }] }).ok).toBe(false);
	});

	it("refuses the same light twice, a blank name and a repeated one", () => {
		expect(validateLightScenes({ ...GOOD, scene_lights: ["Lamp", "Lamp", "Shelf"] }).ok).toBe(false);
		expect(validateLightScenes({ ...GOOD, scenes: [{ name: " ", icon: "ti-bulb", values: [0, 0, 0] }] }).ok).toBe(false);
		expect(validateLightScenes({ ...GOOD, scenes: [GOOD.scenes[0], { ...GOOD.scenes[0], name: "FILM NIGHT" }] }).ok).toBe(false);
	});

	it("swaps an icon it doesn't know for a bulb, and still saves", () => {
		const v = validateLightScenes({ ...GOOD, scenes: [{ name: "Odd", icon: "javascript:alert(1)", values: [0, 0, 0] }] });
		expect(v.ok && v.value.scenes[0].icon).toBe("ti-bulb");
	});
});

describe("scenes from before they had a row of their own", () => {
	const old = () => ({ "hearth.registry": { ...structuredClone(GOOD), goodnight: { light: "Lamp", brightness: 20 } } }) as Record<string, unknown>;

	it("are read from where they are", async () => {
		expect(await loadLightScenes(db(old()))).toEqual(GOOD);
	});

	it("are given a row of their own, and the registry is left alone", async () => {
		const rows = old();
		await adoptScenes(db(rows));
		expect(rows[SCENES_KEY]).toEqual(GOOD);
		expect(rows["hearth.registry"]).toEqual(old()["hearth.registry"]);
	});

	it("never write over a row that's already there, even an empty one", async () => {
		const rows = { ...old(), [SCENES_KEY]: { scene_lights: [], scenes: [] } };
		await adoptScenes(db(rows));
		expect(rows[SCENES_KEY]).toEqual({ scene_lights: [], scenes: [] });
		expect((await loadLightScenes(db(rows))).scenes).toEqual([]);
	});

	it("nothing anywhere is none, not an error", async () => {
		expect(await loadLightScenes(db({}))).toEqual({ scene_lights: [], scenes: [] });
		const rows = {};
		await adoptScenes(db(rows));
		expect(rows).toEqual({});
	});
});
