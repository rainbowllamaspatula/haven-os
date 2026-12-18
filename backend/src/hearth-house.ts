/**
 * The Hearth's house inventory (Home Assistant overhaul, phase 1,
 * 7 Nov 2026).
 *
 * The room used to see the house through the Assist rail's GetLiveContext:
 * text, no entity ids, only what Assist exposes. Phase 1 reads HA's own REST
 * state (GET /api/states, home.ts) by entity id instead, so this file is the
 * curation layer between ~400 raw HA entities and the room:
 *
 *   - which entity is SHOWN (Elle's Fuse Box toggle, or a default that keeps
 *     HA's internal noise out: camera settings, updaters, voice-satellite
 *     knobs, the voice LED rings, duplicate or unavailable media twins);
 *   - its NICKNAME (the four sensors HA calls "Thermometer" default to their
 *     room's name);
 *   - the ROOM ORDER, from HA's own areas, in the order Elle sets.
 *
 * Saved as ONE preferences row, hearth.house, holding only Elle's overrides
 * ({ rooms, entities: { id: { shown?, nickname? } } }). Absent = every
 * default, so no migration is needed and a new device shows up (or stays
 * hidden) by the rules below without a code change.
 *
 * It is also the CONTROL ALLOWLIST (Jay's binding notes, 7 Nov): only an
 * entity Elle shows can be controlled from the room, only through a service
 * named here, and never domain-wide.
 */

import { haServer } from "./mcp";
import { fetchWithTimeout } from "./http";
import { ACTION_NICKNAMES, HIDDEN_ACTIONS, TAP_PLUGS } from "./this-house";

/** One HA state as GET /api/states returns it. */
export type HaState = {
	entity_id: string;
	state: string;
	attributes: Record<string, unknown>;
	/** ISO time the state last changed (REST always sends it; tests may not). */
	last_changed?: string;
};

/** tap: a plug the owner may switch from the room (switch.* only); absent = this house's own list (TAP_PLUGS). */
export type HouseEntityPref = { shown?: boolean; nickname?: string; tap?: boolean };
export type HearthHouse = {
	rooms: string[];
	entities: Record<string, HouseEntityPref>;
	/**
	 * Phase 4: the quick-action chips' ORDER (scene.* / script.* ids). Which
	 * chips appear is the ordinary per-entity shown tick; this only orders
	 * them. Absent (every row saved before phase 4) = HA's own order.
	 */
	actions?: string[];
};

export const EMPTY_HOUSE: HearthHouse = { rooms: [], entities: {} };

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const ACTION_ID = /^(scene|script)\.[a-z0-9_]+$/;
const MAX_ROOMS = 32;
const MAX_ACTIONS = 64;
const MAX_ENTITIES = 2000;
const MAX_NICKNAME = 40;

/** Validate a candidate hearth.house. Exported for the PUT route + tests. */
export function validateHearthHouse(
	value: unknown,
): { ok: true; house: HearthHouse } | { ok: false; error: string } {
	const v = value as Partial<HearthHouse> | null;
	if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "house must be an object" };
	const roomsIn = v.rooms ?? [];
	if (!Array.isArray(roomsIn) || roomsIn.length > MAX_ROOMS) {
		return { ok: false, error: `rooms needs 0-${MAX_ROOMS} entries` };
	}
	const rooms: string[] = [];
	for (const r of roomsIn) {
		if (typeof r !== "string" || !r.trim() || r.trim().length > 64) {
			return { ok: false, error: "every room needs a name (1-64 chars)" };
		}
		if (rooms.includes(r.trim())) return { ok: false, error: `room "${r.trim()}" appears twice` };
		rooms.push(r.trim());
	}
	const entsIn = v.entities ?? {};
	if (!entsIn || typeof entsIn !== "object" || Array.isArray(entsIn)) {
		return { ok: false, error: "entities must be an object keyed by entity id" };
	}
	const keys = Object.keys(entsIn);
	if (keys.length > MAX_ENTITIES) return { ok: false, error: `at most ${MAX_ENTITIES} entities` };
	const entities: Record<string, HouseEntityPref> = {};
	for (const id of keys) {
		if (!ENTITY_ID.test(id)) return { ok: false, error: `"${id}" isn't an entity id` };
		const p = (entsIn as Record<string, unknown>)[id] as Partial<HouseEntityPref> | null;
		if (!p || typeof p !== "object" || Array.isArray(p)) {
			return { ok: false, error: `${id} must be an object` };
		}
		const out: HouseEntityPref = {};
		if (p.shown !== undefined) {
			if (typeof p.shown !== "boolean") return { ok: false, error: `${id}.shown must be true or false` };
			out.shown = p.shown;
		}
		if (p.nickname !== undefined) {
			if (typeof p.nickname !== "string" || p.nickname.trim().length > MAX_NICKNAME) {
				return { ok: false, error: `${id}'s nickname must be up to ${MAX_NICKNAME} characters` };
			}
			if (p.nickname.trim()) out.nickname = p.nickname.trim();
		}
		if (p.tap !== undefined) {
			if (typeof p.tap !== "boolean") return { ok: false, error: `${id}.tap must be true or false` };
			if (domainOf(id) !== "switch") return { ok: false, error: `${id} isn't a plug, so it can't be switched` };
			out.tap = p.tap;
		}
		// An entry with nothing left in it is just the default — don't store it.
		if (out.shown !== undefined || out.nickname !== undefined || out.tap !== undefined) entities[id] = out;
	}
	const actionsIn = v.actions ?? [];
	if (!Array.isArray(actionsIn) || actionsIn.length > MAX_ACTIONS) {
		return { ok: false, error: `actions needs 0-${MAX_ACTIONS} entries` };
	}
	const actions: string[] = [];
	for (const a of actionsIn) {
		if (typeof a !== "string" || !ACTION_ID.test(a)) {
			return { ok: false, error: `"${String(a)}" isn't a scene or script id` };
		}
		if (actions.includes(a)) return { ok: false, error: `${a} appears twice in the chip order` };
		actions.push(a);
	}
	return { ok: true, house: actions.length ? { rooms, entities, actions } : { rooms, entities } };
}

// ── Defaults: what's shown before Elle touches anything ─────────────────────

const domainOf = (id: string) => id.slice(0, id.indexOf("."));
const objectOf = (id: string) => id.slice(id.indexOf(".") + 1);
const nameOf = (s: HaState) =>
	typeof s.attributes.friendly_name === "string" && s.attributes.friendly_name.trim()
		? s.attributes.friendly_name.trim()
		: objectOf(s.entity_id);
const classOf = (s: HaState) =>
	typeof s.attributes.device_class === "string" ? s.attributes.device_class : null;

const SHOWN_SENSOR_CLASSES = new Set(["temperature", "humidity"]);
const SHOWN_BINARY_CLASSES = new Set(["door", "window", "opening", "garage_door", "moisture"]);

export type Visibility = { shown: boolean; why: string };

// ── Phase 4: HA's own scenes and scripts are the quick-action chips ─────────
//
// Elle's calls (7 Nov, brief decision 10): every HA scene and script is a
// chip she can tick on or off in the Fuse Box. These start hidden, each for
// its reason; everything else starts as a chip.
export const ACTION_DOMAINS: ReadonlySet<string> = new Set(["scene", "script"]);

/**
 * A battery sensor belongs to a camera when its id starts with the camera's
 * (a "porch" camera has a "porch battery" sensor) AND, when HA knows both
 * rooms, they're the same room. The room check matters: a door contact can
 * have a battery sensor of the same name, and it isn't a camera's (found
 * building phase 3, 7 Nov).
 */
function isCameraBattery(id: string, cameras: string[], areaOf: (id: string) => string | null): boolean {
	return cameras.some((c) => {
		if (!objectOf(id).startsWith(`${c}_`)) return false;
		const mine = areaOf(id);
		const its = areaOf(`camera.${c}`);
		return !mine || !its || mine === its;
	});
}

/**
 * The default for every entity in one pass (some rules look across the
 * house: a twin needs its twins, a plug needs its power sensor, a camera
 * battery needs its camera). Exported for tests.
 */
export function defaultVisibility(
	states: HaState[],
	areaOf: (id: string) => string | null,
): Map<string, Visibility> {
	const out = new Map<string, Visibility>();
	const ids = new Set(states.map((s) => s.entity_id));
	const cameras = states.filter((s) => domainOf(s.entity_id) === "camera").map((s) => objectOf(s.entity_id));

	for (const s of states) {
		const id = s.entity_id;
		const domain = domainOf(id);
		const cls = classOf(s);
		let v: Visibility;
		switch (domain) {
			case "light":
				v = /_led_ring$/.test(id)
					? { shown: false, why: "a voice satellite's LED ring" }
					: { shown: true, why: "a light" };
				break;
			case "vacuum":
				v = { shown: true, why: "a vacuum" };
				break;
			case "alarm_control_panel":
				v = { shown: true, why: "the alarm (read only)" };
				break;
			case "scene":
			case "script": {
				const hidden = Object.prototype.hasOwnProperty.call(HIDDEN_ACTIONS, id) ? HIDDEN_ACTIONS[id] : null;
				v = hidden
					? { shown: false, why: hidden }
					: { shown: true, why: `an HA ${domain}: a quick-action chip` };
				break;
			}
			case "media_player":
				if (/^home_assistant_voice_/.test(objectOf(id))) {
					v = { shown: false, why: "a voice satellite's speaker" };
				} else if (nameOf(s) === "This Device") v = { shown: false, why: "the HA companion app, not a house device" };
				else if (s.state === "unavailable" && !areaOf(id)) v = { shown: false, why: "unavailable, in no room" };
				else v = { shown: true, why: "a media player" };
				break;
			case "sensor":
				if (cls && SHOWN_SENSOR_CLASSES.has(cls)) v = { shown: true, why: `a ${cls} sensor` };
				else if (cls === "battery" && isCameraBattery(id, cameras, areaOf)) {
					v = { shown: true, why: "a camera's battery" };
				} else v = { shown: false, why: "HA internals" };
				break;
			case "binary_sensor":
				v =
					cls && SHOWN_BINARY_CLASSES.has(cls)
						? { shown: true, why: cls === "moisture" ? "a leak sensor" : "a door or window contact" }
						: { shown: false, why: "HA internals" };
				break;
			case "switch":
				// A smart plug carries a power sensor beside it;
				// camera and speaker settings switches don't.
				v = ids.has(`sensor.${objectOf(id)}_power`)
					? {
							shown: true,
							why: TAP_PLUGS.has(id) ? "a plug (tap to toggle)" : "a plug (read only)",
						}
					: { shown: false, why: "a device setting" };
				break;
			default:
				v = { shown: false, why: "HA internals" };
		}
		out.set(id, v);
	}

	// Media twins: HA has several players under one name (each Sonos has a
	// Music Assistant twin; the TV has three). Keep ONE per name — the Music
	// Assistant player (what the house plays through, and what the rail's
	// intents reach), else an available one — and hide the rest.
	const byName = new Map<string, HaState[]>();
	for (const s of states) {
		if (domainOf(s.entity_id) !== "media_player" || !out.get(s.entity_id)?.shown) continue;
		const n = nameOf(s);
		byName.set(n, [...(byName.get(n) ?? []), s]);
	}
	const score = (s: HaState) =>
		(s.attributes.mass_player_type !== undefined ? 4 : 0) + (s.state !== "unavailable" ? 2 : 0);
	for (const twins of byName.values()) {
		if (twins.length < 2) continue;
		const keep = twins.reduce((best, s) => (score(s) > score(best) ? s : best));
		for (const s of twins) {
			if (s !== keep) out.set(s.entity_id, { shown: false, why: `a twin of ${keep.entity_id}` });
		}
	}
	return out;
}

// ── The inventory (Fuse Box rows) and the effective view (the room) ─────────

export type InventoryRow = {
	id: string;
	domain: string;
	name: string;
	deviceClass: string | null;
	/** State with its unit, for the Fuse Box row ("26.2 °C", "on"). */
	state: string;
	area: string | null;
	shown: boolean;
	defaultShown: boolean;
	why: string;
	/** Elle's saved nickname, or null. */
	nickname: string | null;
	/** What shows when she hasn't set one (null = HA's own name). */
	defaultNickname: string | null;
	/** A plug the room may switch: the owner's choice, or this house's own list. Always false off switch.*. */
	tap: boolean;
	defaultTap: boolean;
};

export type AreaMap = {
	areas: string[];
	byEntity: Record<string, string>;
	/** Area name → HA's area id (vacuum.clean_area wants ids). Absent in old caches/tests. */
	ids?: Record<string, string>;
};

/**
 * Every entity with its effective visibility and nickname. Default nickname:
 * when two or more SHOWN entities of one domain share HA's name (the four
 * "Thermometer" sensors), each one in a room is called by its room.
 * Exported for tests.
 */
export function buildInventory(states: HaState[], areas: AreaMap, house: HearthHouse): InventoryRow[] {
	const areaOf = (id: string) => areas.byEntity[id] ?? null;
	const defaults = defaultVisibility(states, areaOf);
	const rows: InventoryRow[] = states.map((s) => {
		const d = defaults.get(s.entity_id) ?? { shown: false, why: "HA internals" };
		const pref = house.entities[s.entity_id];
		const unit = typeof s.attributes.unit_of_measurement === "string" ? ` ${s.attributes.unit_of_measurement}` : "";
		return {
			id: s.entity_id,
			domain: domainOf(s.entity_id),
			name: nameOf(s),
			deviceClass: classOf(s),
			state: `${s.state}${unit}`,
			area: areaOf(s.entity_id),
			shown: pref?.shown ?? d.shown,
			defaultShown: d.shown,
			why: d.why,
			nickname: pref?.nickname ?? null,
			defaultNickname: null,
			tap: domainOf(s.entity_id) === "switch" && (pref?.tap ?? TAP_PLUGS.has(s.entity_id)),
			defaultTap: domainOf(s.entity_id) === "switch" && TAP_PLUGS.has(s.entity_id),
		};
	});
	// A media player in no room borrows the room of a same-named twin: the
	// Music Assistant players (what the house plays through, and what's shown)
	// carry no area in HA, while their Sonos-native twins do (checked 7 Nov).
	// Phase 2's room cards need the speaker in its room, not "around the house".
	for (const r of rows) {
		if (r.domain !== "media_player" || r.area) continue;
		const twin = rows.find((o) => o !== r && o.domain === "media_player" && o.name === r.name && o.area);
		if (twin) r.area = twin.area;
	}
	const seen = new Map<string, number>();
	for (const r of rows) if (r.shown) seen.set(`${r.domain}|${r.name}`, (seen.get(`${r.domain}|${r.name}`) ?? 0) + 1);
	for (const r of rows) {
		if (r.shown && r.area && (seen.get(`${r.domain}|${r.name}`) ?? 0) > 1) r.defaultNickname = r.area;
		if (Object.prototype.hasOwnProperty.call(ACTION_NICKNAMES, r.id)) r.defaultNickname = ACTION_NICKNAMES[r.id];
	}
	return rows;
}

/** The label a row wears: Elle's nickname, the default one, or HA's name. */
export const labelOf = (r: Pick<InventoryRow, "nickname" | "defaultNickname" | "name">) =>
	r.nickname ?? r.defaultNickname ?? r.name;

/**
 * HA's areas in Elle's order: her saved order first (dropping rooms HA no
 * longer has), then any room HA has that she hasn't placed yet, in HA's
 * order. Exported for tests.
 */
export function roomOrder(haAreas: string[], saved: string[]): string[] {
	const have = new Set(haAreas);
	const placed = saved.filter((r) => have.has(r));
	return [...placed, ...haAreas.filter((a) => !placed.includes(a))];
}

/**
 * The chips' order: Elle's saved order first (dropping ids HA no longer
 * has), then every other scene/script in HA's order. Same shape as
 * roomOrder. Exported for tests.
 */
export function actionOrder(haIds: string[], saved: string[] = []): string[] {
	const have = new Set(haIds);
	const placed = saved.filter((id) => have.has(id));
	return [...placed, ...haIds.filter((id) => !placed.includes(id))];
}

// ── Areas: one template call, cached for an hour (the brief) ────────────────
//
// /api/states carries no area. One POST /api/template returns HA's areas in
// its own order plus every entity's area (area_name() resolves through the
// device, so a light whose DEVICE is in the Bedroom reads Bedroom). Verified
// against this house 7 Nov via ha_eval_template.

const AREA_TEMPLATE =
	"{%- set ns = namespace(e=[]) -%}" +
	"{%- for s in states -%}{%- set a = area_name(s.entity_id) -%}" +
	"{%- if a -%}{%- set ns.e = ns.e + [[s.entity_id, a]] -%}{%- endif -%}{%- endfor -%}" +
	'{{ {"areas": areas() | map(\'area_name\') | list, "ids": areas(), "entities": ns.e} | tojson }}';

const AREA_TTL_MS = 60 * 60_000;
let areaCache: { at: number; data: AreaMap } | null = null;

/** Parse the template's answer. Exported for tests. */
export function parseAreaAnswer(text: string): AreaMap {
	const j = JSON.parse(text) as { areas?: unknown; ids?: unknown; entities?: unknown };
	const areas = Array.isArray(j.areas) ? j.areas.filter((a): a is string => typeof a === "string") : [];
	// areas() and its area_name map come back in the same order.
	const ids: Record<string, string> = {};
	if (Array.isArray(j.ids) && Array.isArray(j.areas) && j.ids.length === j.areas.length) {
		j.ids.forEach((id, i) => {
			const name = (j.areas as unknown[])[i];
			if (typeof id === "string" && typeof name === "string") ids[name] = id;
		});
	}
	const byEntity: Record<string, string> = {};
	if (Array.isArray(j.entities)) {
		for (const pair of j.entities) {
			if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
				byEntity[pair[0]] = pair[1];
			}
		}
	}
	return { areas, byEntity, ids };
}

async function haRest(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
	const server = await haServer(env);
	const origin = new URL(server.url).origin;
	return fetchWithTimeout(
		`${origin}${path}`,
		{
			...init,
			headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
		},
		{ service: "home-assistant", timeoutMs: 8_000 },
	);
}

/**
 * HA's areas + every entity's area. `fresh` skips the hour (the Fuse Box
 * page asks for it, so a device just moved in HA lands in the right room).
 * Last-good on a failed refresh; throws only with nothing to fall back on.
 */
export async function readAreaMap(env: Env, fresh = false): Promise<AreaMap> {
	const now = Date.now();
	if (!fresh && areaCache && now - areaCache.at < AREA_TTL_MS) return areaCache.data;
	try {
		const res = await haRest(env, "/api/template", {
			method: "POST",
			body: JSON.stringify({ template: AREA_TEMPLATE }),
		});
		if (!res.ok) throw new Error(`Home Assistant areas read failed (${res.status}).`);
		const data = parseAreaAnswer(await res.text());
		areaCache = { at: now, data };
		return data;
	} catch (err) {
		if (areaCache) return areaCache.data;
		throw err;
	}
}

// ── The control allowlist (Jay's notes 13–15, binding) ──────────────────────
//
// Per entity, never per domain: a call names its entity ids, every one must
// be an entity Elle shows in a domain the room controls, and the service
// must be on this list. No homeassistant.*, no config, no blanket
// switch.turn_off. Plugs (switch) and the alarm weren't controllable at all
// in phases 1-2. Phase 3 (7 Nov) gives a TAP_PLUGS plug its toggle — by ENTITY,
// not by domain: a plug is controllable only when it's named in TAP_PLUGS
// and shown.

export const CONTROL_DOMAINS = new Set(["light", "media_player", "vacuum"]);

/** The plugs the room may toggle (this-house.ts). Everything else in switch.* is read only. */
export { TAP_PLUGS };

// Phase 2 (7 Nov): every room control goes by entity id through here, so
// the list grows to the tiles' own controls — and nothing more. Each service
// names the ONLY data keys it may carry (no transition, no colour, no
// arbitrary payload riding along).
const SERVICES: Record<string, Record<string, readonly string[]>> = {
	light: { turn_on: ["brightness_pct"], turn_off: [] },
	media_player: {
		media_play: [],
		media_pause: [],
		media_next_track: [],
		media_previous_track: [],
		volume_set: ["volume_level"],
	},
	vacuum: { start: [], return_to_base: [], clean_area: ["cleaning_area_id"] },
	// Phase 3: a plug's toggle. Only TAP_PLUGS ever reach the controllable set.
	switch: { turn_on: [], turn_off: [] },
	// Phase 4: a chip runs ITS scene or script, by id, with no payload. Only
	// turn_on: no script.turn_off, no scene.create/apply (those write state).
	scene: { turn_on: [] },
	script: { turn_on: [] },
};

/** Why a service call is refused, or null when it's allowed. Exported for tests. */
export function refuseServiceCall(
	domain: string,
	service: string,
	entityIds: string[],
	controllable: ReadonlySet<string>,
	data: Record<string, unknown> = {},
): string | null {
	const keys = Object.prototype.hasOwnProperty.call(SERVICES, domain) ? SERVICES[domain] : undefined;
	if (!keys || !Object.prototype.hasOwnProperty.call(keys, service)) {
		return `${domain}.${service} isn't a service the Hearth may call.`;
	}
	for (const k of Object.keys(data)) {
		if (!keys[service].includes(k)) return `${domain}.${service} can't carry "${k}".`;
	}
	if (!entityIds.length) return `${domain}.${service} needs at least one entity — never the whole domain.`;
	for (const id of entityIds) {
		if (domainOf(id) !== domain) return `${id} isn't a ${domain}.`;
		if (!controllable.has(id)) return `${id} isn't shown in the Fuse Box, so the Hearth can't touch it.`;
	}
	return null;
}

/** The entity ids the room may control: shown, in a control domain (or a shown chip). */
export function controllableIds(rows: Pick<InventoryRow, "id" | "domain" | "shown" | "tap">[]): Set<string> {
	return new Set(
		rows
			.filter(
				(r) =>
					r.shown &&
					(CONTROL_DOMAINS.has(r.domain) ||
						ACTION_DOMAINS.has(r.domain) ||
						(r.domain === "switch" && r.tap)),
			)
			.map((r) => r.id),
	);
}

/** POST /api/services/<domain>/<service> by entity id. Throws on refusal or failure. */
export async function callHaService(
	env: Env,
	domain: string,
	service: string,
	entityIds: string[],
	controllable: ReadonlySet<string>,
	data: Record<string, unknown> = {},
): Promise<void> {
	const refused = refuseServiceCall(domain, service, entityIds, controllable, data);
	if (refused) throw new Error(refused);
	const res = await haRest(env, `/api/services/${domain}/${service}`, {
		method: "POST",
		body: JSON.stringify({ ...data, entity_id: entityIds }),
	});
	if (!res.ok) throw new Error(`Home Assistant refused ${domain}.${service} (${res.status}).`);
}
