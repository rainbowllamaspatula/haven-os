/**
 * The ambient bar: the mood, the weather, and everything it shows in one read.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readMood, writeMood, isValidMood } from "../mood";
import { getWeather } from "../weather";
import { HOUSE } from "../rooms";
import { nextEvent } from "../calendar-feed";
import type { Cors, DoorExtras, HouseRequest } from "./door";

export async function handleAmbient(
	request: HouseRequest,
	url: URL,
	env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
	{ renewCookie }: DoorExtras,
): Promise<Response | null> {
	// GET /api/mood — the mood Elle has currently set. Returns the canonical
	// snake_case id; the front-end maps it to the tile. Falls back to the
	// default rather than erroring on a fresh install.
	if (request.method === "GET" && url.pathname === "/api/mood") {
		try {
			const mood = await readMood(supabase);
			return Response.json({ ok: true, mood }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	// POST /api/mood — Elle sets her mood. Body { mood: <id> }, validated
	// against the taxonomy before it's written so nothing junk reaches the
	// prompt. The cycling tile is a "dropdown" selection; the HORNY button
	// (future) would pass its own set_via. Persists to preferences and
	// breadcrumbs awareness_signals.
	if (request.method === "POST" && url.pathname === "/api/mood") {
		let moodBody: { mood?: unknown };
		try {
			moodBody = await request.json();
		} catch {
			return Response.json(
				{ ok: false, error: "Body must be JSON." },
				{ status: 400, headers: CORS },
			);
		}
		if (!isValidMood(moodBody.mood)) {
			return Response.json(
				{ ok: false, error: "Unknown mood." },
				{ status: 400, headers: CORS },
			);
		}
		try {
			await writeMood(supabase, moodBody.mood);
			return Response.json({ ok: true, mood: moodBody.mood }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── GET /api/ambient?lat=&lon= — the whole ambient bar in one wake ─────
	// Composes the four ambient sources (next event, weather, now-playing,
	// mood) so the client polls ONCE per tick instead of waking the phone radio
	// three times. Each source already has its own server-side cache + last-good;
	// this is thin Promise.allSettled composition, per-field null on failure so
	// one dead upstream never blanks the others. Additive — the individual routes
	// stay, since the rooms and the SW notification path still use them.
	if (request.method === "GET" && url.pathname === "/api/ambient") {
		const now = new Date();
		// Weather placement mirrors /api/weather: device coords win; otherwise
		// Cloudflare's IP geo. cf fields are strings and can be absent — tolerate.
		const qLat = parseFloat(url.searchParams.get("lat") ?? "");
		const qLon = parseFloat(url.searchParams.get("lon") ?? "");
		const hasDeviceCoords = Number.isFinite(qLat) && Number.isFinite(qLon);
		const cf = request.cf;
		const lat = hasDeviceCoords ? qLat : parseFloat(String(cf?.latitude ?? ""));
		const lon = hasDeviceCoords ? qLon : parseFloat(String(cf?.longitude ?? ""));

		const [nextR, weatherR, nowPlayingR, moodR] = await Promise.allSettled([
			nextEvent(supabase, now),
			(async () => {
				// No usable fix — null, so the client keeps its last-good tile.
				if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
				const weather = await getWeather(lat, lon);
				// Same label rule as /api/weather: device path leaves it null (client
				// reverse-geocodes precisely); IP path uses coarse cf.city → region.
				const place = hasDeviceCoords
					? null
					: (typeof cf?.city === "string" && cf.city) ||
						(typeof cf?.region === "string" && cf.region) ||
						null;
				return { ...weather, place };
			})(),
			// The room for music says. With no such room there's no tile
			// (rooms.tsx PLAYING_TILE), and nothing is asked.
			HOUSE.find((r) => r.playing)?.playing?.(env) ?? null,
			readMood(supabase),
		]);

		// `next` is wrapped ({ event }) because a bare null would be ambiguous:
		// null = the calendar read FAILED this tick (client keeps last-good), while
		// { event: null } = it succeeded and genuinely nothing is coming up (client
		// clears the tile) — the same distinction GET /api/calendar makes with its
		// status code. Weather/nowPlaying/mood have no legitimate null value, so a
		// bare null on those simply means "failed, keep last-good".
		return Response.json(
			{
				ok: true,
				next: nextR.status === "fulfilled" ? { event: nextR.value } : null,
				weather: weatherR.status === "fulfilled" ? weatherR.value : null,
				nowPlaying: nowPlayingR.status === "fulfilled" ? nowPlayingR.value : null,
				mood: moodR.status === "fulfilled" ? moodR.value : null,
			},
			{ headers: renewCookie ? { ...CORS, "Set-Cookie": renewCookie } : CORS },
		);
	}


	// GET /api/weather — the ambient bar's weather tile. Read-only current
	// conditions from Open-Meteo (keyless, CC-BY 4.0). Two location paths: the
	// client passes ?lat=&lon= from the device GPS fix (precise), or — when it
	// has no fix — calls with no coords and the Worker falls back to
	// Cloudflare's IP geo (request.cf). The place LABEL is the client's job on
	// the device path (it reverse-geocodes the precise coords itself,
	// client-side and keyless); on the IP fallback the Worker hands back
	// request.cf.city, degrading to region and then null. In-Worker cache +
	// last-good live in getWeather(); this stays a thin route. NOT a
	// cron/mirror — a dynamic location can't be pre-fetched server-side.
	if (request.method === "GET" && url.pathname === "/api/weather") {
		const qLat = parseFloat(url.searchParams.get("lat") ?? "");
		const qLon = parseFloat(url.searchParams.get("lon") ?? "");
		const hasDeviceCoords = Number.isFinite(qLat) && Number.isFinite(qLon);

		// Device coords win; otherwise fall back to Cloudflare's IP geo. The cf
		// fields are strings and can be absent for some IPs — tolerate that.
		const cf = request.cf;
		const lat = hasDeviceCoords ? qLat : parseFloat(String(cf?.latitude ?? ""));
		const lon = hasDeviceCoords ? qLon : parseFloat(String(cf?.longitude ?? ""));

		// No device fix and no usable IP geo — can't place the weather. Let the
		// client keep its last-good rather than blank the tile.
		if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
			return Response.json(
				{ ok: false, error: "No location available." },
				{ status: 503, headers: CORS },
			);
		}

		try {
			const weather = await getWeather(lat, lon);
			// The label: on the device path the client owns it (precise
			// client-side reverse-geocode), so null here; on the IP path, the
			// coarse cf.city, degrading to region, then nothing.
			const place = hasDeviceCoords
				? null
				: (typeof cf?.city === "string" && cf.city) ||
					(typeof cf?.region === "string" && cf.region) ||
					null;
			return Response.json(
				{
					ok: true,
					weather: { ...weather, place },
					source: hasDeviceCoords ? "device" : "ip",
				},
				{ headers: CORS },
			);
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 502, headers: CORS },
			);
		}
	}

	return null;
}
