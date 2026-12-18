/**
 * The Dressing Room's outfits (stage 3, 5 Nov 2026): the rules (pure,
 * tested) and the store, one module — the routes and Jay's tools call the
 * same functions. Built from the template's outfits (its layout shape and its
 * cleanLayout clamps), with our own plumbing.
 *
 *   layout   [{item_id, x, y, scale}] — fractions of a 3:4 canvas, back to
 *            front, so an outfit looks the same on the phone and the big
 *            monitor. Every item_id must be a real piece; at least one.
 *   picture  composed on the device (composeOutfit), uploaded once, under
 *            outfits/{id}/picture-{suffix}.{ext} — a new suffix per re-save.
 *            Null for an outfit Jay saved: the room composes it on first open.
 *   bands    never stored — worked out from the pieces, so a retag follows.
 *
 * Elle's rulings (5 Nov): an outfit with a gone piece (archived, donate, bin)
 * stays visible with that piece greyed, and is never suggested; a piece in an
 * outfit can't be deleted, only archived (the template's rule).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { BANDS, OCCASIONS, isWardrobeId, type ItemRow } from "./rules";
import type { PhotoBucket } from "./store";
import type { Category, Kind } from "./categories";

export type Placement = { item_id: string; x: number; y: number; scale: number };

export type OutfitRow = {
	id: string;
	created_at: string;
	updated_at: string;
	name: string;
	occasions: string[];
	notes: string | null;
	layout: Placement[];
	picture_key: string | null;
	last_worn: string | null;
	saved_by: "elle" | "jay";
};

export type OutfitFields = Partial<Pick<OutfitRow, "name" | "occasions" | "notes" | "layout" | "last_worn">>;
export type PictureUpload = { ext: string; type: string; bytes: ArrayBuffer };

/** The picture's accepted types → stored extension. */
export const PICTURE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/webp": "webp", "image/png": "png" };

/** At most this many pieces on one canvas. */
export const LAYOUT_MAX = 16;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * The template's cleanLayout, stricter: well-formed placements only, sane numbers,
 * every piece real and once only, at least one.
 */
export function cleanLayout(
	v: unknown,
	realIds: ReadonlySet<string>,
): { ok: true; layout: Placement[] } | { ok: false; error: string } {
	if (!Array.isArray(v)) return { ok: false, error: "layout must be a list of placements." };
	const out: Placement[] = [];
	const seen = new Set<string>();
	for (const raw of v) {
		const p = (raw ?? {}) as Record<string, unknown>;
		const id = p.item_id;
		if (!isWardrobeId(id)) return { ok: false, error: "Each placement needs an item_id." };
		if (!realIds.has(id)) return { ok: false, error: "That outfit has a piece that doesn't exist." };
		if (seen.has(id)) continue;
		seen.add(id);
		out.push({
			item_id: id,
			x: clamp(Number(p.x) || 0, -0.5, 1.5),
			y: clamp(Number(p.y) || 0, -0.5, 1.5),
			scale: clamp(Number(p.scale) || 0.3, 0.05, 1.5),
		});
	}
	if (!out.length) return { ok: false, error: "Put at least one piece on the canvas." };
	if (out.length > LAYOUT_MAX) return { ok: false, error: `That's more than ${LAYOUT_MAX} pieces on one canvas.` };
	return { ok: true, layout: out };
}

/** Validates a create (`partial` false: name and layout required) or an edit. */
export function checkOutfit(
	body: Record<string, unknown>,
	partial: boolean,
	realIds: ReadonlySet<string>,
): { ok: true; fields: OutfitFields } | { ok: false; error: string } {
	const f: OutfitFields = {};
	const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
	if (has("name") || !partial) {
		const n = typeof body.name === "string" ? body.name.trim() : "";
		if (!n) return { ok: false, error: "An outfit needs a name." };
		if (n.length > 80) return { ok: false, error: "That name is longer than 80 characters." };
		f.name = n;
	}
	if (has("occasions")) {
		if (!Array.isArray(body.occasions)) return { ok: false, error: "occasions must be a list." };
		const out: string[] = [];
		for (const o of body.occasions) {
			if (typeof o !== "string" || !(OCCASIONS as readonly string[]).includes(o)) return { ok: false, error: `"${String(o)}" isn't one of the occasions.` };
			if (!out.includes(o)) out.push(o);
		}
		f.occasions = out;
	}
	if (has("notes")) {
		if (body.notes !== null && typeof body.notes !== "string") return { ok: false, error: "notes must be text." };
		const t = typeof body.notes === "string" ? body.notes.trim() : "";
		if (t.length > 2000) return { ok: false, error: "notes is longer than 2000 characters." };
		f.notes = t || null;
	}
	// The undo for "Wore this" (5 Nov 2026): put back what it was — a day, or nothing.
	if (has("last_worn")) {
		if (body.last_worn !== null && (typeof body.last_worn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.last_worn))) {
			return { ok: false, error: "last_worn is a date (YYYY-MM-DD) or nothing." };
		}
		f.last_worn = body.last_worn as string | null;
	}
	if (has("layout") || !partial) {
		const l = cleanLayout(body.layout, realIds);
		if (!l.ok) return l;
		f.layout = l.layout;
	}
	return { ok: true, fields: f };
}

/** Donate, bin or archived: the piece isn't coming along any more. */
export const isGone = (i: Pick<ItemRow, "archived" | "fate">) => i.archived || i.fate === "donate" || i.fate === "bin";

/** The outfit's pieces in layout order; a missing id (shouldn't happen) is skipped. */
export function piecesOf(o: Pick<OutfitRow, "layout">, byId: ReadonlyMap<string, ItemRow>): ItemRow[] {
	return o.layout.map((p) => byId.get(p.item_id)).filter((i): i is ItemRow => !!i);
}

const WEATHER = BANDS.filter((b) => b !== "away");

/**
 * The bands an outfit suits: those every piece suits (a piece with no
 * weather tags suits any). Away counts only if every piece carries it.
 */
export function outfitBands(pieces: Pick<ItemRow, "bands">[]): string[] {
	if (!pieces.length) return [];
	const weather = WEATHER.filter((b) => pieces.every((p) => !p.bands.some((x) => x !== "away") || p.bands.includes(b)));
	const allUntagged = pieces.every((p) => !p.bands.some((x) => x !== "away"));
	const away = pieces.every((p) => p.bands.includes("away"));
	return [...(allUntagged ? [] : weather), ...(away ? ["away"] : [])];
}

// ── Jay's outfits: laid out by slot ─────────────────────────────────────────

/** Where each kind of piece sits when Jay saves an outfit, and how big. Back to front by `z`. */
const AUTO: Record<string, { x: number; y: number; scale: number; z: number }> = {
	jackets: { x: 0.5, y: 0.3, scale: 0.62, z: 0 },
	jumpers: { x: 0.5, y: 0.3, scale: 0.58, z: 0 },
	tshirts: { x: 0.5, y: 0.3, scale: 0.52, z: 1 },
	tops: { x: 0.5, y: 0.3, scale: 0.52, z: 1 },
	polos: { x: 0.5, y: 0.3, scale: 0.52, z: 1 },
	shirts: { x: 0.5, y: 0.3, scale: 0.52, z: 1 },
	loungewear: { x: 0.5, y: 0.4, scale: 0.55, z: 1 },
	dresses: { x: 0.5, y: 0.45, scale: 0.6, z: 2 },
	playsuits: { x: 0.5, y: 0.45, scale: 0.6, z: 2 },
	jeans: { x: 0.5, y: 0.66, scale: 0.42, z: 2 },
	trousers: { x: 0.5, y: 0.66, scale: 0.42, z: 2 },
	shorts: { x: 0.5, y: 0.66, scale: 0.4, z: 2 },
	skirts: { x: 0.5, y: 0.66, scale: 0.42, z: 2 },
	trainers: { x: 0.5, y: 0.9, scale: 0.28, z: 3 },
	sandals: { x: 0.5, y: 0.9, scale: 0.28, z: 3 },
	boots: { x: 0.5, y: 0.88, scale: 0.3, z: 3 },
	bags: { x: 0.85, y: 0.62, scale: 0.26, z: 4 },
	accessories: { x: 0.15, y: 0.62, scale: 0.2, z: 4 },
	jewellery: { x: 0.15, y: 0.4, scale: 0.16, z: 4 },
	socks: { x: 0.2, y: 0.9, scale: 0.16, z: 4 },
	swimwear: { x: 0.5, y: 0.45, scale: 0.5, z: 2 },
};

/** A category Elle added sits where its kind does. */
const KIND_SPOT: Record<Kind, string> = {
	top: "tops", bottom: "trousers", dress: "dresses", layer: "jackets", shoes: "trainers", loungewear: "loungewear", other: "accessories",
};

/** A tidy flat-lay by slot; two pieces in one spot step sideways. Elle can rearrange it. */
export function autoLayout(pieces: Pick<ItemRow, "id" | "category">[], cats: readonly Category[] = []): Placement[] {
	const kindSpot = (c: string) => {
		const kind = cats.find((x) => x.value === c)?.kind;
		return kind ? AUTO[KIND_SPOT[kind]] : undefined;
	};
	const placed = pieces.map((p, i) => ({ p, i, at: AUTO[p.category] ?? kindSpot(p.category) ?? { x: 0.5, y: 0.5, scale: 0.4, z: 2 } }));
	placed.sort((a, b) => a.at.z - b.at.z || a.i - b.i);
	const used = new Map<string, number>();
	return placed.map(({ p, at }) => {
		const spot = `${at.x},${at.y}`;
		const n = used.get(spot) ?? 0;
		used.set(spot, n + 1);
		const nudge = n === 0 ? 0 : (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 0.16;
		return { item_id: p.id, x: clamp(at.x + nudge, 0.05, 0.95), y: at.y, scale: at.scale };
	});
}

// ── The store ───────────────────────────────────────────────────────────────

const TABLE = "wardrobe_outfits";
const suffix = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);

export const pictureKey = (id: string, ext: string) => `outfits/${id}/picture-${suffix()}.${ext}`;

async function drop(bucket: PhotoBucket, key: string | null) {
	if (!key) return;
	try {
		await bucket.delete(key);
	} catch (e) {
		console.error("wardrobe: couldn't delete an outfit picture", key, (e as Error).message);
	}
}

async function putPicture(bucket: PhotoBucket, id: string, pic: PictureUpload): Promise<string> {
	const key = pictureKey(id, pic.ext);
	try {
		await bucket.put(key, pic.bytes, { httpMetadata: { contentType: pic.type } });
	} catch (e) {
		throw new Error(`Couldn't store the picture: ${(e as Error).message}`);
	}
	return key;
}

export async function listOutfits(db: SupabaseClient): Promise<OutfitRow[]> {
	const { data, error } = await db.from(TABLE).select("*").order("created_at", { ascending: false });
	if (error) throw new Error(error.message);
	return (data ?? []) as OutfitRow[];
}

export async function getOutfit(db: SupabaseClient, id: string): Promise<OutfitRow | null> {
	const { data, error } = await db.from(TABLE).select("*").eq("id", id).maybeSingle();
	if (error) throw new Error(error.message);
	return (data as OutfitRow | null) ?? null;
}

/** The outfits a piece is in (the delete guard, and "In outfits" on the piece). */
export async function outfitsWith(db: SupabaseClient, itemId: string): Promise<Pick<OutfitRow, "id" | "name">[]> {
	const { data, error } = await db.from(TABLE).select("id, name").contains("layout", [{ item_id: itemId }]);
	if (error) throw new Error(error.message);
	return (data ?? []) as Pick<OutfitRow, "id" | "name">[];
}

export async function createOutfit(
	db: SupabaseClient,
	bucket: PhotoBucket,
	fields: OutfitFields,
	picture: PictureUpload | null,
	savedBy: "elle" | "jay" = "elle",
): Promise<OutfitRow> {
	const id = crypto.randomUUID();
	const key = picture ? await putPicture(bucket, id, picture) : null;
	const { data, error } = await db
		.from(TABLE)
		.insert({ id, ...fields, picture_key: key, saved_by: savedBy })
		.select("*")
		.single();
	if (error || !data) {
		await drop(bucket, key);
		throw new Error(error?.message ?? "The outfit wasn't saved.");
	}
	return data as OutfitRow;
}

/** Edits an outfit. A new picture replaces the old, which goes once the row points at the new. */
export async function updateOutfit(
	db: SupabaseClient,
	bucket: PhotoBucket,
	id: string,
	fields: OutfitFields,
	picture: PictureUpload | null,
): Promise<OutfitRow | null> {
	const before = await getOutfit(db, id);
	if (!before) return null;
	const key = picture ? await putPicture(bucket, id, picture) : null;
	const { data, error } = await db
		.from(TABLE)
		.update({ ...fields, ...(key ? { picture_key: key } : {}), updated_at: new Date().toISOString() })
		.eq("id", id)
		.select("*")
		.single();
	if (error || !data) {
		await drop(bucket, key);
		throw new Error(error?.message ?? "The outfit wasn't saved.");
	}
	if (key) await drop(bucket, before.picture_key);
	return data as OutfitRow;
}

/**
 * "Wore this" on an outfit: stamps the outfit and every piece in it with the
 * day. A later stamp is never moved back. Returns the outfit as held.
 */
export async function stampOutfitWorn(db: SupabaseClient, id: string, day: string): Promise<OutfitRow | null> {
	const before = await getOutfit(db, id);
	if (!before) return null;
	const ids = before.layout.map((p) => p.item_id);
	if (ids.length) {
		const { error } = await db
			.from("wardrobe_items")
			.update({ last_worn: day, updated_at: new Date().toISOString() })
			.in("id", ids)
			.or(`last_worn.is.null,last_worn.lt.${day}`);
		if (error) throw new Error(error.message);
	}
	if (before.last_worn && before.last_worn >= day) return before;
	const { data, error } = await db
		.from(TABLE)
		.update({ last_worn: day, updated_at: new Date().toISOString() })
		.eq("id", id)
		.select("*")
		.single();
	if (error || !data) throw new Error(error?.message ?? "Couldn't mark it worn.");
	return data as OutfitRow;
}

/** Deletes the outfit and its picture. Never touches its pieces. */
export async function deleteOutfit(db: SupabaseClient, bucket: PhotoBucket, id: string): Promise<boolean> {
	const before = await getOutfit(db, id);
	if (!before) return false;
	const { error } = await db.from(TABLE).delete().eq("id", id);
	if (error) throw new Error(error.message);
	await drop(bucket, before.picture_key);
	return true;
}
