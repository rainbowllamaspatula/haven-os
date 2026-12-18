/**
 * The Dressing Room's packing tools (stage 4, 7 Nov 2026), for both of Jay's
 * bodies — spread into WARDROBE_TOOLS (tools.ts), so the registry and /mcp
 * carry them exactly as they carry the rest of the room.
 *
 *   wardrobe_trips         her trips, or one list in full
 *   wardrobe_pack          add to a list, tick, untick, remove a line
 *   wardrobe_pack_suggest  PROPOSES a list from the trip's length, place and
 *                          forecast, grouped (tops / bottoms / shoes / layers /
 *                          outfits / extras). It writes nothing: she accepts
 *                          some groups, and only those go in via wardrobe_pack.
 *
 * Jay doesn't create or delete trips — that's hers, like pieces.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { getForecast, type DayForecast } from "../weather";
import { isGone, listOutfits, outfitBands, piecesOf, type OutfitRow } from "./outfits";
import { isWardrobeId, perthToday, type ItemRow } from "./rules";
import { bandFor, loadWardrobeSettings, type WeatherBand } from "./settings";
import { listItems } from "./store";
import { loadCategories, slotsFrom, type Category, type Kind } from "./categories";
import { BASIC_QTY_MAX, checkBasic, createBasic, deleteBasic, listBasics, packCount, updateBasic, type BasicRow } from "./basics";
import type { SlotName } from "./suggest";
import { TRIP_PLACES } from "../this-house";
import type { WardrobeResult, WardrobeTool } from "./tools";
import { named } from "../house-place";
import {
	EXTRA_KINDS,
	addToTrip,
	checkExtra,
	deleteEntry,
	effectiveDates,
	listTrips,
	packedCount,
	sortTrips,
	tripDates,
	tripDays,
	updateEntry,
	type ExtraInput,
	type Trip,
} from "./trips";

const HOUSE =
	" House facts: {+wardrobe_rules_packing}A packing list is a plan, never a nag: don't chase {them} about what isn't packed unless {they} asks. Never pack to a weight or a number {they} hasn't asked for. A feel word describes the garment, never {their} body. Only what's in the catalogue: never invent a piece.";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const out = (v: unknown): WardrobeResult => ({ text: JSON.stringify(v), images: [] });

const GROUP_OF: Record<string, string> = {
	tshirts: "Tops", tops: "Tops", polos: "Tops", shirts: "Tops",
	jeans: "Bottoms", trousers: "Bottoms", shorts: "Bottoms", skirts: "Bottoms",
	dresses: "Dresses & playsuits", playsuits: "Dresses & playsuits",
	jumpers: "Layers", jackets: "Layers",
	trainers: "Shoes", sandals: "Shoes", boots: "Shoes",
	loungewear: "Loungewear", swimwear: "Swimwear",
	bags: "Bags & accessories", accessories: "Bags & accessories", jewellery: "Bags & accessories", socks: "Socks",
};
/** A category Elle added groups with its kind. */
const KIND_GROUP: Record<Kind, string> = {
	top: "Tops", bottom: "Bottoms", dress: "Dresses & playsuits", layer: "Layers", shoes: "Shoes", loungewear: "Loungewear", other: "Other pieces",
};
const groupOf = (category: string, cats: readonly Category[]) => {
	const kind = cats.find((c) => c.value === category)?.kind;
	return GROUP_OF[category] ?? (kind ? KIND_GROUP[kind] : "Other pieces");
};
const KIND_LABEL: Record<string, string> = {
	toiletries: "Toiletries", meds: "Meds", electronics: "Electronics", documents: "Documents", clothing: "Clothing", other: "Other",
};

/** A trip by id or exact name (case-insensitive). */
function resolveTrip(trips: Trip[], ref: unknown): Trip {
	const r = text(ref);
	if (!r) throw new Error("Which trip? Pass trip (its name or id) — wardrobe_trips lists them.");
	const byId = isWardrobeId(r) ? trips.find((t) => t.id === r) : undefined;
	if (byId) return byId;
	const hits = trips.filter((t) => t.name.toLowerCase() === r.toLowerCase());
	if (hits.length === 1) return hits[0];
	if (hits.length > 1) throw new Error(`"${r}" is ${hits.length} trips — use the id.`);
	throw new Error(named(`No trip "${r}"${trips.length ? ` ({they} has: ${trips.map((t) => t.name).join(", ")})` : " — {they} hasn't made any trips yet"}.`));
}

function tripLine(t: Trip, byId: Map<string, ItemRow>) {
	const { starts, ends } = effectiveDates(t);
	const gone = t.entries.filter((e) => e.item_id && byId.get(e.item_id) && isGone(byId.get(e.item_id)!)).length;
	return {
		id: t.id,
		name: t.name,
		...(t.kind === "move" ? { kind: "the move" } : {}),
		dates: tripDates(starts, ends) || "no dates yet",
		...(t.place ? { place: t.place } : {}),
		...(t.linked_event ? { calendar: "missing" in t.linked_event ? "linked event no longer in the calendar" : t.linked_event.title } : {}),
		packed: `${packedCount(t.entries)} of ${t.entries.length}`,
		...(gone ? { gone_pieces: gone } : {}),
	};
}

/** One list in full, grouped as the room shows it, with each line's id for ticking. */
function tripFull(t: Trip, byId: Map<string, ItemRow>, cats: readonly Category[] = []) {
	const groups = new Map<string, { id: string; what: string; packed: boolean; gone?: true }[]>();
	for (const e of t.entries) {
		if (e.basic_id) {
			groups.set("Basics", [...(groups.get("Basics") ?? []), { id: e.id, what: `${e.label} ×${e.qty}`, packed: e.packed }]);
		} else if (e.item_id) {
			const i = byId.get(e.item_id);
			if (!i) continue;
			const g = groupOf(i.category, cats);
			groups.set(g, [...(groups.get(g) ?? []), { id: e.id, what: i.name, packed: e.packed, ...(isGone(i) ? { gone: true as const } : {}) }]);
		} else {
			const g = `Extras: ${KIND_LABEL[e.extra_kind ?? "other"]}`;
			groups.set(g, [...(groups.get(g) ?? []), { id: e.id, what: e.qty > 1 ? `${e.label} ×${e.qty}` : e.label!, packed: e.packed }]);
		}
	}
	return { ...tripLine(t, byId), ...(t.notes ? { notes: t.notes } : {}), list: Object.fromEntries(groups) };
}

/** Lines by id, or by the piece / extra name (case-insensitive). */
function resolveLines(t: Trip, byId: Map<string, ItemRow>, refs: unknown): string[] {
	if (!Array.isArray(refs)) return [];
	const ids: string[] = [];
	for (const r of refs) {
		const ref = text(r);
		const byLine = t.entries.find((e) => e.id === ref);
		const named = t.entries.filter((e) => {
			const name = e.item_id ? byId.get(e.item_id)?.name : e.label;
			return name?.toLowerCase() === ref.toLowerCase();
		});
		if (byLine) ids.push(byLine.id);
		else if (named.length === 1) ids.push(named[0].id);
		else if (named.length > 1) throw new Error(`"${ref}" is on the list ${named.length} times — use the line id.`);
		else throw new Error(`"${ref}" isn't on ${t.name}'s list.`);
	}
	return ids;
}

// ── The forecast for a trip ──────────────────────────────────────────────────

export type TripWeather = { days: { date: string; forecast: DayForecast; band: WeatherBand }[]; bands: WeatherBand[]; rainy: boolean; note: string | null };

export async function tripWeather(supabase: SupabaseClient, t: Trip, now: Date): Promise<TripWeather> {
	const { starts, ends } = effectiveDates(t);
	const settings = await loadWardrobeSettings(supabase);
	const place = t.place_lat !== null && t.place_lon !== null ? { lat: t.place_lat, lon: t.place_lon } : settings.place;
	if (!starts) return { days: [], bands: [], rainy: false, note: "The trip has no dates yet, so no forecast." };
	if (!place) return { days: [], bands: [], rainy: false, note: "No place on the trip (and no home place in the Fuse Box), so no forecast." };
	const today = perthToday(now);
	const days = tripDays(starts, ends ?? starts).filter((d) => d >= today).slice(0, 16);
	const got: TripWeather["days"] = [];
	let tooFar = false;
	for (const d of days) {
		const f = await getForecast(place.lat, place.lon, d);
		if (f.ok) got.push({ date: d, forecast: f.forecast, band: bandFor(f.forecast.feels_high, settings.bands) });
		else if (f.reason === "too_far") tooFar = true;
	}
	const bands = [...new Set(got.map((g) => g.band))];
	return {
		days: got,
		bands,
		rainy: got.some((g) => (g.forecast.rain_chance ?? 0) >= 50),
		note: got.length ? (tooFar ? "Only the first days are in forecast range." : null) : tooFar || !days.length ? "Too far out for a forecast." : "No forecast answered.",
	};
}

// ── Packing suggestions (propose only) ───────────────────────────────────────

const TOP = ["tshirts", "tops", "polos", "shirts"];
const BOTTOM = ["jeans", "trousers", "shorts", "skirts", "dresses", "playsuits"];
const SHOES = ["trainers", "sandals", "boots"];
const LAYER = ["jumpers", "jackets"];
const WEAR: Record<string, number> = { often: 0, sometimes: 1, rarely: 3 };

/** The never-forget extras, minus anything already on the list. */
const NEVER_FORGET: ExtraInput[] = [
	{ label: "Meds", kind: "meds", qty: 1 },
	{ label: "Phone charger", kind: "electronics", qty: 1 },
	{ label: "Toiletries bag", kind: "toiletries", qty: 1 },
	{ label: "ID / passport", kind: "documents", qty: 1 },
];

export type SuggestGroup = { group: string; why: string; lines: { name: string; reason: string }[]; accept: { item_ids?: string[]; outfit_ids?: string[]; extras?: ExtraInput[]; basics?: { id: string; qty: number }[] } };

/** Pure: the proposal from the trip, her clothes and the weather. Tested. */
export function packSuggestion(input: {
	trip: Trip;
	items: ItemRow[];
	outfits: OutfitRow[];
	bands: WeatherBand[];
	rainy: boolean;
	days: number;
	away: boolean;
	/** The live categories' slots (slotsFrom). Default: the starting list's. */
	slots?: Record<SlotName, readonly string[]>;
	/** The Basics drawer: each one she has, one a day plus a spare, never more than she owns. */
	basics?: BasicRow[];
}): SuggestGroup[] {
	const onList = new Set(input.trip.entries.filter((e) => e.item_id).map((e) => e.item_id!));
	const labels = new Set(input.trip.entries.filter((e) => e.label).map((e) => e.label!.toLowerCase()));
	const pool = input.items.filter((i) => !isGone(i) && (i.fate === "keep" || i.fate === "maybe") && !onList.has(i.id));
	const cold = input.bands.includes("cold");
	const suits = (i: ItemRow) => {
		const weather = i.bands.filter((b) => b !== "away");
		if (i.bands.includes("away")) return input.away && cold;
		if (!input.bands.length || !weather.length) return true;
		return input.bands.some((b) => weather.includes(b));
	};
	const feelOk = (i: ItemRow) => !(i.feel.includes("too-hot") && input.bands.some((b) => b === "hot" || b === "warm"));
	const rank = (a: ItemRow, b: ItemRow) =>
		Number(a.feel.includes("scratchy")) - Number(b.feel.includes("scratchy")) ||
		(WEAR[a.wear ?? ""] ?? 2) - (WEAR[b.wear ?? ""] ?? 2) ||
		a.name.localeCompare(b.name);
	const pickFrom = (cats: readonly string[], n: number) => pool.filter((i) => cats.includes(i.category) && suits(i) && feelOk(i)).sort(rank).slice(0, n);
	const bandWords = input.bands.length ? input.bands.join("/") : "any weather";

	const days = Math.max(1, input.days);
	const groups: SuggestGroup[] = [];
	const asGroup = (group: string, why: string, items: ItemRow[]): SuggestGroup | null =>
		items.length
			? { group, why, lines: items.map((i) => ({ name: i.name, reason: i.wear === "often" ? "one you reach for often" : `suits ${bandWords}` })), accept: { item_ids: items.map((i) => i.id) } }
			: null;

	const tops = asGroup("tops", `${Math.min(days, 7)} for ${days} day${days === 1 ? "" : "s"}, ${bandWords}`, pickFrom(input.slots?.top ?? TOP, Math.min(days, 7)));
	const bottoms = asGroup("bottoms", `about one for every two days`, pickFrom(input.slots?.bottom ?? BOTTOM, Math.min(Math.ceil(days / 2), 4)));
	const shoes = asGroup("shoes", "one pair to wear, one spare on longer trips", pickFrom(input.slots?.shoes ?? SHOES, days > 3 ? 2 : 1));
	const needLayer = cold || input.bands.includes("cool") || input.rainy;
	const layers = needLayer
		? asGroup("layers", cold ? "it's Cold there" : input.rainy ? "rain is likely" : "it's Cool there", pickFrom(input.slots?.layer ?? LAYER, cold ? 2 : 1))
		: null;
	for (const g of [tops, bottoms, shoes, layers]) if (g) groups.push(g);

	const onListBasics = new Set(input.trip.entries.filter((e) => e.basic_id).map((e) => e.basic_id!));
	const basics = (input.basics ?? []).filter((b) => b.qty > 0 && !onListBasics.has(b.id)).map((b) => ({ b, qty: packCount(b.qty, days) }));
	if (basics.length) {
		groups.push({
			group: "basics",
			why: named(`from {their} Basics drawer: one a day plus a spare for ${days} day${days === 1 ? "" : "s"}, never more than {they} owns`),
			lines: basics.map(({ b, qty }) => ({ name: `${b.label} ×${qty}`, reason: named(`{they} has ${b.qty}`) })),
			accept: { basics: basics.map(({ b, qty }) => ({ id: b.id, qty })) },
		});
	}

	const byId = new Map(input.items.map((i) => [i.id, i]));
	const fitting = input.outfits
		.filter((o) => {
			const pieces = piecesOf(o, byId);
			if (!pieces.length || pieces.some(isGone)) return false;
			if (pieces.every((p) => onList.has(p.id))) return false;
			const ob = outfitBands(pieces);
			return !input.bands.length || !ob.length || input.bands.some((b) => ob.includes(b));
		})
		.slice(0, 3);
	if (fitting.length) {
		groups.push({
			group: "outfits",
			why: named("{their} saved outfits that suit the trip (their pieces, once each)"),
			lines: fitting.map((o) => ({ name: o.name, reason: `${o.layout.length} pieces` })),
			accept: { outfit_ids: fitting.map((o) => o.id) },
		});
	}

	const extras = NEVER_FORGET.filter((x) => !labels.has(x.label.toLowerCase()));
	if (extras.length) groups.push({ group: "extras", why: "the never-forget ones", lines: extras.map((x) => ({ name: x.label, reason: x.kind })), accept: { extras } });
	return groups;
}

// ── The tools ───────────────────────────────────────────────────────────────

export const TRIP_TOOLS: WardrobeTool[] = [
	{
		name: "wardrobe_trips",
		blurb: "{user}'s packing lists: {their} trips, what's packed and what isn't",
		keywords: ["trip", "trips", "packing", "pack", "packed", "suitcase", "bag", "travel", "move", "moving", ...TRIP_PLACES],
		description:
			"{user}'s packing lists in the Dressing Room. Without trip: every trip (upcoming first) with its dates, place, and how much is packed. With trip (its name or id): that list in full, grouped as the room shows it — pieces by kind, extras by kind (toiletries, meds, electronics, documents, clothing not in the catalogue, other) — each line with its id and whether it's packed; a gone piece (donated, binned, archived) is marked gone.{+wardrobe_move} You can't create or delete trips — that's {theirs}." +
			HOUSE,
		input_schema: { type: "object", properties: { trip: { type: "string", description: "A trip's name or id, for its full list." } } },
		run: async (_env, supabase, input, now = new Date()) => {
			const [trips, items, cats] = await Promise.all([listTrips(supabase), listItems(supabase), loadCategories(supabase)]);
			const byId = new Map(items.map((i) => [i.id, i]));
			if (text(input.trip)) return out({ trip: tripFull(resolveTrip(trips, input.trip), byId, cats) });
			const sorted = sortTrips(trips, perthToday(now));
			return out({ count: sorted.length, trips: sorted.map((t) => tripLine(t, byId)), ...(sorted.length ? {} : { note: "No trips yet." }) });
		},
	},
	{
		name: "wardrobe_pack",
		blurb: "Add to a packing list, tick or untick lines, remove a line",
		keywords: ["pack", "packed", "add", "tick", "untick", "remove", "list", "trip"],
		description:
			"Change one of {user}'s packing lists (trip: its name or id). Any of: add_pieces (piece ids or exact names — each once per trip; ones already on are skipped and named back), add_outfit (a saved outfit: all its pieces), add_extras ([{label, kind, qty?}] — kind is one of toiletries, meds, electronics, documents, clothing, other), add_moving (true: every keep and maybe piece, and the whole Basics drawer — for the move), add_basics ([{basic, qty}] — a drawer basic by name or id and how many to pack, once per trip), tick / untick (lines by id or by name: when {they} says {they}'s packed something), remove (lines by id or name). To take on a wardrobe_pack_suggest proposal, pass ONLY the accepted groups' items here — never add a group {they} didn't say yes to. The result is the list as held." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				trip: { type: "string" },
				add_pieces: { type: "array", items: { type: "string" } },
				add_outfit: { type: "string", description: "An outfit's id or exact name." },
				add_outfits: { type: "array", items: { type: "string" }, description: "Several outfit ids (from a suggestion)." },
				add_extras: {
					type: "array",
					items: { type: "object", properties: { label: { type: "string" }, kind: { type: "string", enum: [...EXTRA_KINDS] }, qty: { type: "number" } }, required: ["label", "kind"] },
				},
				add_moving: { type: "boolean" },
				add_basics: {
					type: "array",
					items: { type: "object", properties: { basic: { type: "string", description: "A drawer basic's name or id." }, qty: { type: "number" } }, required: ["basic", "qty"] },
				},
				tick: { type: "array", items: { type: "string" } },
				untick: { type: "array", items: { type: "string" } },
				remove: { type: "array", items: { type: "string" } },
			},
			required: ["trip"],
		},
		run: async (_env, supabase, input) => {
			const [trips, items, outfits, drawer] = await Promise.all([listTrips(supabase), listItems(supabase), listOutfits(supabase), listBasics(supabase)]);
			const byId = new Map(items.map((i) => [i.id, i]));
			const t = resolveTrip(trips, input.trip);
			const basicPicks = (Array.isArray(input.add_basics) ? (input.add_basics as { basic?: unknown; id?: unknown; qty?: unknown }[]) : []).map((x) => {
				const ref = text(x.basic ?? x.id);
				const b = drawer.find((d) => d.id === ref || d.label.toLowerCase() === ref.toLowerCase());
				if (!b) throw new Error(`Nothing called "${ref}" in the Basics drawer.`);
				return { id: b.id, qty: Number(x.qty) };
			});
			const piece = (ref: string) => {
				if (isWardrobeId(ref) && byId.has(ref)) return ref;
				const hits = items.filter((i) => i.name.toLowerCase() === ref.toLowerCase());
				if (hits.length === 1) return hits[0].id;
				throw new Error(hits.length ? `"${ref}" is ${hits.length} pieces — use the id.` : `No piece "${ref}".`);
			};
			const outfit = (ref: string) => {
				const o = outfits.find((x) => x.id === ref) ?? outfits.filter((x) => x.name.toLowerCase() === ref.toLowerCase())[0];
				if (!o) throw new Error(`No outfit "${ref}".`);
				return o.id;
			};
			const extras: ExtraInput[] = [];
			for (const x of Array.isArray(input.add_extras) ? input.add_extras : []) {
				const c = checkExtra(x);
				if (!c.ok) throw new Error(c.error);
				extras.push(c.extra);
			}
			// Check every line ref before changing anything.
			const tick = resolveLines(t, byId, input.tick);
			const untick = resolveLines(t, byId, input.untick);
			const remove = resolveLines(t, byId, input.remove);
			const pieceIds = (Array.isArray(input.add_pieces) ? input.add_pieces : []).map((r) => piece(text(r)));
			const outfitIds = [
				...(text(input.add_outfit) ? [outfit(text(input.add_outfit))] : []),
				...(Array.isArray(input.add_outfits) ? input.add_outfits.map((r) => outfit(text(r))) : []),
			];

			let added = 0;
			const already: string[] = [];
			if (pieceIds.length || extras.length || basicPicks.length || input.add_moving === true) {
				const r = await addToTrip(supabase, t.id, { item_ids: pieceIds, extras, basics: basicPicks, moving: input.add_moving === true });
				added += r?.added ?? 0;
				already.push(...(r?.already ?? []));
			}
			for (const o of outfitIds) {
				const r = await addToTrip(supabase, t.id, { outfit_id: o });
				added += r?.added ?? 0;
				already.push(...(r?.already ?? []));
			}
			for (const id of tick) await updateEntry(supabase, id, { packed: true });
			for (const id of untick) await updateEntry(supabase, id, { packed: false });
			for (const id of remove) await deleteEntry(supabase, id);
			if (!added && !tick.length && !untick.length && !remove.length && !already.length) {
				throw new Error("Nothing to change — pass add_pieces, add_outfit, add_extras, add_basics, add_moving, tick, untick or remove.");
			}
			const held = resolveTrip(await listTrips(supabase), t.id);
			return out({
				...(added ? { added } : {}),
				...(already.length ? { already_on_the_list: [...new Set(already)] } : {}),
				...(tick.length ? { ticked: tick.length } : {}),
				...(untick.length ? { unticked: untick.length } : {}),
				...(remove.length ? { removed: remove.length } : {}),
				trip: tripFull(held, byId, await loadCategories(supabase)),
			});
		},
	},
	{
		name: "wardrobe_pack_suggest",
		blurb: "Propose what {user} should pack for a trip — grouped, nothing added until {they} says yes",
		keywords: ["what do i need", "what should i pack", "pack for", "suggest", "packing", "trip", "suitcase"],
		description:
			"PROPOSE what {user} could pack for one of {their} trips (trip: its name or id), from its length, its place and the forecast there (or `band` when it's too far out for a forecast — ask {them} what weather to expect rather than guessing). It returns groups — tops, bottoms, shoes, layers (on a Cool, Cold or rainy trip; Away pieces only for a Cold trip), basics (from {their} Basics drawer, one a day plus a spare, capped at what {they} owns), outfits ({their} saved ones that suit it), extras (the never-forget meds, charger, toiletries, ID) — each with its lines and an `accept` payload. It WRITES NOTHING. Tell {them} the groups, let {them} say yes to some and no to others, then pass ONLY the accepted groups' accept payloads to wardrobe_pack (item_ids → add_pieces, outfit_ids → add_outfits, extras → add_extras, basics → add_basics as [{basic: id, qty}]). Pieces already on the list and gone pieces are left out." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				trip: { type: "string" },
				band: { type: "string", enum: ["hot", "warm", "cool", "cold"], description: "The weather to pack for when there's no forecast (too far out) — from {them}, not a guess." },
				days: { type: "number", description: "How many days, when the trip has no dates." },
			},
			required: ["trip"],
		},
		run: async (_env, supabase, input, now = new Date()) => {
			const [trips, items, outfits] = await Promise.all([listTrips(supabase), listItems(supabase), listOutfits(supabase)]);
			const t = resolveTrip(trips, input.trip);
			const { starts, ends } = effectiveDates(t);
			const days = starts ? tripDays(starts, ends ?? starts).length : Number(input.days) > 0 ? Math.round(Number(input.days)) : 0;
			if (!days) throw new Error(named(`${t.name} has no dates — ask {them} how many days, then pass days.`));
			const weather = await tripWeather(supabase, t, now);
			const given = text(input.band) as WeatherBand;
			const bands = weather.bands.length ? weather.bands : ["hot", "warm", "cool", "cold"].includes(given) ? [given] : [];
			const settings = await loadWardrobeSettings(supabase);
			const home = settings.place;
			const away = t.place_lat !== null && (!home || Math.abs(t.place_lat - home.lat) > 1 || Math.abs((t.place_lon ?? 0) - home.lon) > 1);
			const slots = slotsFrom(await loadCategories(supabase));
			const groups = packSuggestion({ trip: t, items, outfits, bands, rainy: weather.rainy, days, away, slots, basics: await listBasics(supabase) });
			return out({
				proposal_only: named("Nothing has been added. Tell {them} the groups; add only the ones {they} accepts, with wardrobe_pack."),
				trip: t.name,
				days,
				...(t.place ? { place: t.place } : {}),
				weather: weather.days.length
					? weather.days.map((d) => `${d.date}: ${d.forecast.low}–${d.forecast.high}°C (feels ${d.forecast.feels_high}), ${d.band}`)
					: bands.length
						? `no forecast — packing for ${bands.join("/")} as given`
						: named(`${weather.note ?? "No forecast."} Ask {them} what weather to expect and pass band.`),
				groups,
				...(groups.length ? {} : { note: "Nothing to propose — the catalogue has nothing more that suits it, or it's all on the list already." }),
			});
		},
	},
	// ── The Basics drawer (7 Nov 2026) ──────────────────────────────────────
	{
		name: "wardrobe_basics",
		blurb: "{user}'s Basics drawer: how many socks, knickers, bras {they} has; change a count",
		keywords: ["socks", "knickers", "pants", "underwear", "bras", "basics", "drawer", "how many", "multipack", "pairs"],
		description:
			"{user}'s Basics drawer: the things {they} counts rather than photographs (socks, knickers, bras and the like) with how many {they} owns, so {they} knows before {they} buys another multipack. Without changes it reads the drawer. Change counts ONLY on {their} word: set ([{name, qty}] — the count {they} gives; a name not in the drawer yet is added), adjust ([{name, by}] — \"I bought a 5-pack\" is by 5, \"binned 3 pairs\" is by -3; never below 0), remove (names to take out of the drawer). Never nudge {them} to buy more or to throw any out. For a trip, wardrobe_pack takes add_basics." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				set: { type: "array", items: { type: "object", properties: { name: { type: "string" }, qty: { type: "number" }, notes: { type: "string" } }, required: ["name", "qty"] } },
				adjust: { type: "array", items: { type: "object", properties: { name: { type: "string" }, by: { type: "number" } }, required: ["name", "by"] } },
				remove: { type: "array", items: { type: "string" } },
			},
		},
		run: async (_env, supabase, input) => {
			const drawer = await listBasics(supabase);
			const find = (name: string) => drawer.find((b) => b.label.toLowerCase() === name.toLowerCase());
			const sets = Array.isArray(input.set) ? (input.set as { name?: unknown; qty?: unknown; notes?: unknown }[]) : [];
			const adjusts = Array.isArray(input.adjust) ? (input.adjust as { name?: unknown; by?: unknown }[]) : [];
			const removes = Array.isArray(input.remove) ? input.remove.map(text) : [];
			// Check everything before writing anything.
			const plans: (() => Promise<unknown>)[] = [];
			const changed: string[] = [];
			for (const s of sets) {
				const name = text(s.name);
				const body: Record<string, unknown> = { label: name, qty: s.qty, ...(s.notes !== undefined ? { notes: s.notes } : {}) };
				const hit = find(name);
				const c = checkBasic(body, !!hit);
				if (!c.ok) throw new Error(c.error);
				if (hit) {
					delete c.fields.label;
					plans.push(() => updateBasic(supabase, hit.id, c.fields));
				} else plans.push(() => createBasic(supabase, c.fields));
				changed.push(name);
			}
			for (const a of adjusts) {
				const hit = find(text(a.name));
				if (!hit) throw new Error(`Nothing called "${text(a.name)}" in the drawer (it has: ${drawer.map((b) => b.label).join(", ") || "nothing yet"}) — use set to add it.`);
				const by = Number(a.by);
				if (!Number.isInteger(by)) throw new Error("by is a whole number (5 for a 5-pack, -3 for three binned).");
				const qty = Math.min(BASIC_QTY_MAX, Math.max(0, hit.qty + by));
				plans.push(() => updateBasic(supabase, hit.id, { qty }));
				changed.push(hit.label);
			}
			for (const r of removes) {
				const hit = find(r);
				if (!hit) throw new Error(`Nothing called "${r}" in the drawer.`);
				plans.push(() => deleteBasic(supabase, hit.id));
			}
			for (const p of plans) await p();
			const now = plans.length ? await listBasics(supabase) : drawer;
			return out({
				...(changed.length ? { changed: [...new Set(changed)] } : {}),
				...(removes.length ? { removed: removes } : {}),
				drawer: now.map((b) => ({ name: b.label, qty: b.qty, ...(b.notes ? { notes: b.notes } : {}) })),
				...(now.length ? {} : { note: named("The drawer is empty — {they} has not counted anything in yet.") }),
			});
		},
	},
];
