/**
 * Weather reader — live, read-only current conditions from Open-Meteo.
 *
 * The ambient bar's weather tile's one source. Same family as projects.ts and
 * notion.ts: a thin live read behind a short in-Worker cache, last-good on a
 * failed fetch rather than a blank tile.
 *
 * Deliberately NOT a cron/mirror (the build brief's locked shape): the location
 * is dynamic — device GPS first, Cloudflare IP geo as fallback — so a
 * server-side cron can't pre-fetch a place it doesn't yet know. That's what
 * pushes weather onto the lighter Projects-style live-read pattern rather than
 * the calendar-sync mirror pattern.
 *
 * Open-Meteo is keyless and free for non-commercial / personal use under
 * CC-BY 4.0, so there's no secret and no binding to add — the same reason the
 * place label's reverse-geocode is done client-side, keyless, in the front end.
 *
 * Read-only: this only ever GETs Open-Meteo. Nothing is written anywhere.
 */

import { fetchWithTimeout } from "./http";

const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";

// WMO weather-interpretation code → a short, tile-sized condition word. Named
// and grouped so it's easy to retune — the same one-function-lookup spirit as
// the calendar spine colours. Codes follow Open-Meteo's published WMO table;
// nearby codes collapse to one word because the tile has room for a word, not a
// taxonomy (e.g. all drizzle intensities → "drizzle").
const CONDITION_BY_CODE: Record<number, string> = {
	0: "clear",
	1: "clear", // mainly clear
	2: "partly cloudy",
	3: "cloudy", // overcast
	45: "fog",
	48: "fog", // depositing rime fog
	51: "drizzle",
	53: "drizzle",
	55: "drizzle",
	56: "drizzle", // freezing drizzle
	57: "drizzle",
	61: "rain",
	63: "rain",
	65: "rain",
	66: "rain", // freezing rain
	67: "rain",
	71: "snow",
	73: "snow",
	75: "snow",
	77: "snow", // snow grains
	80: "showers",
	81: "showers",
	82: "showers",
	85: "snow", // snow showers
	86: "snow",
	95: "storm", // thunderstorm
	96: "storm", // thunderstorm with hail
	99: "storm",
};

// An unknown code degrades to a neutral dash rather than a wrong word.
function conditionFor(code: number): string {
	return CONDITION_BY_CODE[code] ?? "—";
}

// What the tile needs: a rounded temperature and a condition word. The place
// LABEL is assembled elsewhere (client-side on the device path, request.cf.city
// on the IP fallback) — this reader is purely the number and the word, keyed by
// coordinates, so it's shared cleanly by both location paths.
export type WeatherReading = { temp: number; condition: string };

// ~15 min freshness, keyed by coords rounded to ~2 dp so small movement reuses
// the cache while travelling busts it. In-Worker (per-isolate) and best-effort,
// the same discipline as projects.ts — just a Map instead of one slot, because
// weather varies by place. Bounded so a long-lived isolate that sees many
// coordinates (travelling) can't grow it without limit.
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
const WEATHER_CACHE_MAX = 50;
const weatherCache = new Map<string, { at: number; data: WeatherReading }>();

function coordKey(lat: number, lon: number): string {
	return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

/**
 * Current conditions for a coordinate, live (cached ~15 min). On a failed read,
 * serve last-good for that coordinate rather than blanking; only a failure with
 * no last-good throws, so the route can surface it.
 */
export async function getWeather(lat: number, lon: number): Promise<WeatherReading> {
	const key = coordKey(lat, lon);
	const now = Date.now();
	const hit = weatherCache.get(key);
	if (hit && now - hit.at < WEATHER_CACHE_TTL_MS) return hit.data;

	try {
		const url = `${OPEN_METEO}?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code`;
		const res = await fetchWithTimeout(url, {}, { service: "openmeteo" });
		if (!res.ok) throw new Error(`Open-Meteo ${res.status}: ${await res.text()}`);

		const body = (await res.json()) as {
			current?: { temperature_2m?: number; weather_code?: number };
		};
		const t = body.current?.temperature_2m;
		const code = body.current?.weather_code;
		if (typeof t !== "number" || typeof code !== "number") {
			throw new Error("Open-Meteo: missing current.temperature_2m / weather_code");
		}

		const data: WeatherReading = { temp: Math.round(t), condition: conditionFor(code) };

		// Evict the oldest entry once the map is full — travelling churns keys, so
		// this keeps the cache from growing unbounded across a long-lived isolate.
		if (!weatherCache.has(key) && weatherCache.size >= WEATHER_CACHE_MAX) {
			const oldest = weatherCache.keys().next().value;
			if (oldest !== undefined) weatherCache.delete(oldest);
		}
		weatherCache.set(key, { at: now, data });
		return data;
	} catch (err) {
		if (hit) return hit.data; // last-good beats a blank tile
		throw err;
	}
}

// ── The daily forecast (the Dressing Room, stage 2 — 5 Nov 2026) ────────────
//
// What to wear for a day needs THAT day's forecast, not the current reading,
// and a place that doesn't depend on a device (the brain has no GPS). Same
// keyless Open-Meteo source, same short cache and last-good discipline.
// Verified against the live API on 5 Nov 2026: a date past the horizon is a
// 400 {"error":true,"reason":"Parameter 'start_date' is out of allowed range
// …"}; an unmatched geocode is a body with no `results` key.

const OPEN_METEO_GEOCODE = "https://geocoding-api.open-meteo.com/v1/search";

/** Open-Meteo's forecast horizon: forecast_days tops out at 16 (today + 15). */
export const FORECAST_HORIZON_DAYS = 16;

export type DayForecast = {
	date: string;
	/** Rounded °C. */
	high: number;
	low: number;
	/** The feels-like high — what the bands are judged on. */
	feels_high: number;
	/** 0–100, or null when the model doesn't say. */
	rain_chance: number | null;
	condition: string;
};

export type ForecastResult =
	| { ok: true; forecast: DayForecast }
	| { ok: false; reason: "too_far" | "unavailable"; message: string };

const FORECAST_CACHE_TTL_MS = 30 * 60 * 1000;
const forecastCache = new Map<string, { at: number; data: DayForecast }>();

/**
 * One day's forecast at a coordinate. timezone=auto, so "the day" is the
 * place's own day (its own Tuesday, not the house's). Never throws: an honest
 * reason instead, so the caller can say what it couldn't see.
 */
export async function getForecast(lat: number, lon: number, date: string): Promise<ForecastResult> {
	const key = `${coordKey(lat, lon)}@${date}`;
	const now = Date.now();
	const hit = forecastCache.get(key);
	if (hit && now - hit.at < FORECAST_CACHE_TTL_MS) return { ok: true, forecast: hit.data };

	try {
		const url =
			`${OPEN_METEO}?latitude=${lat}&longitude=${lon}` +
			"&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_probability_max,weather_code" +
			`&timezone=auto&start_date=${date}&end_date=${date}`;
		const res = await fetchWithTimeout(url, {}, { service: "openmeteo" });
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { reason?: string } | null;
			if (res.status === 400 && /out of allowed range/i.test(body?.reason ?? "")) {
				return { ok: false, reason: "too_far", message: `${date} is too far out for a forecast.` };
			}
			throw new Error(`Open-Meteo ${res.status}: ${body?.reason ?? "no reason given"}`);
		}
		const body = (await res.json()) as {
			daily?: {
				time?: string[];
				temperature_2m_max?: (number | null)[];
				temperature_2m_min?: (number | null)[];
				apparent_temperature_max?: (number | null)[];
				precipitation_probability_max?: (number | null)[];
				weather_code?: (number | null)[];
			};
		};
		const d = body.daily;
		const high = d?.temperature_2m_max?.[0];
		const low = d?.temperature_2m_min?.[0];
		const feels = d?.apparent_temperature_max?.[0];
		if (typeof high !== "number" || typeof low !== "number" || typeof feels !== "number") {
			throw new Error("Open-Meteo: that day's temperatures are missing.");
		}
		const rain = d?.precipitation_probability_max?.[0];
		const code = d?.weather_code?.[0];
		const data: DayForecast = {
			date,
			high: Math.round(high),
			low: Math.round(low),
			feels_high: Math.round(feels),
			rain_chance: typeof rain === "number" ? Math.round(rain) : null,
			condition: typeof code === "number" ? conditionFor(code) : "—",
		};
		if (!forecastCache.has(key) && forecastCache.size >= WEATHER_CACHE_MAX) {
			const oldest = forecastCache.keys().next().value;
			if (oldest !== undefined) forecastCache.delete(oldest);
		}
		forecastCache.set(key, { at: now, data });
		return { ok: true, forecast: data };
	} catch (err) {
		if (hit) return { ok: true, forecast: hit.data };
		return { ok: false, reason: "unavailable", message: `No forecast (${(err as Error).message}).` };
	}
}

export type GeoPlace = { name: string; lat: number; lon: number };

/**
 * A town name → its first Open-Meteo geocoding match, named in full
 * ("York, England, United Kingdom") so a wrong match shows. Null when nothing
 * matches; throws only when the service itself fails.
 */
export async function geocodePlace(name: string): Promise<GeoPlace | null> {
	const q = name.trim();
	if (q.length < 2) return null;
	const res = await fetchWithTimeout(
		`${OPEN_METEO_GEOCODE}?name=${encodeURIComponent(q)}&count=1&language=en&format=json`,
		{},
		{ service: "openmeteo" },
	);
	if (!res.ok) throw new Error(`Open-Meteo geocoding ${res.status}`);
	const body = (await res.json()) as {
		results?: { name?: string; latitude?: number; longitude?: number; admin1?: string; country?: string }[];
	};
	const r = body.results?.[0];
	if (!r || typeof r.latitude !== "number" || typeof r.longitude !== "number") return null;
	const label = [r.name, r.admin1 && r.admin1 !== r.name ? r.admin1 : null, r.country].filter(Boolean).join(", ");
	return { name: label || q, lat: r.latitude, lon: r.longitude };
}
