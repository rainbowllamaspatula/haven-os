/**
 * Where the Dressing Room keeps its pictures. Each house says which bucket
 * (this-house.ts, wardrobePhotos): one of its own, or a folder in a bucket the
 * house already has, so a room never needs a new bucket to arrive.
 */

/** The slice of a bucket the room uses (a fake stands in for tests). */
export type WardrobeBucket = Pick<R2Bucket, "get" | "put" | "delete">;

/** A folder of a bucket, as a bucket: every key goes in under `folder/`. */
export function inFolder(bucket: WardrobeBucket, folder: string): WardrobeBucket {
	const at = (key: string) => `${folder}/${key}`;
	return {
		get: ((key: string, options?: R2GetOptions) => bucket.get(at(key), options)) as R2Bucket["get"],
		put: ((key: string, value: Parameters<R2Bucket["put"]>[1], options?: R2PutOptions) => bucket.put(at(key), value, options)) as R2Bucket["put"],
		delete: (keys: string | string[]) => bucket.delete(Array.isArray(keys) ? keys.map(at) : at(keys)),
	};
}
