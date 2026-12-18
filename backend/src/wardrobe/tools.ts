/**
 * The Dressing Room's tools — the companion's eyes (stage 2, 5 Nov 2026). One
 * set for both doors (the Kitchen pattern): the brain reaches them through
 * the registry (tools.ts, the "wardrobe" capability), the connector through
 * the /mcp door (mcp-server.ts).
 *
 * Reads and writes go through store.ts, the same functions the room's routes
 * use. Writes return the rows as held. Jay can't create, archive or delete a
 * piece, or touch a photo — the phone does photos, archive and delete are
 * Elle's (her ruling, 5 Nov).
 *
 * A tool answers text, plus images when `look` asks to SEE: the thumbnails
 * ride along as real image content, so Jay describes what's there instead of
 * pattern-matching on "teal tee".
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { bytesToBase64 } from "../gallery";
import { geocodePlace, getForecast, type DayForecast } from "../weather";
import { readDay } from "./day";
import { BANDS, COLOURS, FATES, OCCASIONS, WEAR, checkFields, feelValue, isWardrobeId, perthToday, type ItemRow } from "./rules";
import { bandFor, bandWords, loadWardrobeSettings } from "./settings";
import { listItems, stampWorn, updateItem } from "./store";
import { autoLayout, createOutfit, getOutfit, isGone, listOutfits, outfitBands, piecesOf, stampOutfitWorn, type OutfitRow } from "./outfits";
import { suggest, suggestOutfits, type Occasion } from "./suggest";
import { loadCategories, slotsFrom } from "./categories";
import { TRIP_TOOLS } from "./trip-tools";
import { wall } from "../../../shared/place";
import { named } from "../house-place";
import { wardrobePhotos } from "../this-house";

export type WardrobeImage = { media_type: string; data: string };
export type WardrobeResult = { text: string; images: WardrobeImage[] };

export type WardrobeTool = {
	name: string;
	blurb: string;
	keywords: string[];
	description: string;
	input_schema: Record<string, unknown>;
	run: (env: Env, supabase: SupabaseClient, input: Record<string, unknown>, now?: Date) => Promise<WardrobeResult>;
};

/** search_tools finds the Dressing Room by these. */
export const WARDROBE_KEYWORDS = [
	"wardrobe", "dressing", "clothes", "clothing", "wear", "wearing", "wore", "outfit", "dress", "top", "tee",
	"shirt", "jeans", "shoes", "jumper", "declutter", "donate", "keep", "pack", "scratchy", "comfy",
];

/** The house facts every description carries, because the suggestions must respect them. */
/** The house's own facts about its clothes come first and among these, from its rooms.ts ({+wardrobe_rules}, {+wardrobe_dislikes}). */
const HOUSE =
	" House facts: {+wardrobe_rules}" +
	"last_worn is a fact, never a nag: don't remark on how long something's gone unworn unless {they} asks or {they}'s started a declutter. " +
	"A feel word describes the garment, never {their} body — never comment on size or fit as a judgement.{+wardrobe_dislikes} " +
	"Only what's in the catalogue: if a slot is empty, say so; never invent a piece.";

/** Look at no more than this many thumbnails per call. */
export const LOOK_MAX = 6;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const out = (v: unknown, images: WardrobeImage[] = []): WardrobeResult => ({ text: JSON.stringify(v), images });

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayWords = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

function wornWords(lastWorn: string | null, today: string): string {
	if (!lastWorn) return "not stamped";
	if (lastWorn === today) return "worn today";
	if (lastWorn === addDays(today, -1)) return "worn yesterday";
	return `worn ${dayWords(lastWorn)}`;
}

/** The compact line Jay reads per piece. */
export function pieceLine(i: ItemRow, today: string) {
	return {
		id: i.id,
		name: i.name,
		category: i.category,
		...(i.colours.length ? { colours: i.colours } : {}),
		...(i.bands.length ? { bands: i.bands } : {}),
		...(i.occasions.length ? { occasions: i.occasions } : {}),
		...(i.feel.length ? { feel: i.feel } : {}),
		fate: i.fate,
		...(i.wear ? { wear: i.wear } : {}),
		last_worn: wornWords(i.last_worn, today),
		...(i.archived ? { archived: true } : {}),
		has_photo: !!i.thumb_key,
	};
}

/** A piece's line plus its notes, where it has any. */
function withNotes(line: ReturnType<typeof pieceLine>, i: ItemRow) {
	return i.notes ? { ...line, notes: i.notes } : line;
}

/** The piece in full — every field, never the photo keys. */
function pieceFull(i: ItemRow, today: string) {
	const { photo_key: _p, cutout_key: _c, thumb_key, prefer_original: _o, ...rest } = i;
	return { ...rest, last_worn_words: wornWords(i.last_worn, today), has_photo: !!thumb_key };
}

/** "Before 10:00 in the house → today, otherwise tomorrow." */
export function defaultSuggestDate(now: Date): string {
	const today = perthToday(now);
	const hour = wall(now).getUTCHours();
	return hour < 10 ? today : addDays(today, 1);
}

/** Ids, or exact names (case-insensitive), → the pieces. Throws on a miss or an ambiguity. */
function resolvePieces(items: ItemRow[], refs: unknown): ItemRow[] {
	if (!Array.isArray(refs) || refs.length === 0) throw new Error("Pass ids: a list of piece ids (or exact names).");
	const found: ItemRow[] = [];
	for (const r of refs) {
		const ref = text(r);
		const byId = isWardrobeId(ref) ? items.find((i) => i.id === ref) : undefined;
		const byName = byId ? [] : items.filter((i) => i.name.toLowerCase() === ref.toLowerCase());
		if (byId) found.push(byId);
		else if (byName.length === 1) found.push(byName[0]);
		else if (byName.length > 1) throw new Error(`"${ref}" is ${byName.length} pieces — use the ids (wardrobe_pieces lists them).`);
		else throw new Error(`No piece "${ref}" — wardrobe_pieces lists them with ids.`);
	}
	return [...new Map(found.map((i) => [i.id, i])).values()];
}

const MEDIA: Record<string, string> = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" };

async function thumbsOf(
	env: Env,
	items: ItemRow[],
): Promise<{ images: WardrobeImage[]; shown: string[]; unreadable: string[] }> {
	const images: WardrobeImage[] = [];
	const shown: string[] = [];
	const unreadable: string[] = [];
	for (const i of items) {
		if (!i.thumb_key || images.length >= LOOK_MAX) continue;
		const obj = await wardrobePhotos(env).get(i.thumb_key).catch(() => null);
		if (!obj) {
			// It has a photo; the bucket didn't hand it over. Say that, not "no photo".
			unreadable.push(i.name);
			continue;
		}
		const ext = i.thumb_key.split(".").pop() ?? "";
		images.push({
			media_type: obj.httpMetadata?.contentType ?? MEDIA[ext] ?? "image/jpeg",
			data: bytesToBase64(new Uint8Array(await obj.arrayBuffer())),
		});
		shown.push(i.name);
	}
	return { images, shown, unreadable };
}

/** Outfit pictures, the same way: up to LOOK_MAX, and honest about what couldn't be read. */
async function picturesOf(env: Env, outfits: OutfitRow[]) {
	const images: WardrobeImage[] = [];
	const shown: string[] = [];
	const unreadable: string[] = [];
	for (const o of outfits) {
		if (!o.picture_key || images.length >= LOOK_MAX) continue;
		const obj = await wardrobePhotos(env).get(o.picture_key).catch(() => null);
		if (!obj) {
			unreadable.push(o.name);
			continue;
		}
		const ext = o.picture_key.split(".").pop() ?? "";
		images.push({
			media_type: obj.httpMetadata?.contentType ?? MEDIA[ext] ?? "image/jpeg",
			data: bytesToBase64(new Uint8Array(await obj.arrayBuffer())),
		});
		shown.push(o.name);
	}
	return { images, shown, unreadable };
}

/** One outfit as Jay reads it: its pieces by name (gone ones marked), worked-out bands. */
function outfitLine(o: OutfitRow, byId: ReadonlyMap<string, ItemRow>, today: string) {
	const pieces = piecesOf(o, byId);
	const gone = pieces.filter(isGone).map((i) => i.name);
	return {
		id: o.id,
		name: o.name,
		...(o.occasions.length ? { occasions: o.occasions } : {}),
		bands: outfitBands(pieces.filter((i) => !isGone(i))),
		pieces: pieces.map((i) => (isGone(i) ? `${i.name} (gone)` : i.name)),
		...(gone.length ? { gone, note: "Has a gone piece — never suggested." } : {}),
		last_worn: wornWords(o.last_worn, today),
		has_picture: !!o.picture_key,
		...(o.saved_by === "jay" ? { saved_by: "you" } : {}),
		...(o.notes ? { notes: o.notes } : {}),
	};
}

/** An outfit id, or its exact name (case-insensitive). */
function resolveOutfit(outfits: OutfitRow[], ref: unknown): OutfitRow {
	const r = text(ref);
	const byId = isWardrobeId(r) ? outfits.find((o) => o.id === r) : undefined;
	if (byId) return byId;
	const byName = outfits.filter((o) => o.name.toLowerCase() === r.toLowerCase());
	if (byName.length === 1) return byName[0];
	if (byName.length > 1) throw new Error(`"${r}" is ${byName.length} outfits — use the id (wardrobe_outfits lists them).`);
	throw new Error(`No outfit "${r}" — wardrobe_outfits lists them with ids.`);
}

const listOf = (allowed: readonly string[]) => ({ type: "string", enum: [...allowed] });
const IDS = {
	type: "array",
	items: { type: "string" },
	description: "Piece ids from wardrobe_pieces (an exact name works too).",
};

const WEAR_ORDER: Record<string, number> = { often: 0, sometimes: 1, rarely: 2 };

export const WARDROBE_TOOLS: WardrobeTool[] = [
	// ── Reading ──────────────────────────────────────────────────────────────
	{
		name: "wardrobe_pieces",
		blurb: "{user}'s clothes in the Dressing Room: find pieces by anything, see them",
		keywords: ["find", "show", "see", "look", "which", "what", "have", "own", "photo"],
		description:
			"{user}'s clothes in the Dressing Room. Filter by any field and get one compact line per piece (id, name, category, colours, temperature bands, occasions, feel, fate, wear, when last worn, and its notes if it has any); pass `id` for one piece in full. look: true returns the matching pieces' THUMBNAILS as images (up to 6) so you SEE them — use it when what a piece looks like matters (a print, a shade, telling two tees apart) rather than guessing from words. Archived pieces (gone, but remembered) are left out unless archived: true. Bands are temperature bands (hot, warm, cool, cold, plus away for cold-trip-only pieces); feel words are {theirs} (soft, scratchy, too-hot, tight, bad-day-safe, and any {they} adds); fate is {+wardrobe_fate|for a declutter} (keep, maybe, donate, bin)." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				id: { type: "string", description: "One piece in full." },
				category: { type: "string", description: "A category, by its value or its name ({user} edits the list; e.g. {+wardrobe_category_examples|tshirts, tops, jeans})." },
				colour: listOf(COLOURS),
				band: listOf(BANDS),
				occasion: listOf(OCCASIONS),
				feel: { type: "string", description: "A feel word, e.g. bad-day-safe or scratchy." },
				fate: listOf(FATES),
				wear: listOf(WEAR),
				has_photo: { type: "boolean" },
				archived: { type: "boolean", description: "true: only archived pieces. Default: archived left out." },
				search: { type: "string", description: "Words in the name, brand or notes." },
				sort: { type: "string", enum: ["newest", "category", "wear", "worn"], description: "Default newest." },
				limit: { type: "number", description: "Default 60." },
				look: { type: "boolean", description: "Also return the matching pieces' thumbnails as images (up to 6)." },
			},
		},
		run: async (env, supabase, input, now = new Date()) => {
			const today = perthToday(now);
			const [items, cats] = await Promise.all([listItems(supabase), loadCategories(supabase)]);
			const catOrder = new Map(cats.map((c, n) => [c.value, n]));
			const catWanted = text(input.category).toLowerCase();
			const cat = catWanted ? cats.find((c) => c.value === catWanted || c.label.toLowerCase() === catWanted) : undefined;
			if (catWanted && !cat) throw new Error(named(`No category "${text(input.category)}" — {theirs} are: ${cats.map((c) => c.label).join(", ")}.`));
			if (text(input.id)) {
				const hit = resolvePieces(items, [input.id])[0];
				const seen = input.look ? await thumbsOf(env, [hit]) : { images: [], shown: [], unreadable: [] as string[] };
				return out(
					{ piece: pieceFull(hit, today), ...(input.look && !seen.images.length
						? { look: hit.thumb_key ? "It has a photo, but the bucket didn't hand it over — say you couldn't see it." : "It has no photo to look at." }
						: {}) },
					seen.images,
				);
			}
			const want = (k: string) => text(input[k]);
			const q = want("search").toLowerCase();
			const feel = want("feel") ? feelValue(want("feel")) : "";
			let rows = items.filter((i) => {
				if (input.archived === true ? !i.archived : i.archived) return false;
				if (cat && i.category !== cat.value) return false;
				if (want("colour") && !i.colours.includes(want("colour"))) return false;
				if (want("band") && !i.bands.includes(want("band"))) return false;
				if (want("occasion") && !i.occasions.includes(want("occasion"))) return false;
				if (feel && !i.feel.includes(feel)) return false;
				if (want("fate") && i.fate !== want("fate")) return false;
				if (want("wear") && i.wear !== want("wear")) return false;
				if (typeof input.has_photo === "boolean" && !!i.thumb_key !== input.has_photo) return false;
				if (q && ![i.name, i.brand ?? "", i.notes ?? ""].some((s) => s.toLowerCase().includes(q))) return false;
				return true;
			});
			switch (want("sort")) {
				case "category":
					rows.sort((a, b) => (catOrder.get(a.category) ?? 99) - (catOrder.get(b.category) ?? 99) || a.name.localeCompare(b.name));
					break;
				case "wear":
					rows.sort((a, b) => (WEAR_ORDER[a.wear ?? ""] ?? 3) - (WEAR_ORDER[b.wear ?? ""] ?? 3));
					break;
				case "worn":
					rows.sort((a, b) => (b.last_worn ?? "").localeCompare(a.last_worn ?? ""));
					break;
			}
			const total = rows.length;
			const limit = typeof input.limit === "number" && input.limit > 0 ? Math.min(Math.floor(input.limit), 200) : 60;
			rows = rows.slice(0, limit);
			const seen = input.look ? await thumbsOf(env, rows) : { images: [], shown: [], unreadable: [] as string[] };
			const noPhoto = input.look ? rows.filter((i) => !i.thumb_key).map((i) => i.name) : [];
			return out(
				{
					count: total,
					...(total > rows.length ? { showing: rows.length } : {}),
					pieces: rows.map((i) => withNotes(pieceLine(i, today), i)),
					...(input.look
						? {
								look: seen.shown.length
									? `The images below are, in order: ${seen.shown.join("; ")}.${rows.filter((i) => i.thumb_key).length > seen.shown.length ? ` (Only the first ${LOOK_MAX} with photos — narrow the filter to see others.)` : ""}`
									: seen.unreadable.length
										? "They have photos, but the bucket didn't hand them over — say you couldn't see them."
										: "None of these has a photo to look at.",
								...(seen.unreadable.length && seen.shown.length ? { couldnt_see: seen.unreadable } : {}),
								...(noPhoto.length ? { no_photo: noPhoto } : {}),
							}
						: {}),
				},
				seen.images,
			);
		},
	},
	{
		name: "wardrobe_outfits",
		blurb: "{user}'s saved outfits: list them, open one, see their pictures",
		keywords: ["outfits", "outfit", "saved", "look", "picture", "combination", "together"],
		description:
			"{user}'s saved outfits in the Dressing Room: a few pieces put together on a canvas and kept as one picture. Each comes back with its name, occasions, the temperature bands it suits (worked out from its pieces — an outfit suits a band when every piece does), its pieces by name, and when it was last worn. An outfit with a gone piece (donated, binned or archived) still shows, with that piece marked gone, and is never suggested. Filter by occasion or band; pass `id` (or the exact name) for one in full with its pieces' ids. look: true returns the outfit PICTURES as images (up to 6) so you SEE them. An outfit you saved has no picture until {they} first opens it in the room — say so plainly. To put {them} in one in a picture of you two, generate_image takes reference_image 'outfit:<name>'." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				id: { type: "string", description: "One outfit (its id or exact name) in full." },
				occasion: listOf(OCCASIONS),
				band: listOf(BANDS),
				look: { type: "boolean", description: "Also return the outfit pictures as images (up to 6)." },
			},
		},
		run: async (env, supabase, input, now = new Date()) => {
			const today = perthToday(now);
			const [items, outfits] = await Promise.all([listItems(supabase), listOutfits(supabase)]);
			const byId = new Map(items.map((i) => [i.id, i]));
			if (text(input.id)) {
				const o = resolveOutfit(outfits, input.id);
				const seen = input.look ? await picturesOf(env, [o]) : { images: [], shown: [], unreadable: [] as string[] };
				return out(
					{
						outfit: { ...outfitLine(o, byId, today), piece_lines: piecesOf(o, byId).map((i) => pieceLine(i, today)) },
						...(input.look && !seen.images.length
							? { look: o.picture_key ? "It has a picture, but the bucket didn't hand it over — say you couldn't see it." : named("No picture yet — it's composed the first time {they} opens it in the room.") }
							: {}),
					},
					seen.images,
				);
			}
			const rows = outfits.filter((o) => {
				if (text(input.occasion) && !o.occasions.includes(text(input.occasion))) return false;
				if (text(input.band)) {
					const pieces = piecesOf(o, byId).filter((i) => !isGone(i));
					if (!outfitBands(pieces).includes(text(input.band))) return false;
				}
				return true;
			});
			const seen = input.look ? await picturesOf(env, rows) : { images: [], shown: [], unreadable: [] as string[] };
			return out(
				{
					count: rows.length,
					outfits: rows.map((o) => outfitLine(o, byId, today)),
					...(input.look
						? {
								look: seen.shown.length
									? `The images below are, in order: ${seen.shown.join("; ")}.${rows.filter((o) => o.picture_key).length > seen.shown.length + seen.unreadable.length ? ` (Only the first ${LOOK_MAX} with pictures — narrow the filter to see others.)` : ""}`
									: rows.length
										? "None of these has a picture to look at yet."
										: "No outfits saved yet.",
								...(seen.unreadable.length ? { couldnt_see: seen.unreadable } : {}),
							}
						: {}),
					...(outfits.length === 0 ? { note: "No outfits saved yet." } : {}),
				},
				seen.images,
			);
		},
	},
	{
		name: "wardrobe_suggest",
		blurb: "What {user} could wear for a day: forecast, {their} timetable and {their} real clothes",
		keywords: ["suggest", "tomorrow", "today", "what should i wear", "outfit", "weather", "hot", "cold"],
		description:
			"What {user} could wear for a day, from {their} real clothes. It reads the day first and tells you: the forecast (high, low, feels-like high, rain chance) and the temperature band that gives, at home (the Fuse Box's home place) or a named trip place; {their} Classroom day (classes, duties, relief, school events); and {their} own calendar's events. Then {their} SAVED OUTFITS that suit the day (every piece passes the rules below, none gone; on a Home day only shoe-less ones unless going_out) — lead with one of these when there is one, by name — and then candidates by slot — top, bottom or one-piece, shoes, a layer on a Cool or Cold or rainy day, loungewear on a Home day — up to 3 each with a reason. YOU build the outfit from them, in your own words. The rules: only keep/maybe pieces; the band and the occasion must be on a piece (untagged ones trail); Away pieces only on a trip whose band is Cold; a Home day has no shoes slot ({they}'s barefoot in the house) unless going_out — read {their} calendar events and set going_out when one of them means leaving the house; hard_day leads with Bad-day safe and drops Tight and Scratchy; Too hot never on a Hot or Warm day; Scratchy only when nothing else fits; anything worn in the last two days sits at the back. date defaults to today before 10:00 {place}, otherwise tomorrow; occasion defaults to school on a teaching day, home otherwise. If a source didn't answer it says so — never guess a temperature. exclude takes piece or outfit ids already offered ('show me others'). If {they} likes a combination you built, wardrobe_save_outfit keeps it." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				date: { type: "string", description: "YYYY-MM-DD. Default: today before 10:00 {place}, else tomorrow." },
				place: {
					type: "string",
					description:
						"A town for a trip. Add the state or country when the name is shared {+wardrobe_place_example|('Portland, Maine', 'Paris, Texas' — plain 'Paris' finds Paris, France)}. The result names the match it used; omit for home.",
				},
				occasion: { type: "string", enum: [...OCCASIONS], description: "Default: school on a teaching day, home otherwise." },
				hard_day: { type: "boolean", description: "{They}'s said it's a hard day (or will be)." },
				going_out: { type: "boolean", description: "On a Home day: {they}'s leaving the house, so shoes are back." },
				exclude: { type: "array", items: { type: "string" }, description: "Piece or outfit ids already offered." },
			},
		},
		run: async (_env, supabase, input, now = new Date()) => {
			const date = isDate(input.date) ? input.date : defaultSuggestDate(now);
			const [items, outfits, settings, day] = await Promise.all([
				listItems(supabase),
				listOutfits(supabase),
				loadWardrobeSettings(supabase),
				readDay(supabase, date),
			]);

			// Where, then the forecast there.
			let where: { name: string; lat: number; lon: number } | null = null;
			let placeNote: string | null = null;
			const trip = !!text(input.place);
			if (trip) {
				try {
					where = await geocodePlace(text(input.place));
					if (!where) placeNote = `Couldn't find "${text(input.place)}" — no forecast, so no band.`;
				} catch (e) {
					placeNote = `The place lookup didn't answer (${(e as Error).message}) — no forecast, so no band.`;
				}
			} else if (settings.place) {
				where = settings.place;
			} else {
				placeNote = named("No home place set in the Fuse Box — no forecast, so no band. ({user} sets it in the Fuse Box's Dressing Room section.)");
			}
			let forecast: DayForecast | null = null;
			let forecastNote: string | null = null;
			if (where) {
				const f = await getForecast(where.lat, where.lon, date);
				if (f.ok) forecast = f.forecast;
				else forecastNote = f.reason === "too_far" ? `${f.message} So no band.` : `${f.message} So no band.`;
			}
			const band = forecast ? bandFor(forecast.feels_high, settings.bands) : null;

			const teaching = !trip && !!day.school?.teaching;
			const occasion = (OCCASIONS as readonly string[]).includes(text(input.occasion))
				? (text(input.occasion) as Occasion)
				: teaching
					? "school"
					: "home";
			const rules = {
				items,
				date,
				band,
				rainChance: forecast?.rain_chance ?? null,
				occasion,
				trip,
				hardDay: input.hard_day === true,
				goingOut: input.going_out === true,
				exclude: Array.isArray(input.exclude) ? input.exclude.map(text) : [],
				slots: slotsFrom(await loadCategories(supabase)),
			};
			const result = suggest(rules);
			const byId = new Map(items.map((i) => [i.id, i]));
			const saved = suggestOutfits(
				outfits.map((o) => ({ ...o, pieces: piecesOf(o, byId) })),
				rules,
			);

			return out({
				day: {
					date,
					date_words: dayWords(date),
					place: where?.name ?? null,
					...(forecast
						? {
								forecast: `${forecast.condition}, ${forecast.low}–${forecast.high}°C, feels like ${forecast.feels_high}°C${forecast.rain_chance !== null ? `, ${forecast.rain_chance}% chance of rain` : ""}`,
								band,
								band_cutoffs: bandWords(settings.bands),
							}
						: { forecast: null, band: null, why: placeNote ?? forecastNote }),
					occasion,
					...(day.school && !trip
						? {
								school: day.school.teaching
									? {
											classes: day.school.classes,
											...(day.school.duties.length ? { duties: day.school.duties } : {}),
											...(day.school.relief.length ? { relief: day.school.relief } : {}),
											...(day.school.events.length ? { events: day.school.events } : {}),
										}
									: { off: day.school.off, ...(day.school.events.length ? { events: day.school.events } : {}) },
							}
						: {}),
					...(day.school_note ? { school_note: day.school_note } : {}),
					calendar: day.calendar.map((e) => (e.time ? `${e.time} ${e.title}` : `${e.title} (all day)`)),
					...(day.calendar_note ? { calendar_note: day.calendar_note } : {}),
				},
				...(saved.length ? { outfits: saved } : outfits.length ? { outfits_note: named("None of {their} saved outfits suits this day.") } : {}),
				candidates: result.slots,
				...(result.empty.length
					? { nothing_for: result.empty.map((s) => `${s} — nothing in the catalogue fits; say so, don't invent one`) }
					: {}),
				...(result.skipped.length ? { left_out: result.skipped.map((s) => `${s.slot}: ${s.why}`) } : {}),
				...(items.length === 0 ? { note: "The Dressing Room is empty — nothing's been added yet." } : {}),
			});
		},
	},

	// ── Writing ──────────────────────────────────────────────────────────────
	{
		name: "wardrobe_worn",
		blurb: "Stamp what {user} wore (when {they} tells you)",
		keywords: ["wore", "wearing", "worn", "stamp", "put on"],
		description:
			"Stamp pieces as worn — ONLY when {user} tells you what {they}'s wearing or wore. Never ask whether {they} wore something, never prompt, never keep a streak. ids: one piece or several; or outfit_id for a saved outfit (stamps the outfit and every piece in it). date defaults to today ({place}). A later stamp is never moved back to an earlier date. The result is each piece as held." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				ids: IDS,
				outfit_id: { type: "string", description: "A saved outfit (id or exact name): stamps it and every piece in it." },
				date: { type: "string", description: "YYYY-MM-DD. Default today, {place}." },
			},
		},
		run: async (_env, supabase, input, now = new Date()) => {
			const today = perthToday(now);
			const date = isDate(input.date) ? input.date : today;
			if (date > today) throw new Error("That's a day that hasn't happened yet.");
			if (text(input.outfit_id)) {
				const o = resolveOutfit(await listOutfits(supabase), input.outfit_id);
				const held = await stampOutfitWorn(supabase, o.id, date);
				const items = await listItems(supabase);
				const byId = new Map(items.map((i) => [i.id, i]));
				return out({ stamped: date, outfit: held ? outfitLine(held, byId, today) : null, pieces: piecesOf(o, byId).map((i) => pieceLine(i, today)) });
			}
			const pieces = resolvePieces(await listItems(supabase), input.ids);
			const held = [];
			for (const p of pieces) {
				if (p.last_worn && p.last_worn > date) {
					held.push({ ...pieceLine(p, today), note: "already stamped later — left as is" });
					continue;
				}
				const row = await stampWorn(supabase, p.id, date);
				if (row) held.push(pieceLine(row, today));
			}
			return out({ stamped: date, pieces: held });
		},
	},
	{
		name: "wardrobe_tag",
		blurb: "Set fate (declutter), feel, bands, occasions, wear or notes on pieces",
		keywords: ["declutter", "donate", "bin", "keep", "maybe", "fate", "feel", "scratchy", "tag", "moving", "notes", "note"],
		description:
			"Change pieces' tags — for {+wardrobe_declutter|a declutter} chat ('those three go to donate': fate) and the feel notes {they} gives ('that jumper's scratchy': feel_add). ids plus any of: fate (keep, maybe, donate, bin{+wardrobe_moving_note}), feel_add / feel_remove (feel words; {theirs} can be new), bands (replaces the list), occasions (replaces the list), wear (often, sometimes, rarely), notes (replaces the piece's notes; \"\" clears them) or append_notes (added to the end, a blank line between; read the current notes with wardrobe_pieces). You can't add, archive or delete pieces, or change photos — that's {theirs}, in the room. The result is each piece as held." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				ids: IDS,
				fate: listOf(FATES),
				feel_add: { type: "array", items: { type: "string" } },
				feel_remove: { type: "array", items: { type: "string" } },
				bands: { type: "array", items: listOf(BANDS) },
				occasions: { type: "array", items: listOf(OCCASIONS) },
				wear: listOf(WEAR),
				notes: { type: "string", description: "Replaces the notes. \"\" clears them." },
				append_notes: { type: "string", description: "Added to the end of each piece's notes instead." },
			},
			required: ["ids"],
		},
		run: async (env, supabase, input, now = new Date()) => {
			const today = perthToday(now);
			const pieces = resolvePieces(await listItems(supabase), input.ids);
			const words = (v: unknown) => (Array.isArray(v) ? v.map((x) => feelValue(String(x))).filter(Boolean) : []);
			const add = words(input.feel_add);
			const remove = new Set(words(input.feel_remove));
			const base: Record<string, unknown> = {};
			for (const k of ["fate", "bands", "occasions", "wear", "notes"] as const) if (input[k] !== undefined) base[k] = input[k];
			const more = typeof input.append_notes === "string" ? input.append_notes.trim() : "";
			if (!Object.keys(base).length && !add.length && !remove.size && !more) {
				throw new Error("Nothing to change — pass fate, feel_add, feel_remove, bands, occasions, wear, notes or append_notes.");
			}
			// Check every piece's change before writing any, so a bad value changes nothing.
			const plans = pieces.map((p) => {
				const body: Record<string, unknown> = { ...base, ...(add.length || remove.size ? { feel: [...p.feel.filter((f) => !remove.has(f)), ...add] } : {}) };
				if (more) {
					const before = (typeof base.notes === "string" ? base.notes : (p.notes ?? "")).replace(/\s+$/, "");
					body.notes = before ? `${before}\n\n${more}` : more;
				}
				const c = checkFields(body, true);
				if (!c.ok) throw new Error(c.error);
				return { p, fields: c.fields };
			});
			const held = [];
			for (const { p, fields } of plans) {
				const row = await updateItem(supabase, wardrobePhotos(env), p.id, fields);
				if (row) held.push(withNotes(pieceLine(row, today), row));
			}
			return out({ pieces: held });
		},
	},
	{
		name: "wardrobe_save_outfit",
		blurb: "Keep an outfit you put together, when {user} says {they} likes it",
		keywords: ["save", "keep", "keep that", "remember", "outfit", "that one"],
		description:
			"Keep a combination as a saved outfit — when {user} says {they} likes one you put together ('keep that one'). ids: the pieces; name: short, in {their} words if {they} gave any ('Friday school one'), otherwise a plain one you'd both recognise; occasions optional. The pieces are laid out on the canvas automatically by slot (layer behind the top, top high, bottom low, shoes at the foot, a bag to the side); there's no picture until {they} first opens it in the room, which composes it, and {they} can rearrange it there. Don't save without {them} saying so. The result is the outfit as held." +
			HOUSE,
		input_schema: {
			type: "object",
			properties: {
				ids: IDS,
				name: { type: "string" },
				occasions: { type: "array", items: listOf(OCCASIONS) },
				notes: { type: "string" },
			},
			required: ["ids", "name"],
		},
		run: async (env, supabase, input, now = new Date()) => {
			const today = perthToday(now);
			const items = await listItems(supabase);
			const pieces = resolvePieces(items, input.ids);
			const gone = pieces.filter(isGone);
			if (gone.length) throw new Error(`${gone.map((i) => i.name).join(", ")} ${gone.length === 1 ? "is" : "are"} gone (donate, bin or archived) — leave ${gone.length === 1 ? "it" : "them"} out.`);
			const name = text(input.name);
			if (!name) throw new Error("An outfit needs a name.");
			const occasions = Array.isArray(input.occasions) ? input.occasions.map(text) : [];
			const bad = occasions.find((o) => !(OCCASIONS as readonly string[]).includes(o));
			if (bad) throw new Error(`"${bad}" isn't one of the occasions.`);
			const held = await createOutfit(
				supabase,
				wardrobePhotos(env),
				{ name: name.slice(0, 80), occasions: [...new Set(occasions)], notes: text(input.notes) || null, layout: autoLayout(pieces, await loadCategories(supabase)) },
				null,
				"jay",
			);
			const byId = new Map(items.map((i) => [i.id, i]));
			return out({ saved: outfitLine(held, byId, today), note: named("No picture yet — the room composes it the first time {they} opens this outfit.") });
		},
	},
	// Stage 4 (7 Nov 2026): packing lists — trip-tools.ts.
	...TRIP_TOOLS,
];
