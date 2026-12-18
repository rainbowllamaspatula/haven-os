/**
 * The Dressing Room's vocabularies and field rules (pure, tested).
 *
 * Filtering only works when the same thing is always spelled the same way,
 * so the vocabularies live here and the Worker refuses anything else. The
 * database stores the `value`; labels are the frontend's (mirrored in
 * frontend/src/wardrobe/vocab.ts — keep the two value lists in step).
 *
 * The lists are Elle's calls of 4 Nov 2026 (the stage 1 brief): place-free
 * temperature bands rather than seasons (a wet/dry season would go stale after
 * a move), a fate for the pre-move declutter, and `feel` as open words she
 * can add to, so it's checked for shape only.
 */

import { DEFAULT_CATEGORIES } from "./categories";
import { dayOf } from "../../../shared/place";

/**
 * The STARTING categories. Since 7 Nov 2026 Elle edits the live list
 * (categories.ts, a `preferences` row); writes check against that.
 */
export const CATEGORIES: readonly string[] = DEFAULT_CATEGORIES.map((c) => c.value);

export const COLOURS = [
	"black", "white", "cream", "beige", "camel", "brown", "chocolate", "grey", "charcoal",
	"navy", "blue", "lightblue", "teal", "green", "olive", "sage", "yellow", "mustard",
	"orange", "rust", "red", "burgundy", "pink", "blush", "lilac", "purple", "gold",
	"silver", "print",
] as const;

export const BANDS = ["hot", "warm", "cool", "cold", "away"] as const;
export const OCCASIONS = ["school", "home", "out", "travel", "date"] as const;
export const FATES = ["keep", "maybe", "donate", "bin"] as const;
export const WEAR = ["often", "sometimes", "rarely"] as const;
/** The starting feel words. Not a whitelist: Elle adds her own. */
export const FEEL_DEFAULTS = ["soft", "scratchy", "too-hot", "tight", "bad-day-safe"] as const;

export type Fate = (typeof FATES)[number];

/** What a row of wardrobe_items looks like. */
export type ItemRow = {
	id: string;
	created_at: string;
	updated_at: string;
	name: string;
	category: string;
	colours: string[];
	palette: { hex: string; share: number }[] | null;
	bands: string[];
	occasions: string[];
	feel: string[];
	wear: string | null;
	last_worn: string | null;
	fate: Fate;
	material: string | null;
	brand: string | null;
	size: string | null;
	notes: string | null;
	photo_key: string | null;
	cutout_key: string | null;
	thumb_key: string | null;
	prefer_original: boolean;
	archived: boolean;
};

/** The fields a create or edit may set (photo keys are the store's job). */
export type ItemFields = Partial<
	Pick<
		ItemRow,
		| "name" | "category" | "colours" | "palette" | "bands" | "occasions" | "feel" | "wear"
		| "last_worn" | "fate" | "material" | "brand" | "size" | "notes" | "prefer_original" | "archived"
	>
>;

type Check = { ok: true; fields: ItemFields } | { ok: false; error: string };

const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HEX = /^#[0-9a-f]{6}$/i;
/** A feel word: lower-case words joined by dashes, short. */
const FEEL_WORD = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function vocabList(name: string, v: unknown, allowed: readonly string[]): string[] | string {
	if (!isList(v)) return `${name} must be a list.`;
	const out: string[] = [];
	for (const x of v) {
		if (typeof x !== "string" || !allowed.includes(x)) return `"${String(x)}" isn't one of the ${name}.`;
		if (!out.includes(x)) out.push(x);
	}
	return out;
}

function shortText(name: string, v: unknown, max: number): string | null | { error: string } {
	if (v === null || v === undefined) return null;
	if (typeof v !== "string") return { error: `${name} must be text.` };
	const t = v.trim();
	if (t.length > max) return { error: `${name} is longer than ${max} characters.` };
	return t === "" ? null : t;
}

/** A feel word from what Elle typed: "Bad-day safe" → "bad-day-safe". */
export function feelValue(label: string): string {
	return label
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/**
 * Validates an incoming create (`partial` false: name and category required)
 * or edit (`partial` true: only what's sent). Unknown keys are ignored.
 * `categories` is the live list's values (loadCategories); the starting list
 * when a caller never sends a category.
 */
export function checkFields(body: Record<string, unknown>, partial: boolean, categories: readonly string[] = CATEGORIES): Check {
	const f: ItemFields = {};
	const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;

	if (has("name") || !partial) {
		const n = typeof body.name === "string" ? body.name.trim() : "";
		if (!n) return { ok: false, error: "A piece needs a name." };
		if (n.length > 120) return { ok: false, error: "That name is longer than 120 characters." };
		f.name = n;
	}
	if (has("category") || !partial) {
		if (typeof body.category !== "string" || !categories.includes(body.category)) {
			return { ok: false, error: `"${String(body.category ?? "")}" isn't a category.` };
		}
		f.category = body.category;
	}
	for (const [key, allowed] of [
		["colours", COLOURS],
		["bands", BANDS],
		["occasions", OCCASIONS],
	] as const) {
		if (!has(key)) continue;
		const r = vocabList(key, body[key], allowed);
		if (typeof r === "string") return { ok: false, error: r };
		f[key] = r;
	}
	if (has("feel")) {
		if (!isList(body.feel)) return { ok: false, error: "feel must be a list." };
		const out: string[] = [];
		for (const x of body.feel) {
			if (typeof x !== "string" || x.length > 32 || !FEEL_WORD.test(x)) {
				return { ok: false, error: `"${String(x)}" isn't a feel word.` };
			}
			if (!out.includes(x)) out.push(x);
		}
		if (out.length > 12) return { ok: false, error: "That's more than twelve feel words." };
		f.feel = out;
	}
	if (has("fate")) {
		if (!(FATES as readonly unknown[]).includes(body.fate)) return { ok: false, error: `"${String(body.fate)}" isn't a fate.` };
		f.fate = body.fate as Fate;
	}
	if (has("wear")) {
		if (body.wear !== null && !(WEAR as readonly unknown[]).includes(body.wear)) {
			return { ok: false, error: `"${String(body.wear)}" isn't a wear tier.` };
		}
		f.wear = body.wear as string | null;
	}
	if (has("last_worn")) {
		if (body.last_worn !== null && (typeof body.last_worn !== "string" || !YMD.test(body.last_worn))) {
			return { ok: false, error: "last_worn is a date (YYYY-MM-DD) or nothing." };
		}
		f.last_worn = body.last_worn as string | null;
	}
	if (has("palette")) {
		const p = body.palette;
		if (p !== null) {
			if (!isList(p) || p.length > 6) return { ok: false, error: "palette is up to six swatches." };
			for (const s of p) {
				const sw = s as { hex?: unknown; share?: unknown };
				if (!sw || typeof sw.hex !== "string" || !HEX.test(sw.hex) || typeof sw.share !== "number" || sw.share < 0 || sw.share > 1) {
					return { ok: false, error: "Each palette swatch is { hex: #rrggbb, share: 0–1 }." };
				}
			}
		}
		f.palette = p as ItemFields["palette"];
	}
	for (const [key, max] of [
		["material", 60],
		["brand", 60],
		["size", 30],
		["notes", 2000],
	] as const) {
		if (!has(key)) continue;
		const r = shortText(key, body[key], max);
		if (r && typeof r === "object") return { ok: false, error: r.error };
		f[key] = r as string | null;
	}
	for (const key of ["prefer_original", "archived"] as const) {
		if (!has(key)) continue;
		if (typeof body[key] !== "boolean") return { ok: false, error: `${key} must be true or false.` };
		f[key] = body[key] as boolean;
	}
	return { ok: true, fields: f };
}

// ── Photos ───────────────────────────────────────────────────────────────────

/** Each processed photo is at most this (the Gallery's ref cap). */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** The three photo slots and the types each accepts → stored extension. */
export const PHOTO_SLOTS = {
	original: { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" },
	// The shown, processed image: a transparent cutout, or the framed
	// fallback (opaque, so it may be a JPEG).
	cutout: { "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" },
	thumb: { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" },
} as const;
export type PhotoSlot = keyof typeof PHOTO_SLOTS;

/** items/{uuid}/{slot}-{suffix}.{ext} and outfits/{uuid}/picture-{suffix}.{ext} — the only keys the file route serves. */
export const FILE_KEY =
	/^(?:items\/[0-9a-f-]{36}\/(?:original|cutout|thumb)|outfits\/[0-9a-f-]{36}\/picture|trips\/[0-9a-f-]{36}\/cover)-[a-z0-9]{6,16}\.(?:webp|jpg|png)$/;

export function photoKey(itemId: string, slot: PhotoSlot, ext: string, suffix: string): string {
	return `items/${itemId}/${slot}-${suffix}.${ext}`;
}

/** The house's today, YYYY-MM-DD. */
export const perthToday = (now = new Date()): string => dayOf(now);

export const isWardrobeId = (s: unknown): s is string =>
	typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
