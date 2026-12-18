/**
 * The Dressing Room's table and bucket: reads and writes.
 *
 * One module, the Kitchen's pattern, so stage 2's Jay tools call the same
 * functions the routes do. No cache: a few hundred rows at most, and after a
 * write the next read must show it. Writes return the row as held.
 *
 * Photos: R2 first, then the row. A failed row write deletes the objects it
 * just wrote, so the bucket never fills with orphans; a replaced photo's old
 * objects are deleted only once the row points at the new ones.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { photoKey, type ItemFields, type ItemRow, type PhotoSlot } from "./rules";

/** Just the slice of R2Bucket the store uses (a fake stands in for tests). */
export type PhotoBucket = Pick<R2Bucket, "put" | "delete">;

export type PhotoUpload = { slot: PhotoSlot; ext: string; type: string; bytes: ArrayBuffer };

const TABLE = "wardrobe_items";

/** A short random tag for a key, so a re-shoot never reuses a cached URL. */
const suffix = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);

const keysOf = (r: Pick<ItemRow, "photo_key" | "cutout_key" | "thumb_key">) =>
	[r.photo_key, r.cutout_key, r.thumb_key].filter((k): k is string => !!k);

async function dropKeys(bucket: PhotoBucket, keys: string[]) {
	if (keys.length === 0) return;
	try {
		await bucket.delete(keys);
	} catch (e) {
		// Never fail the user's action over a cleanup; say so in the log.
		console.error("wardrobe: couldn't delete R2 objects", keys, (e as Error).message);
	}
}

async function putPhotos(bucket: PhotoBucket, id: string, photos: PhotoUpload[]) {
	const keys: Partial<Record<PhotoSlot, string>> = {};
	const written: string[] = [];
	try {
		for (const p of photos) {
			const key = photoKey(id, p.slot, p.ext, suffix());
			await bucket.put(key, p.bytes, { httpMetadata: { contentType: p.type } });
			keys[p.slot] = key;
			written.push(key);
		}
	} catch (e) {
		await dropKeys(bucket, written);
		throw new Error(`Couldn't store the photo: ${(e as Error).message}`);
	}
	return {
		row: { photo_key: keys.original ?? null, cutout_key: keys.cutout ?? null, thumb_key: keys.thumb ?? null },
		written,
	};
}

export async function listItems(db: SupabaseClient): Promise<ItemRow[]> {
	const { data, error } = await db.from(TABLE).select("*").order("created_at", { ascending: false });
	if (error) throw new Error(error.message);
	return (data ?? []) as ItemRow[];
}

export async function getItem(db: SupabaseClient, id: string): Promise<ItemRow | null> {
	const { data, error } = await db.from(TABLE).select("*").eq("id", id).maybeSingle();
	if (error) throw new Error(error.message);
	return (data as ItemRow | null) ?? null;
}

export async function createItem(
	db: SupabaseClient,
	bucket: PhotoBucket,
	fields: ItemFields,
	photos: PhotoUpload[] = [],
): Promise<ItemRow> {
	const id = crypto.randomUUID();
	const stored = photos.length ? await putPhotos(bucket, id, photos) : null;
	const { data, error } = await db
		.from(TABLE)
		.insert({ id, ...fields, ...(stored?.row ?? {}) })
		.select("*")
		.single();
	if (error || !data) {
		if (stored) await dropKeys(bucket, stored.written);
		throw new Error(error?.message ?? "The piece wasn't saved.");
	}
	return data as ItemRow;
}

/**
 * Edits a piece. With `photos`, its photo set is replaced as a whole (a
 * re-shoot, or a first photo for a piece that had none): the new objects go
 * in, the row moves to them, then the old ones go.
 */
export async function updateItem(
	db: SupabaseClient,
	bucket: PhotoBucket,
	id: string,
	fields: ItemFields,
	photos?: PhotoUpload[],
): Promise<ItemRow | null> {
	const before = await getItem(db, id);
	if (!before) return null;
	const stored = photos && photos.length ? await putPhotos(bucket, id, photos) : null;
	const { data, error } = await db
		.from(TABLE)
		.update({ ...fields, ...(stored?.row ?? {}), updated_at: new Date().toISOString() })
		.eq("id", id)
		.select("*")
		.single();
	if (error || !data) {
		if (stored) await dropKeys(bucket, stored.written);
		throw new Error(error?.message ?? "The piece wasn't saved.");
	}
	if (stored) await dropKeys(bucket, keysOf(before));
	return data as ItemRow;
}

/** "Wore this": stamps the day. Tapping again the same day changes nothing. */
export async function stampWorn(db: SupabaseClient, id: string, day: string): Promise<ItemRow | null> {
	const before = await getItem(db, id);
	if (!before) return null;
	if (before.last_worn === day) return before;
	const { data, error } = await db
		.from(TABLE)
		.update({ last_worn: day, updated_at: new Date().toISOString() })
		.eq("id", id)
		.select("*")
		.single();
	if (error || !data) throw new Error(error?.message ?? "Couldn't mark it worn.");
	return data as ItemRow;
}

/** Deletes the row, then its photos. */
export async function deleteItem(db: SupabaseClient, bucket: PhotoBucket, id: string): Promise<boolean> {
	const before = await getItem(db, id);
	if (!before) return false;
	const { error } = await db.from(TABLE).delete().eq("id", id);
	if (error) throw new Error(error.message);
	await dropKeys(bucket, keysOf(before));
	return true;
}
