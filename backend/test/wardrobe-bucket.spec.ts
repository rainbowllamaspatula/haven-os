import { describe, expect, it } from "vitest";
import { wardrobePhotos } from "../src/this-house";

/** A bucket that remembers what's in it. */
function pretendBucket() {
	const held = new Map<string, string>();
	const bucket = {
		get: async (key: string) => (held.has(key) ? { key, text: async () => held.get(key) } : null),
		put: async (key: string, value: string) => void held.set(key, value),
		delete: async (keys: string | string[]) => {
			for (const k of Array.isArray(keys) ? keys : [keys]) held.delete(k);
		},
	};
	return { held, bucket: bucket as unknown as R2Bucket };
}

describe("the Dressing Room's pictures", () => {
	it("live in a folder of the Gallery's bucket, so the room never needs a bucket of its own", async () => {
		const { held, bucket } = pretendBucket();
		const photos = wardrobePhotos({ GALLERY: bucket });
		await photos.put("items/a/original.webp", "a picture" as never);
		await photos.put("items/a/thumb.jpg", "a thumb" as never);
		expect([...held.keys()]).toEqual(["wardrobe/items/a/original.webp", "wardrobe/items/a/thumb.jpg"]);
		expect(await ((await photos.get("items/a/thumb.jpg")) as unknown as { text: () => Promise<string> }).text()).toBe("a thumb");
		await photos.delete(["items/a/original.webp", "items/a/thumb.jpg"]);
		expect(held.size).toBe(0);
	});

	it("never reach the Gallery's own pictures", async () => {
		const { held, bucket } = pretendBucket();
		held.set("images/one.png", "the Gallery's");
		const photos = wardrobePhotos({ GALLERY: bucket });
		expect(await photos.get("images/one.png")).toBeNull();
		await photos.delete("images/one.png");
		expect(held.get("images/one.png")).toBe("the Gallery's");
	});
});
