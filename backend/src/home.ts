/**
 * The Hearth's backend: house state + controls.
 *
 * The room half of the HA vertical (the ha_* registry entries are the brain
 * half). One HA server config (mcp.ts haServer) — same origin, same token —
 * for both the REST read and the rail's intents.
 *
 * The read (HA overhaul phase 1, 7 Nov 2026 — Elle's call, reversing July's
 * "everything on the rail"): GET /api/states by entity id, plus one cached
 * area template (hearth-house.ts), curated by the Fuse Box's hearth.house
 * (shown / nickname / room order). It feeds the SAME /api/home shape the
 * room always had — lights with on/off + brightness %, vacuums, media with
 * volume % — now carrying entity ids and nicknames. GetLiveContext only saw
 * what Assist exposed, as text; that's why the room was losing data. Short
 * in-Worker cache + last-good on a failed refresh (weather.ts discipline);
 * every control busts the cache so the tile's follow-up read shows truth.
 *
 * The writes (phase 2, 7 Nov): the room's lights, vacuum and media go by
 * entity id over REST (lightById / mediaById / vacuumById), through the
 * per-entity allowlist. The name-based intents below stay for Jay's voice
 * tools and as the fallback for Goodnight's registry light. Phase 4: the scene
 * chips are HA's own scene.* / script.*, fired by id (actionById). Everything off is per entity over
 * REST, through hearth-house.ts's allowlist. Each maps to one HA intent (HassTurnOn/Off, HassLightSet,
 * HassVacuum*, HassMedia*, HassSetVolume). All are explicit Elle-initiated
 * actions fired by the panel — nothing here runs on its own. Controls THROW on
 * failure (the house convention); the routes net them into a clean
 * { ok: false } so the panel never shows a fake success.
 */

import { callMcpTool, haServer } from "./mcp";
import { loadHearthHouse, loadHearthRegistry } from "./config";
import { fetchWithTimeout } from "./http";
import {
	ACTION_DOMAINS,
	actionOrder,
	buildInventory,
	callHaService,
	controllableIds,
	labelOf,
	readAreaMap,
	roomOrder,
	type AreaMap,
	type HaState,
	type HearthHouse,
} from "./hearth-house";

/**
 * Resolve a spoken name against a roster (speakers, today) — honest about
 * ambiguity and misses, never a silent fallback. Exact (case-insensitive)
 * wins; otherwise one unambiguous partial. Moved here from spotify.ts's
 * device matcher when Spotify was retired (30 Sept 2026); same rules.
 */
export function matchName(
	names: string[],
	query: string,
	noun = "name",
): { ok: true; name: string } | { ok: false; error: string } {
	const q = query.trim().toLowerCase();
	const all = names.join(", ");
	if (!names.length) return { ok: false, error: `No ${noun}s are known to the house yet.` };
	if (!q) return { ok: false, error: `Which ${noun}? Known: ${all}.` };
	const exact = names.filter((n) => n.toLowerCase() === q);
	if (exact.length === 1) return { ok: true, name: exact[0] };
	const partial = exact.length > 1 ? exact : names.filter((n) => n.toLowerCase().includes(q));
	if (partial.length === 1) return { ok: true, name: partial[0] };
	if (partial.length > 1) {
		return { ok: false, error: `"${query}" matches more than one ${noun}: ${partial.join(", ")}. Say which one.` };
	}
	return { ok: false, error: `No ${noun} matching "${query}". Known: ${all}.` };
}

// ── The normalised house state (the /api/home payload) ───────────────────────

export type HomeLight = {
	/** HA entity id (light.lamp). */
	id: string;
	name: string;
	/** Elle's Fuse Box nickname (or the room-name default for twins), else null. */
	nickname: string | null;
	area: string | null;
	on: boolean;
	/** 0–100. 0 when off. */
	brightness: number;
};

export type HomeMedia = {
	id: string;
	name: string;
	nickname: string | null;
	area: string | null;
	/** HA state verbatim: idle | playing | paused | unavailable | … */
	state: string;
	/** 0–100, or null when HA doesn't report one. */
	volume: number | null;
	/** From HA's device_class — lets the tile pick an icon without knowing names. */
	kind: "tv" | "speaker";
	/** What the player reports it's on (media_title / media_artist), or null. */
	title: string | null;
	artist: string | null;
};

export type HomeVacuum = {
	id: string;
	name: string;
	state: string;
	/** From the vacuum's own sensor.<id>_battery (some have one), else null. */
	battery: number | null;
	/** sensor.<id>_current_room, verbatim ("Living room"), else null. */
	currentRoom: string | null;
};

/**
 * One room's climate (phase 2: the glance strip + each room card's summary;
 * the temperature tile itself is phase 3). The first shown temperature and
 * humidity sensor in the area.
 */
export type HomeClimate = {
	area: string;
	/** The thermometer tile's name: its nickname (the room, for the four "Thermometer"s), else HA's. */
	label: string;
	temperatureId: string | null;
	/** The humidity sensor's id (phase 3's sparkline asks for both). */
	humidityId: string | null;
	temperature: number | null;
	humidity: number | null;
	/** The temperature's unit as HA reports it ("°C"). */
	unit: string;
};

// ── Phase 3's read-only tiles (7 Nov 2026) ───────────────────────────────────

/** A door contact or a leak sensor. */
export type HomeContact = {
	id: string;
	label: string;
	area: string | null;
	kind: "door" | "leak";
	/** Door open / water found. false also when unavailable — see `state`. */
	alert: boolean;
	/** HA state verbatim (on | off | unavailable). */
	state: string;
	/** When it last changed (ISO), for "closed since 8:25". */
	since: string | null;
};

/** A smart plug with a power sensor beside it. */
export type HomePlug = {
	id: string;
	label: string;
	area: string | null;
	on: boolean;
	state: string;
	/** Watts now, from sensor.<id>_power, or null. */
	watts: number | null;
	/** When it last switched (ISO) — a plug's "on · 40 min". */
	since: string | null;
	/** Only a plug the owner lets the room switch (the Hearth house circuit); any other is read only, never one tap. */
	tap: boolean;
};

/** A camera's battery (battery % only — Elle, 7 Nov). */
export type HomeBattery = { id: string; label: string; area: string | null; level: number | null };

/** The alarm, read only. */
export type HomeAlarm = { id: string; label: string; area: string | null; state: string; since: string | null };

/**
 * A quick-action chip (phase 4): one of HA's own scenes or scripts that Elle
 * ticked in the Fuse Box, in her order. Momentary — no on/off state.
 */
export type HomeAction = {
	id: string;
	label: string;
	kind: "scene" | "script";
	/** A Tabler icon class mapped from HA's mdi: icon. */
	icon: string;
};

export type HomeState = {
	lights: HomeLight[];
	/** Every exposed vacuum — the roster decides which render and with what chips. */
	vacuums: HomeVacuum[];
	media: HomeMedia[];
	/** HA's areas in Elle's Fuse Box order — the room cards follow it. */
	rooms: string[];
	/** Per-room temperature + humidity, rooms that have a shown sensor only. */
	climate: HomeClimate[];
	/** The glance strip's temperature: the Living Room's (Elle, 7 Nov), else the first room with one. */
	glanceArea: string | null;
	contacts: HomeContact[];
	plugs: HomePlug[];
	batteries: HomeBattery[];
	alarms: HomeAlarm[];
	/** Phase 4: the quick-action chips, in Elle's order. */
	actions: HomeAction[];
};

// ── HA states → entities ─────────────────────────────────────────────────────

export type RawEntity = {
	id: string;
	name: string;
	nickname: string | null;
	domain: string;
	state: string;
	area: string | null;
	attrs: Record<string, string>;
};

/**
 * The shown light / vacuum / media entities, in the normaliser's shape.
 * Everything Elle hides in the Fuse Box (and HA's noise, hidden by default)
 * never reaches the room. Exported for tests.
 */
export function entitiesFromStates(states: HaState[], areas: AreaMap, house: HearthHouse): RawEntity[] {
	const byId = new Map(states.map((s) => [s.entity_id, s]));
	const ROOM_DOMAINS = new Set(["light", "vacuum", "media_player"]);
	return buildInventory(states, areas, house)
		.filter((r) => r.shown && ROOM_DOMAINS.has(r.domain))
		.map((r) => {
			const a = byId.get(r.id)?.attributes ?? {};
			const attrs: Record<string, string> = {};
			for (const k of ["brightness", "volume_level", "device_class", "media_title", "media_artist"]) {
				const v = a[k];
				if (typeof v === "number" || (typeof v === "string" && v)) attrs[k] = String(v);
			}
			// A vacuum's battery and room live on companion sensors, not the
			// vacuum entity (sensor.<id>_battery, sensor.<id>_current_room).
			if (r.domain === "vacuum") {
				const obj = r.id.slice("vacuum.".length);
				for (const [key, sensor] of [
					["battery", `sensor.${obj}_battery`],
					["current_room", `sensor.${obj}_current_room`],
				] as const) {
					const v = byId.get(sensor)?.state;
					if (v && v !== "unavailable" && v !== "unknown") attrs[key] = v;
				}
			}
			const label = labelOf(r);
			return {
				id: r.id,
				name: r.name,
				nickname: label === r.name ? null : label,
				domain: r.domain,
				state: byId.get(r.id)?.state ?? "unavailable",
				area: r.area,
				attrs,
			};
		});
}

// HA reports light brightness 0–255; the panel speaks 0–100.
const toPercent = (raw: string | undefined, on: boolean): number => {
	const n = Number(raw);
	if (Number.isFinite(n) && raw !== undefined) return Math.round((n / 255) * 100);
	return on ? 100 : 0; // on with no reading — show full rather than a lying 0
};

/**
 * Each room's climate from the shown temperature / humidity sensors. Rooms
 * with neither are left out. Exported for tests.
 */
export function climateFromStates(states: HaState[], areas: AreaMap, house: HearthHouse): HomeClimate[] {
	const byId = new Map(states.map((s) => [s.entity_id, s]));
	const out = new Map<string, HomeClimate>();
	for (const r of buildInventory(states, areas, house)) {
		if (!r.shown || r.domain !== "sensor" || !r.area) continue;
		if (r.deviceClass !== "temperature" && r.deviceClass !== "humidity") continue;
		const s = byId.get(r.id);
		const n = Number(s?.state);
		if (!s || !Number.isFinite(n) || s.state === "") continue;
		const c = out.get(r.area) ?? {
			area: r.area,
			label: r.area,
			temperatureId: null,
			humidityId: null,
			temperature: null,
			humidity: null,
			unit: "°C",
		};
		if (r.deviceClass === "temperature" && c.temperature === null) {
			c.temperature = Math.round(n * 10) / 10;
			c.temperatureId = r.id;
			c.label = labelOf(r).replace(/\s+temperature$/i, "");
			if (typeof s.attributes.unit_of_measurement === "string") c.unit = s.attributes.unit_of_measurement;
		}
		if (r.deviceClass === "humidity" && c.humidity === null) {
			c.humidity = Math.round(n);
			c.humidityId = r.id;
		}
		out.set(r.area, c);
	}
	return [...out.values()];
}

const realState = (v: string | undefined) => v !== undefined && v !== "unavailable" && v !== "unknown" && v !== "";
const num = (v: string | undefined): number | null => {
	if (!realState(v)) return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

/**
 * Phase 3's tiles from the shown entities: door contacts and leak sensors
 * (binary_sensor), plugs (switch with a power sensor), camera batteries and
 * the alarm. Everything here is read only except a plug the owner lets the room switch, and the
 * Worker checks that again on every call. Exported for tests.
 */
export function devicesFromStates(
	states: HaState[],
	areas: AreaMap,
	house: HearthHouse,
): Pick<HomeState, "contacts" | "plugs" | "batteries" | "alarms"> {
	const byId = new Map(states.map((s) => [s.entity_id, s]));
	const out: Pick<HomeState, "contacts" | "plugs" | "batteries" | "alarms"> = {
		contacts: [],
		plugs: [],
		batteries: [],
		alarms: [],
	};
	for (const r of buildInventory(states, areas, house)) {
		if (!r.shown) continue;
		const s = byId.get(r.id);
		if (!s) continue;
		const since = s.last_changed ?? null;
		if (r.domain === "binary_sensor") {
			const kind = r.deviceClass === "moisture" ? "leak" : "door";
			out.contacts.push({ id: r.id, label: labelOf(r), area: r.area, kind, alert: s.state === "on", state: s.state, since });
		} else if (r.domain === "switch") {
			out.plugs.push({
				id: r.id,
				label: labelOf(r),
				area: r.area,
				on: s.state === "on",
				state: s.state,
				watts: num(byId.get(`sensor.${r.id.slice("switch.".length)}_power`)?.state),
				since,
				tap: r.tap,
			});
		} else if (r.domain === "sensor" && r.deviceClass === "battery") {
			const n = num(s.state);
			out.batteries.push({
				id: r.id,
				// "Front Door Battery percentage" → "Front Door".
				label: r.nickname ?? r.name.replace(/\s+battery(\s+(percentage|level))?$/i, ""),
				area: r.area,
				level: n === null ? null : Math.round(n),
			});
		} else if (r.domain === "alarm_control_panel") {
			out.alarms.push({ id: r.id, label: labelOf(r), area: r.area, state: s.state, since });
		}
	}
	return out;
}

// HA speaks Material Design Icons; the room speaks Tabler. The ones this
// house's scenes and scripts use (7 Nov), plus a few likely newcomers. A
// miss falls back by kind, so a new scene never shows a blank chip.
const MDI_TO_TABLER: Record<string, string> = {
	"weather-night": "ti-moon-stars",
	"weather-sunset-down": "ti-sunset",
	"weather-sunset": "ti-sunset",
	"movie-open": "ti-movie",
	movie: "ti-movie",
	"chef-hat": "ti-chef-hat",
	"lightbulb-group": "ti-lamp",
	lightbulb: "ti-bulb",
	"lightbulb-off": "ti-bulb-off",
	"book-open-page-variant": "ti-book",
	"book-open-variant": "ti-book",
	"bed-clock": "ti-bed",
	bed: "ti-bed",
	sofa: "ti-sofa",
	"white-balance-sunny": "ti-sun",
	"party-popper": "ti-confetti",
	netflix: "ti-brand-netflix",
	"volume-plus": "ti-volume",
	television: "ti-device-tv",
	candle: "ti-flame",
	fire: "ti-flame",
	music: "ti-music",
	coffee: "ti-coffee",
	"silverware-fork-knife": "ti-tools-kitchen-2",
};

/** "mdi:movie-open" → "ti-movie"; anything else → a kind default. Exported for tests. */
export function tablerIcon(mdi: unknown, kind: "scene" | "script"): string {
	const name = typeof mdi === "string" && mdi.startsWith("mdi:") ? mdi.slice(4) : "";
	if (name && Object.prototype.hasOwnProperty.call(MDI_TO_TABLER, name)) return MDI_TO_TABLER[name];
	return kind === "scene" ? "ti-sparkles" : "ti-player-play";
}

/**
 * The chips: every SHOWN scene and script, in Elle's saved order then HA's.
 * Exported for tests.
 */
export function actionsFromStates(states: HaState[], areas: AreaMap, house: HearthHouse): HomeAction[] {
	const byId = new Map(states.map((s) => [s.entity_id, s]));
	const shown = new Map(
		buildInventory(states, areas, house)
			.filter((r) => r.shown && ACTION_DOMAINS.has(r.domain))
			.map((r) => [r.id, r]),
	);
	const haIds = states.map((s) => s.entity_id).filter((id) => ACTION_DOMAINS.has(id.slice(0, id.indexOf("."))));
	return actionOrder(haIds, house.actions ?? [])
		.filter((id) => shown.has(id))
		.map((id) => {
			const r = shown.get(id)!;
			const kind = r.domain as "scene" | "script";
			return { id, label: labelOf(r), kind, icon: tablerIcon(byId.get(id)?.attributes.icon, kind) };
		});
}

/** The glance strip's room: Living Room (Elle, 7 Nov), else the first room in order with a reading. */
export function pickGlanceArea(climate: HomeClimate[], rooms: string[]): string | null {
	const has = (a: string) => climate.some((c) => c.area === a && c.temperature !== null);
	if (has("Living Room")) return "Living Room";
	return rooms.find(has) ?? climate.find((c) => c.temperature !== null)?.area ?? null;
}

const NO_DEVICES: Pick<HomeState, "contacts" | "plugs" | "batteries" | "alarms"> = {
	contacts: [],
	plugs: [],
	batteries: [],
	alarms: [],
};

export function normaliseHome(
	entities: RawEntity[],
	rooms: string[] = [],
	climate: HomeClimate[] = [],
	devices: Pick<HomeState, "contacts" | "plugs" | "batteries" | "alarms"> = NO_DEVICES,
	actions: HomeAction[] = [],
): HomeState {
	const lights: HomeLight[] = entities
		.filter((e) => e.domain === "light")
		.map((e) => {
			const on = e.state === "on";
			return {
				id: e.id,
				name: e.name,
				nickname: e.nickname,
				area: e.area,
				on,
				brightness: on ? toPercent(e.attrs.brightness, on) : 0,
			};
		});

	const vacuums: HomeVacuum[] = entities
		.filter((e) => e.domain === "vacuum")
		.map((e) => {
			const b = Number(e.attrs.battery);
			return {
				id: e.id,
				name: e.name,
				state: e.state,
				battery: e.attrs.battery !== undefined && Number.isFinite(b) ? Math.round(b) : null,
				currentRoom: e.attrs.current_room ?? null,
			};
		});

	// Media: "This Device" is the HA companion shell, not a house device — drop
	// it. Twins under one name are hidden by default (hearth-house.ts); since
	// phase 2 every control goes by entity id, so if Elle shows two twins she
	// gets two honest rows rather than one merged guess.
	const media: HomeMedia[] = entities
		.filter((e) => e.domain === "media_player" && e.name !== "This Device")
		.map((e) => {
			const vol = e.attrs.volume_level !== undefined ? Number(e.attrs.volume_level) : NaN;
			return {
				id: e.id,
				name: e.name,
				nickname: e.nickname,
				area: e.area,
				state: e.state,
				volume: Number.isFinite(vol) ? Math.round(vol * 100) : null,
				kind: e.attrs.device_class === "tv" ? "tv" : "speaker",
				title: e.attrs.media_title ?? null,
				artist: e.attrs.media_artist ?? null,
			};
		});

	return {
		lights,
		vacuums,
		media,
		rooms,
		climate,
		glanceArea: pickGlanceArea(climate, rooms),
		...devices,
		actions,
	};
}

// ── The read: short cache + last-good (weather.ts discipline) ────────────────

const HOME_TTL_MS = 30_000;
let homeCache: { at: number; data: HomeState } | null = null;

/** Controls call this so the panel's follow-up read shows the true result. */
export function bustHomeCache(): void {
	homeCache = null;
}

async function readHome(env: Env): Promise<HomeState> {
	const [states, areas, house] = await Promise.all([readHaStates(env), readAreaMap(env), loadHearthHouse(env)]);
	return normaliseHome(
		entitiesFromStates(states, areas, house),
		roomOrder(areas.areas, house.rooms),
		climateFromStates(states, areas, house),
		devicesFromStates(states, areas, house),
		actionsFromStates(states, areas, house),
	);
}

export async function getHomeCached(env: Env): Promise<HomeState> {
	const now = Date.now();
	if (homeCache && now - homeCache.at < HOME_TTL_MS) return homeCache.data;
	try {
		const data = await readHome(env);
		homeCache = { at: now, data };
		return data;
	} catch (err) {
		if (homeCache) return homeCache.data; // last-good beats a blank panel
		throw err;
	}
}

/**
 * The control allowlist for the name-based intents (phase 1 — lights, vacuum
 * and media still go by name until phase 2): a name the room doesn't show is
 * refused before HA hears it. Returns why, or null when it's allowed. A null
 * vacuum name is the one-vacuum house's untargeted call: allowed only while
 * a vacuum is shown.
 */
export async function shownName(
	env: Env,
	kind: "light" | "media" | "vacuum",
	name: string | null,
): Promise<string | null> {
	const home = await getHomeCached(env);
	const names =
		kind === "light"
			? home.lights.map((l) => l.name)
			: kind === "media"
				? home.media.map((m) => m.name)
				: home.vacuums.map((v) => v.name);
	if (name === null) return names.length ? null : `No ${kind} is shown in the Fuse Box.`;
	return names.includes(name) ? null : `"${name}" isn't a ${kind} the Fuse Box shows, so the Hearth won't touch it.`;
}

/** All HA states, read once per call. Throws on failure (callers net it). */
export async function readHaStates(env: Env): Promise<HaState[]> {
	const server = await haServer(env);
	const origin = new URL(server.url).origin;
	const res = await fetchWithTimeout(
		`${origin}/api/states`,
		{ headers: { Authorization: `Bearer ${server.token}` } },
		{ service: "home-assistant", timeoutMs: 8_000 },
	);
	if (!res.ok) throw new Error(`Home Assistant states read failed (${res.status}).`);
	return (await res.json()) as HaState[];
}

// ── Controls (throw on failure; the routes net them) ─────────────────────────

// One HA intent call. Success busts the read cache; failure throws with the
// rail's message so the route reports the truth.
async function ha(env: Env, tool: string, args: Record<string, unknown>): Promise<void> {
	const r = await callMcpTool(await haServer(env), tool, args);
	if (r.is_error) throw new Error(r.content);
	bustHomeCache();
}

export async function setLight(env: Env, name: string, brightness: number): Promise<void> {
	// HassLightSet treats 0 as off, so one intent covers the dimmer's whole range.
	// domain pins the match to lights — the Bedroom light shares its name with a
	// media_player, and an unpinned HassLightSet resolves against every domain.
	await ha(env, "HassLightSet", { name, domain: ["light"], brightness: Math.round(Math.max(0, Math.min(100, brightness))) });
}

export async function lightOnOff(env: Env, name: string, on: boolean): Promise<void> {
	await ha(env, on ? "HassTurnOn" : "HassTurnOff", { name, domain: ["light"] });
}

// ── Room controls by entity id (HA overhaul phase 2, 7 Nov 2026) ────────────
//
// The tiles now carry entity ids, so a control names exactly one entity —
// no more name matching (the Bedroom light shares its name with a player;
// each Sonos has a same-named twin). Every call goes through hearth-house.ts's
// allowlist: the id must be one the room's last read shows (shown in the
// Fuse Box, in a control domain), the service must be on the list, and the
// data may carry only that service's own keys. Jay's voice tools keep the
// rail's intents (Elle, 7 Nov).

/**
 * The ids the room may control: what the house read shows (lights, media,
 * vacuums) plus a shown plug the owner lets the room switch. Never another
 * plug, never the alarm, never a sensor.
 */
async function roomControllable(env: Env): Promise<Set<string>> {
	const home = await getHomeCached(env);
	return new Set([
		...[...home.lights, ...home.media, ...home.vacuums].map((e) => e.id),
		...home.plugs.filter((p) => p.tap).map((p) => p.id),
		// Phase 4: a chip Elle ticked (a cached panel from before has none).
		...(home.actions ?? []).map((a) => a.id),
	]);
}

async function rest(
	env: Env,
	domain: string,
	service: string,
	id: string,
	data: Record<string, unknown> = {},
): Promise<void> {
	try {
		await callHaService(env, domain, service, [id], await roomControllable(env), data);
	} finally {
		bustHomeCache();
	}
}

export async function lightById(env: Env, id: string, change: { on?: boolean; brightness?: number }): Promise<void> {
	if (typeof change.brightness === "number" && Number.isFinite(change.brightness)) {
		const pct = Math.round(Math.max(0, Math.min(100, change.brightness)));
		// 0 on the dimmer means off, as it always has.
		return pct === 0 ? rest(env, "light", "turn_off", id) : rest(env, "light", "turn_on", id, { brightness_pct: pct });
	}
	if (typeof change.on === "boolean") return rest(env, "light", change.on ? "turn_on" : "turn_off", id);
	throw new Error("Need on (boolean) or brightness (0–100).");
}

/**
 * A quick-action chip (phase 4): scene.turn_on or script.turn_on for ONE
 * shown scene or script, by id, no payload. HA runs it; the room re-reads.
 */
export async function actionById(env: Env, id: string): Promise<void> {
	const domain = typeof id === "string" ? id.slice(0, id.indexOf(".")) : "";
	if (!ACTION_DOMAINS.has(domain)) throw new Error(`${id} isn't a scene or a script.`);
	return rest(env, domain, "turn_on", id);
}

/** A switchable plug's toggle (phase 3). Any other is refused by the allowlist. */
export async function plugById(env: Env, id: string, on: boolean): Promise<void> {
	if (typeof on !== "boolean") throw new Error("Need on (true or false).");
	return rest(env, "switch", on ? "turn_on" : "turn_off", id);
}

// ── A thermometer's last 24 hours (phase 3: the tile's sparkline, on tap) ────

export type HistoryPoint = [number, number]; // [epoch ms, value]
export type SensorHistory = { temperature: HistoryPoint[]; humidity: HistoryPoint[] };

const HISTORY_POINTS = 96; // one per 15 min across a day is plenty for a sparkline

/**
 * HA's /api/history answer (minimal_response: the first row full, the rest
 * { state, last_changed }) → numeric points, unavailable dropped, thinned to
 * at most HISTORY_POINTS by averaging buckets. Exported for tests.
 */
export function parseHistory(rows: unknown, max = HISTORY_POINTS): HistoryPoint[] {
	if (!Array.isArray(rows)) return [];
	const pts: HistoryPoint[] = [];
	for (const r of rows as Array<{ state?: unknown; last_changed?: unknown; last_updated?: unknown }>) {
		const t = Date.parse(String(r?.last_changed ?? r?.last_updated ?? ""));
		const v = Number(r?.state);
		if (!Number.isFinite(t) || r?.state === "" || r?.state === null || !Number.isFinite(v)) continue;
		pts.push([t, v]);
	}
	if (pts.length <= max) return pts.map(([t, v]) => [t, Math.round(v * 10) / 10]);
	const out: HistoryPoint[] = [];
	const size = pts.length / max;
	for (let i = 0; i < max; i++) {
		const bucket = pts.slice(Math.floor(i * size), Math.floor((i + 1) * size));
		if (!bucket.length) continue;
		const t = bucket[Math.floor(bucket.length / 2)][0];
		const v = bucket.reduce((a, [, x]) => a + x, 0) / bucket.length;
		out.push([t, Math.round(v * 10) / 10]);
	}
	return out;
}

/**
 * The last 24h of one room's thermometer (temperature + humidity). Only a
 * thermometer the room shows can be asked for — the id must be one the house
 * read already lists in its climate — so this can't be used to read anything
 * else in HA. Read only; one call per tap, never polled.
 */
export async function sensorHistory(env: Env, temperatureId: string): Promise<SensorHistory> {
	const home = await getHomeCached(env);
	const c = home.climate.find((x) => x.temperatureId === temperatureId);
	if (!c || !c.temperatureId) throw new Error(`${temperatureId} isn't a thermometer the Hearth shows.`);
	const ids = [c.temperatureId, c.humidityId].filter((x): x is string => !!x);
	const server = await haServer(env);
	const origin = new URL(server.url).origin;
	const start = new Date(Date.now() - 24 * 3600_000).toISOString();
	const q = new URLSearchParams({ filter_entity_id: ids.join(","), end_time: new Date().toISOString() });
	const res = await fetchWithTimeout(
		`${origin}/api/history/period/${encodeURIComponent(start)}?${q.toString()}&minimal_response&no_attributes`,
		{ headers: { Authorization: `Bearer ${server.token}` } },
		{ service: "home-assistant", timeoutMs: 10_000 },
	);
	if (!res.ok) throw new Error(`Home Assistant history read failed (${res.status}).`);
	const lists = (await res.json()) as Array<Array<{ entity_id?: string }>>;
	// Each list is one entity; with minimal_response only the first row names it.
	const pick = (id: string | null) =>
		id ? parseHistory((Array.isArray(lists) ? lists : []).find((l) => Array.isArray(l) && l[0]?.entity_id === id)) : [];
	return { temperature: pick(c.temperatureId), humidity: pick(c.humidityId) };
}

const MEDIA_SERVICES: Record<string, string> = {
	play: "media_play",
	pause: "media_pause",
	next: "media_next_track",
	previous: "media_previous_track",
};

export async function mediaById(env: Env, id: string, action: string, level?: number): Promise<void> {
	if (action === "volume") {
		if (typeof level !== "number" || !Number.isFinite(level)) throw new Error("volume needs a level (0–100).");
		const v = Math.max(0, Math.min(100, Math.round(level))) / 100;
		return rest(env, "media_player", "volume_set", id, { volume_level: v });
	}
	const service = Object.prototype.hasOwnProperty.call(MEDIA_SERVICES, action) ? MEDIA_SERVICES[action] : null;
	if (!service) throw new Error(`Unknown media action "${action}".`);
	return rest(env, "media_player", service, id);
}

/**
 * Clean / dock / clean one room. The roster's rooms are HA area NAMES typed
 * in the Fuse Box; vacuum.clean_area wants the area's id, from the same
 * cached area template the rooms come from.
 */
export async function vacuumById(env: Env, id: string, action: string, area?: string): Promise<void> {
	if (action === "clean") return rest(env, "vacuum", "start", id);
	if (action === "dock") return rest(env, "vacuum", "return_to_base", id);
	if (action === "clean_area") {
		if (!area) throw new Error("clean_area needs an area.");
		const areas = await readAreaMap(env);
		const areaId = areas.ids?.[area] ?? (await readAreaMap(env, true)).ids?.[area];
		if (!areaId) throw new Error(`Home Assistant has no area called "${area}".`);
		return rest(env, "vacuum", "clean_area", id, { cleaning_area_id: [areaId] });
	}
	throw new Error(`Unknown vacuum action "${action}".`);
}

/**
 * Goodnight's registry light by its name: the one shown light with that HA
 * name or nickname goes by entity id; anything else (not shown, two
 * matches, the read failing) falls back to the intent by name, which is how
 * Goodnight has always worked. (The Fuse Box brightness-row scenes that
 * also used this retired in phase 4: HA's own scenes are the chips now.)
 */
async function setLightByName(env: Env, name: string, brightness: number): Promise<void> {
	const home = await getHomeCached(env).catch(() => null);
	const hits = lightIdsByName(home?.lights ?? [], name);
	if (hits.length === 1) return lightById(env, hits[0], { brightness });
	return setLight(env, name, brightness);
}

/**
 * Everything off — every light Elle shows, off, and every shown player that's
 * playing, paused (Jay's note 15: lights and media only, never plugs). Per
 * entity over REST through the allowlist — never a domain-wide call (note 14).
 * The lights must take; a stubborn player doesn't fail it (Goodnight's way).
 * `before` is the house just read, so a playing player is known.
 * `keepLightIds` are left exactly as they are — Goodnight's path-to-bed light.
 */
export async function everythingOff(env: Env, keepLightIds: readonly string[] = []): Promise<HomeState | null> {
	const before = await getHomeCached(env).catch(() => null);
	const [states, areas, house] = await Promise.all([readHaStates(env), readAreaMap(env), loadHearthHouse(env)]);
	const rows = buildInventory(states, areas, house);
	const allowed = controllableIds(rows);
	const lightIds = rows
		.filter((r) => r.shown && r.domain === "light" && !keepLightIds.includes(r.id))
		.map((r) => r.id);
	try {
		if (lightIds.length) await callHaService(env, "light", "turn_off", lightIds, allowed);
		const playing = (before?.media ?? []).filter((m) => m.state === "playing").map((m) => m.id);
		if (playing.length) {
			await callHaService(env, "media_player", "media_pause", playing, allowed).catch((err) =>
				console.error("Everything off: pause didn't take:", err),
			);
		}
	} finally {
		bustHomeCache();
	}
	return before;
}

/**
 * A two-step house action that stopped. `partial` is true when the house was
 * already touched before it did, so the screen never says "house unchanged"
 * over a house that changed.
 */
export class HomeActionError extends Error {
	constructor(
		message: string,
		readonly partial: boolean,
	) {
		super(message);
		this.name = "HomeActionError";
	}
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Goodnight's order, and what each failure means (audit 3.9, 10 Nov 2026).
 * The path-to-bed light goes on FIRST, then everything else goes off. The
 * other way round — all off, then the path light — left the house dark with
 * no way to bed when the second step failed, under a message that said
 * nothing had changed.
 *
 *   - the path light fails: nothing else is attempted. The lights are as
 *     they were (partial false).
 *   - the rest fails: the path light is on and the house is otherwise as it
 *     was — lit, never dark (partial true).
 */
export async function runGoodnight(steps: {
	pathLight: () => Promise<void>;
	restOff: () => Promise<unknown>;
}): Promise<void> {
	try {
		await steps.pathLight();
	} catch (e) {
		throw new HomeActionError(`Goodnight didn't start: the path light didn't come on (${reason(e)}).`, false);
	}
	try {
		await steps.restOff();
	} catch (e) {
		throw new HomeActionError(`The path light is on, but the rest didn't switch off (${reason(e)}).`, true);
	}
}

/** The shown lights a registry name points at: by HA name or nickname, case-blind. */
export function lightIdsByName(
	lights: ReadonlyArray<{ id: string; name: string; nickname?: string | null }>,
	name: string,
): string[] {
	const q = name.trim().toLowerCase();
	return lights.filter((l) => l.name.toLowerCase() === q || (l.nickname ?? "").toLowerCase() === q).map((l) => l.id);
}

/**
 * Goodnight — the registry's path-to-bed light on at its configured
 * brightness (was: Bedroom at 20%, Elle's 4 Jul ruling, now the
 * hearth.registry seed values), every other shown light off, and any playing
 * media paused. The end state is the one it has always had; the order is
 * runGoodnight's. Media pauses are best-effort — a stubborn Echo doesn't fail
 * the ritual.
 */
export async function goodnight(env: Env): Promise<void> {
	const registry = await loadHearthRegistry(env);
	const { light, brightness } = registry.goodnight;
	// The path light's ids, so the all-off step leaves it alone. Not shown (or
	// the read failing) means it isn't among the lights all-off touches anyway.
	const home = await getHomeCached(env).catch(() => null);
	const keep = lightIdsByName(home?.lights ?? [], light);
	await runGoodnight({
		pathLight: () => setLightByName(env, light, brightness),
		restOff: () => everythingOff(env, keep),
	});
}

export async function vacuumAction(
	env: Env,
	action: string,
	area?: string,
	name?: string,
): Promise<void> {
	// name targets one vacuum when the roster holds several; omitted, the
	// intent falls back to its own matching (the one-vacuum house, unchanged).
	const who = name ? { name } : {};
	if (action === "clean") return ha(env, "HassVacuumStart", { ...who });
	if (action === "dock") return ha(env, "HassVacuumReturnToBase", { ...who });
	if (action === "clean_area") {
		if (!area) throw new Error("clean_area needs an area.");
		return ha(env, "HassVacuumCleanArea", { area, ...who });
	}
	throw new Error(`Unknown vacuum action "${action}".`);
}

// ── The area oracle (verified live, 18 Jul) ─────────────────────────────────
//
// HA doesn't expose which areas a vacuum can clean, and the rail can only
// *list* areas that contain an exposed entity — so the vacuum roster's areas
// are typed into the Fuse Box. This checks a typed name against the ONE
// side-effect-free probe the rail offers: GetLiveContext's area filter, which
// answers differently for a bad name vs a real-but-empty area:
//   "Area 'Narnia' does not exist"            → invalid
//   "No exposed entities found in area 'Study'" → valid (exists, just empty)
//   success (entities listed)                  → valid
// A rail failure THROWS — "couldn't check" must never present as "invalid".

/** Interpret a GetLiveContext area-filter response. Exported for tests. */
export function interpretAreaProbe(raw: string): { valid: boolean; reason: string | null } {
	let parsed: { success?: boolean; error?: string };
	try {
		parsed = JSON.parse(raw) as { success?: boolean; error?: string };
	} catch {
		// Plain text back = the filter matched and HA answered with the blob.
		return { valid: true, reason: null };
	}
	if (parsed.success === false && typeof parsed.error === "string") {
		if (/does not exist/i.test(parsed.error)) return { valid: false, reason: parsed.error };
		if (/no exposed entities/i.test(parsed.error)) return { valid: true, reason: parsed.error };
		throw new Error(`Area check got an answer it doesn't recognise: ${parsed.error}`);
	}
	return { valid: true, reason: null };
}

export async function validateArea(
	env: Env,
	area: string,
): Promise<{ valid: boolean; reason: string | null }> {
	const r = await callMcpTool(await haServer(env), "GetLiveContext", { area });
	if (r.is_error) throw new Error(r.content);
	return interpretAreaProbe(r.content);
}

export async function mediaAction(
	env: Env,
	name: string,
	action: string,
	level?: number,
): Promise<void> {
	if (action === "pause") return ha(env, "HassMediaPause", { name });
	if (action === "play") return ha(env, "HassMediaUnpause", { name });
	if (action === "next") return ha(env, "HassMediaNext", { name });
	if (action === "previous") return ha(env, "HassMediaPrevious", { name });
	if (action === "volume") {
		if (typeof level !== "number" || !Number.isFinite(level)) {
			throw new Error("volume needs a level (0–100).");
		}
		return ha(env, "HassSetVolume", {
			name,
			volume_level: Math.max(0, Math.min(100, Math.round(level))),
		});
	}
	throw new Error(`Unknown media action "${action}".`);
}
