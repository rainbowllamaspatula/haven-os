import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	specFromGetimg,
	parseShownModels,
	pickShownModels,
	resolveModelSpec,
	loadGalleryModels,
	MODEL_CATALOG,
	MAX_SHOWN_MODELS,
	SHOWN_MODELS_KEY,
	type AvailableModel,
} from "../src/gallery";

// The docs' own example entry for GET /v2/models (24 Oct 2026), image half.
const SEEDREAM_RAW = {
	id: "seedream-5-lite",
	name: "Seedream 5 Lite",
	type: "image",
	supported_aspect_ratios: ["1:1", "16:9"],
	supported_durations: [],
	supported_resolutions: ["2K", "4K"],
	supports_sound: false,
	supported_references: { reference_image: 14 },
	pricing: {
		currency: "USD",
		rates: [
			{ resolution: "4K", sound: "not_applicable", billable_unit: "image", unit_price: "0.2000" },
			{ resolution: "2K", sound: "not_applicable", billable_unit: "image", unit_price: "0.1400" },
		],
	},
	created_at: "2026-01-01T00:00:00Z",
};

const available = (n: number): AvailableModel[] =>
	Array.from({ length: n }, (_, i) => ({
		id: `m${i}`,
		label: `Model ${i}`,
		aspectRatios: ["1:1"],
		resolutions: ["1K"],
		maxRefs: i,
		fromPrice: null,
	}));

// Just enough Supabase for one preferences read.
function prefs(value: unknown, error: string | null = null): SupabaseClient {
	const b: Record<string, unknown> = {};
	const self = () => b;
	b.select = self;
	b.eq = (col: string, v: unknown) => {
		expect([col, v]).toEqual(["key", SHOWN_MODELS_KEY]);
		return b;
	};
	b.maybeSingle = () =>
		Promise.resolve(error ? { data: null, error: { message: error } } : { data: value === undefined ? null : { value }, error: null });
	return { from: () => b } as unknown as SupabaseClient;
}

describe("specFromGetimg", () => {
	it("maps a live entry to a spec with refs and the cheapest rate", () => {
		expect(specFromGetimg(SEEDREAM_RAW)).toEqual({
			id: "seedream-5-lite",
			label: "Seedream 5 Lite",
			aspectRatios: ["1:1", "16:9"],
			resolutions: ["2K", "4K"],
			maxRefs: 14,
			fromPrice: "0.1400",
		});
	});

	it("drops video models and entries missing ratios or resolutions", () => {
		expect(specFromGetimg({ ...SEEDREAM_RAW, type: "video" })).toBeNull();
		expect(specFromGetimg({ ...SEEDREAM_RAW, supported_resolutions: [] })).toBeNull();
		expect(specFromGetimg({ ...SEEDREAM_RAW, id: 7 })).toBeNull();
	});

	it("treats no reference_image role as zero refs and no rates as no price", () => {
		const m = specFromGetimg({ ...SEEDREAM_RAW, supported_references: { first_frame: 1 }, pricing: { rates: [] } });
		expect(m?.maxRefs).toBe(0);
		expect(m?.fromPrice).toBeNull();
	});
});

describe("pickShownModels", () => {
	it("keeps her order and stores specs without the price", () => {
		const r = pickShownModels(["m2", "m0"], available(3));
		expect(r).toEqual({
			ok: true,
			models: [
				{ id: "m2", label: "Model 2", aspectRatios: ["1:1"], resolutions: ["1K"], maxRefs: 2 },
				{ id: "m0", label: "Model 0", aspectRatios: ["1:1"], resolutions: ["1K"], maxRefs: 0 },
			],
		});
	});

	it("refuses none, more than five, and ids getimg doesn't list", () => {
		expect(pickShownModels([], available(3)).ok).toBe(false);
		expect(pickShownModels(available(MAX_SHOWN_MODELS + 1).map((m) => m.id), available(6)).ok).toBe(false);
		expect(pickShownModels(["nope"], available(3))).toEqual({ ok: false, error: "getimg doesn't list 'nope' any more." });
		expect(pickShownModels("m0", available(3)).ok).toBe(false);
	});

	it("collapses duplicates before counting", () => {
		const r = pickShownModels(["m1", "m1", "m1", "m1", "m1", "m1"], available(3));
		expect(r.ok && r.models.map((m) => m.id)).toEqual(["m1"]);
	});
});

describe("parseShownModels", () => {
	it("returns null for no row or nothing usable", () => {
		expect(parseShownModels(null)).toBeNull();
		expect(parseShownModels([])).toBeNull();
		expect(parseShownModels([{ id: "x" }])).toBeNull();
	});

	it("keeps valid entries, deduped and capped at five", () => {
		const specs = available(7).map(({ fromPrice: _p, ...s }) => s);
		const parsed = parseShownModels([specs[0], specs[0], ...specs.slice(1)]);
		expect(parsed?.map((m) => m.id)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
	});
});

describe("the composer's models", () => {
	const picked = [{ id: "seedream-5-lite", label: "Seedream 5 Lite", aspectRatios: ["1:1"], resolutions: ["2K"], maxRefs: 14 }];

	it("are the curated five with no row, or when the read fails", async () => {
		expect(await loadGalleryModels(prefs(undefined))).toBe(MODEL_CATALOG);
		expect(await loadGalleryModels(prefs(null, "boom"))).toBe(MODEL_CATALOG);
	});

	it("are her picks when she has saved some", async () => {
		expect(await loadGalleryModels(prefs(picked))).toEqual(picked);
	});

	it("resolve a generation's model from her picks first, then the catalog", async () => {
		expect((await resolveModelSpec(prefs(picked), "seedream-5-lite"))?.maxRefs).toBe(14);
		expect((await resolveModelSpec(prefs(picked), "gemini-3-1-flash-image"))?.label).toBe("Nano Banana 2");
		expect(await resolveModelSpec(prefs(picked), "unheard-of")).toBeUndefined();
	});
});
