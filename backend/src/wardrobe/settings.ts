/**
 * The Dressing Room's two Fuse Box settings (stage 2, 5 Nov 2026):
 *
 *   wardrobe.place — the home place { name, lat, lon }: where "tomorrow's
 *     weather" is read when no trip is named. A move is one panel edit, no
 *     deploy. No default: unset, the
 *     suggestions say so and go on without a band — never an IP guess.
 *   wardrobe.bands — the feels-like-high cut-offs for the temperature bands.
 *     Defaults (5 Nov, set for a hot climate; retune for a cooler one):
 *     Hot ≥ 35, Warm 28–34, Cool 21–27, Cold ≤ 20.
 *
 * Both are rows in `preferences`, edited in the Fuse Box. Pure validation
 * here (tested); the loaders tolerate a missing row.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const PLACE_KEY = "wardrobe.place";
export const BANDS_KEY = "wardrobe.bands";

export type HomePlace = { name: string; lat: number; lon: number };
/** The lowest feels-like high (°C, whole) that counts as each band; below `cool` is Cold. */
export type BandCutoffs = { hot: number; warm: number; cool: number };
export type WeatherBand = "hot" | "warm" | "cool" | "cold";

export const DEFAULT_BANDS: BandCutoffs = { hot: 35, warm: 28, cool: 21 };

type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

export function validatePlace(v: unknown): Valid<HomePlace | null> {
	if (v === null) return { ok: true, value: null };
	const o = (v ?? {}) as Record<string, unknown>;
	const name = typeof o.name === "string" ? o.name.trim() : "";
	const lat = typeof o.lat === "string" ? Number(o.lat) : o.lat;
	const lon = typeof o.lon === "string" ? Number(o.lon) : o.lon;
	if (!name || name.length > 80) return { ok: false, error: "The home place needs a name (up to 80 characters)." };
	if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
		return { ok: false, error: "Latitude is a number from -90 to 90." };
	}
	if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
		return { ok: false, error: "Longitude is a number from -180 to 180." };
	}
	return { ok: true, value: { name, lat: Math.round(lat * 10000) / 10000, lon: Math.round(lon * 10000) / 10000 } };
}

export function validateBands(v: unknown): Valid<BandCutoffs> {
	const o = (v ?? {}) as Record<string, unknown>;
	const num = (x: unknown) => (typeof x === "string" && x.trim() !== "" ? Number(x) : x);
	const hot = num(o.hot);
	const warm = num(o.warm);
	const cool = num(o.cool);
	for (const [k, x] of [["Hot", hot], ["Warm", warm], ["Cool", cool]] as const) {
		if (typeof x !== "number" || !Number.isInteger(x) || x < -40 || x > 60) {
			return { ok: false, error: `${k} starts at a whole number of degrees (-40 to 60).` };
		}
	}
	if (!((hot as number) > (warm as number) && (warm as number) > (cool as number))) {
		return { ok: false, error: "The bands must step down: Hot above Warm above Cool." };
	}
	return { ok: true, value: { hot: hot as number, warm: warm as number, cool: cool as number } };
}

/** A feels-like high → its band. */
export function bandFor(feelsHigh: number, cut: BandCutoffs): WeatherBand {
	if (feelsHigh >= cut.hot) return "hot";
	if (feelsHigh >= cut.warm) return "warm";
	if (feelsHigh >= cut.cool) return "cool";
	return "cold";
}

/** The cut-offs as words: "Hot ≥ 35, Warm 28–34, Cool 21–27, Cold ≤ 20". */
export function bandWords(cut: BandCutoffs): string {
	return `Hot ≥ ${cut.hot}, Warm ${cut.warm}–${cut.hot - 1}, Cool ${cut.cool}–${cut.warm - 1}, Cold ≤ ${cut.cool - 1} (feels-like high, °C)`;
}

export type WardrobeSettings = { place: HomePlace | null; bands: BandCutoffs };

/** Both settings; a missing or broken row falls back (no place; default bands). */
export async function loadWardrobeSettings(supabase: SupabaseClient): Promise<WardrobeSettings> {
	const { data, error } = await supabase.from("preferences").select("key, value").in("key", [PLACE_KEY, BANDS_KEY]);
	if (error) throw new Error(`Dressing Room settings: ${error.message}`);
	const raw = new Map((data ?? []).map((r: { key: string; value: unknown }) => [r.key, r.value]));
	const place = raw.has(PLACE_KEY) ? validatePlace(raw.get(PLACE_KEY)) : null;
	const bands = raw.has(BANDS_KEY) ? validateBands(raw.get(BANDS_KEY)) : null;
	return {
		place: place && place.ok ? place.value : null,
		bands: bands && bands.ok ? bands.value : DEFAULT_BANDS,
	};
}
