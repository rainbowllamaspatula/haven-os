/**
 * What to wear for a day — the rules (stage 2, 5 Nov 2026; pure, tested).
 *
 * The tool gathers facts (the forecast's band, the day's occasion, how hard a
 * day it is); this turns them into a few candidates per slot, each with a
 * reason. Jay builds the outfit from them himself — the styling stays his.
 *
 * The rules are the brief's, with Elle's review of 5 Nov:
 *   - only keep / maybe, never archived;
 *   - the band must be on the piece (untagged pieces trail); Away pieces only
 *     on a trip whose band is Cold;
 *   - the occasion must be on the piece, or none at all;
 *   - shoes: no shoes slot on a Home day (she's barefoot in the house) unless
 *     she's going out; every other occasion has one;
 *   - feel: a hard day leads with Bad-day safe and drops Tight and Scratchy;
 *     Too hot never on a Hot or Warm day; Scratchy only when nothing else fits;
 *   - worn in the last two days → the back of its slot, never hidden;
 *   - within a slot, what she wears often first.
 */

import type { ItemRow } from "./rules";
import type { WeatherBand } from "./settings";
import { named } from "../house-place";

export type Occasion = "school" | "home" | "out" | "travel" | "date";
export type SlotName = "top" | "bottom" | "shoes" | "layer" | "loungewear";

/** Which categories fill which slot. Bags, accessories, jewellery, socks and swimwear aren't suggested. */
export const SLOT_CATEGORIES: Record<SlotName, readonly string[]> = {
	top: ["tshirts", "tops", "polos", "shirts"],
	bottom: ["jeans", "trousers", "shorts", "skirts", "dresses", "playsuits"],
	shoes: ["trainers", "sandals", "boots"],
	layer: ["jumpers", "jackets"],
	loungewear: ["loungewear"],
};

export type SuggestInput = {
	items: ItemRow[];
	/** The day the outfit is for, YYYY-MM-DD. */
	date: string;
	/** Null when there's no forecast to read a band from. */
	band: WeatherBand | null;
	rainChance: number | null;
	occasion: Occasion;
	/** A named place that isn't home. */
	trip: boolean;
	hardDay: boolean;
	/** Only matters on a Home day: going out brings the shoes slot back. */
	goingOut: boolean;
	exclude: string[];
	/** Per slot. Default 3. */
	perSlot?: number;
	/** The live categories' slots (categories.ts slotsFrom). Default: the starting list's. */
	slots?: Record<SlotName, readonly string[]>;
};

export type Candidate = { id: string; name: string; category: string; reason: string };
export type SuggestOutput = {
	slots: Partial<Record<SlotName, Candidate[]>>;
	/** Slots that apply today but have nothing to offer — said, never invented. */
	empty: SlotName[];
	/** Slots left out on purpose, and why. */
	skipped: { slot: SlotName; why: string }[];
};

const WEAR_RANK: Record<string, number> = { often: 0, sometimes: 1, rarely: 3 };
const BAND_WORD: Record<string, string> = { hot: "Hot", warm: "Warm", cool: "Cool", cold: "Cold", away: "Away" };

const dayNumber = (ymd: string) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / 86_400_000);

/** Worn on the day itself or the two before it. */
export function wornRecently(lastWorn: string | null, date: string): boolean {
	if (!lastWorn) return false;
	const gap = dayNumber(date) - dayNumber(lastWorn);
	return gap >= 0 && gap <= 2;
}

/** Which slots a day has, and which are left out on purpose. */
export function slotsFor(input: Pick<SuggestInput, "band" | "rainChance" | "occasion" | "goingOut">) {
	const slots: SlotName[] = ["top", "bottom"];
	const skipped: { slot: SlotName; why: string }[] = [];
	if (input.occasion !== "home" || input.goingOut) slots.push("shoes");
	else skipped.push({ slot: "shoes", why: named("a Home day — barefoot in the house (pass going_out if {they}'s heading out)") });
	if (input.band === "cool" || input.band === "cold" || (input.rainChance ?? 0) >= 50) slots.push("layer");
	if (input.occasion === "home" && !input.goingOut) slots.push("loungewear");
	return { slots, skipped };
}

type Scored = { item: ItemRow; key: number[]; reasons: string[]; scratchy: boolean };

function score(item: ItemRow, input: SuggestInput): Scored | null {
	const feel = new Set(item.feel);
	const bands = item.bands;
	const reasons: string[] = [];

	// Band.
	let bandRank = 1;
	if (input.band) {
		const ok = bands.includes(input.band) || (input.trip && input.band === "cold" && bands.includes("away"));
		const onlyAway = bands.length > 0 && bands.every((b) => b === "away");
		if (ok) {
			bandRank = 0;
			reasons.push(`tagged ${bands.includes(input.band) ? BAND_WORD[input.band] : "Away"}`);
		} else if (bands.length > 0 || onlyAway) return null;
	} else if (bands.length > 0 && bands.every((b) => b === "away") && !input.trip) {
		return null;
	}

	// Occasion.
	if (item.occasions.length > 0 && !item.occasions.includes(input.occasion)) return null;

	// Feel.
	if (feel.has("too-hot") && (input.band === "hot" || input.band === "warm")) return null;
	if (input.hardDay && (feel.has("tight") || feel.has("scratchy"))) return null;
	const badDaySafe = feel.has("bad-day-safe");
	if (badDaySafe && input.hardDay) reasons.unshift("Bad-day safe");
	else if (feel.has("soft")) reasons.push("soft");

	const recent = wornRecently(item.last_worn, input.date);
	const wear = WEAR_RANK[item.wear ?? ""] ?? 2;
	if (item.wear === "often") reasons.push("one you reach for often");
	if (recent) reasons.push(`worn ${item.last_worn === input.date ? "today" : "in the last couple of days"}, so further down`);

	return {
		item,
		scratchy: feel.has("scratchy"),
		reasons,
		key: [recent ? 1 : 0, input.hardDay && badDaySafe ? 0 : 1, bandRank, wear],
	};
}

const byKey = (a: Scored, b: Scored) => {
	for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
	return a.item.name.localeCompare(b.item.name);
};

export function suggest(input: SuggestInput): SuggestOutput {
	const per = input.perSlot ?? 3;
	const { slots, skipped } = slotsFor(input);
	const exclude = new Set(input.exclude);
	const pool = input.items.filter(
		(i) => !i.archived && (i.fate === "keep" || i.fate === "maybe") && !exclude.has(i.id),
	);
	const out: SuggestOutput = { slots: {}, empty: [], skipped };
	for (const slot of slots) {
		const scored = pool
			.filter((i) => (input.slots ?? SLOT_CATEGORIES)[slot].includes(i.category))
			.map((i) => score(i, input))
			.filter((s): s is Scored => s !== null);
		// Scratchy only when nothing else fits.
		const comfy = scored.filter((s) => !s.scratchy);
		const chosen = (comfy.length ? comfy : scored).sort(byKey).slice(0, per);
		if (!chosen.length) {
			out.empty.push(slot);
			continue;
		}
		out.slots[slot] = chosen.map((s) => ({
			id: s.item.id,
			name: s.item.name,
			category: s.item.category,
			reason:
				(s.scratchy ? "scratchy, but it's all that fits" : "") +
				(s.scratchy && s.reasons.length ? "; " : "") +
				(s.reasons.join(", ") || (input.band ? "no band tags, so after the tagged ones" : "fits the day")),
		}));
	}
	return out;
}

// ── Saved outfits first (stage 3, 5 Nov 2026) ───────────────────────────────

export type OutfitCandidate = { id: string; name: string; reason: string };

/**
 * Saved outfits that suit the day: EVERY piece passes the day's rules (fate,
 * band, occasion, feel, a hard day), none is gone (Elle, 5 Nov: never
 * suggested), and on a Home day an outfit with shoes needs going_out. Scratchy
 * is the one rule that doesn't carry over: she put that piece in herself — but
 * a hard day still drops it. Recently worn outfits trail. Up to `max`.
 */
export function suggestOutfits(
	outfits: { id: string; name: string; occasions: string[]; last_worn: string | null; pieces: ItemRow[] }[],
	input: SuggestInput,
	max = 3,
): OutfitCandidate[] {
	const exclude = new Set(input.exclude);
	const shoes = (input.slots ?? SLOT_CATEGORIES).shoes;
	const fits = outfits
		.filter((o) => !exclude.has(o.id) && o.pieces.length > 0)
		.filter((o) => o.occasions.length === 0 || o.occasions.includes(input.occasion))
		.filter((o) => o.pieces.every((i) => !i.archived && (i.fate === "keep" || i.fate === "maybe")))
		.filter((o) => input.occasion !== "home" || input.goingOut || !o.pieces.some((i) => shoes.includes(i.category)))
		.map((o) => {
			const scored = o.pieces.map((i) => score(i, input));
			if (scored.some((s) => s === null)) return null;
			const recent = wornRecently(o.last_worn, input.date);
			const reasons: string[] = [];
			if (input.band) reasons.push(`every piece suits a ${BAND_WORD[input.band]} day`);
			if (o.occasions.includes(input.occasion)) reasons.push(`saved for ${input.occasion}`);
			if (input.hardDay && o.pieces.every((i) => i.feel.includes("bad-day-safe"))) reasons.unshift("all Bad-day safe");
			if (recent) reasons.push("worn in the last couple of days, so further down");
			return { o, recent, reason: reasons.join(", ") || "fits the day" };
		})
		.filter((x): x is { o: (typeof outfits)[number]; recent: boolean; reason: string } => x !== null);
	// Recent ones last; otherwise the longest-unworn first (never worn sorts as "").
	fits.sort(
		(a, b) =>
			Number(a.recent) - Number(b.recent) ||
			(a.o.last_worn ?? "").localeCompare(b.o.last_worn ?? "") ||
			a.o.name.localeCompare(b.o.name),
	);
	return fits.slice(0, max).map((f) => ({ id: f.o.id, name: f.o.name, reason: f.reason }));
}
