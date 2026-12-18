/**
 * The owner in their own clothes (7 Nov 2026): a Dressing Room outfit or
 * piece as the Gallery's one-off reference.
 *
 *   outfit:<name or id>  the outfit's composed picture (transparent webp)
 *   piece:<name or id>   the piece's shown photo (its cutout, or the original
 *                        when she chose that)
 *
 * The bytes come back with a note written from the catalogue — "Elle's own
 * outfit 'Friday Work': … She wears exactly these." — because the render pass
 * otherwise treats references as carrying no clothing. The note is the only
 * steering: the render pass's own text is untouched.
 *
 * The Gallery asks for it through the manifest (rooms.ts `reference`), so it
 * knows nothing of this room.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isGone, listOutfits, piecesOf } from "./outfits";
import type { ItemRow } from "./rules";
import { listItems } from "./store";
import { named } from "../house-place";
import { wardrobePhotos } from "../this-house";
import type { WardrobeEnv } from "./routes";
import type { WardrobeBucket } from "./bucket";

export const WARDROBE_REF_RX = /^(outfit|piece):\s*(.+)$/i;

/** The Gallery's one-off note cap (gallery.ts ONEOFF_NOTE_MAX). */
const NOTE_MAX = 300;

/** A word for a category, for the note ("polo", "jeans"). */
const KIND: Record<string, string> = {
	tshirts: "tee", tops: "top", polos: "polo", shirts: "shirt", jumpers: "jumper", jeans: "jeans",
	trousers: "trousers", shorts: "shorts", skirts: "skirt", dresses: "dress", playsuits: "playsuit",
	loungewear: "loungewear", jackets: "jacket", trainers: "shoes", sandals: "sandals", boots: "boots",
	bags: "bag", accessories: "accessory", jewellery: "jewellery", socks: "socks", swimwear: "swimwear",
};
const colourWord = (c: string) => (c === "lightblue" ? "light blue" : c);

/** "Faction Shirt (teal polo)". */
export function pieceWords(i: Pick<ItemRow, "name" | "category" | "colours">): string {
	const what = [i.colours.map(colourWord).join("/"), KIND[i.category] ?? i.category.replace(/-/g, " ")].filter(Boolean).join(" ");
	return `${i.name} (${what})`;
}

/** The note for an outfit, fitted under the cap: pieces drop from the end before the closing line does. */
export function outfitNote(name: string, pieces: Pick<ItemRow, "name" | "category" | "colours">[]): string {
	const head = named(`{user}'s own outfit "${name}": `);
	const tail = named(". {They} wears exactly these.");
	const words = pieces.map(pieceWords);
	for (let n = words.length; n > 0; n--) {
		const list = words.slice(0, n).join(", ") + (n < words.length ? `, and ${words.length - n} more` : "");
		const note = head + list + tail;
		if (note.length <= NOTE_MAX) return note;
	}
	return (head + tail.slice(2)).slice(0, NOTE_MAX);
}

export function pieceNote(i: Pick<ItemRow, "name" | "category" | "colours">): string {
	return named(`{user}'s own ${pieceWords(i)}. {They}'s wearing it.`).slice(0, NOTE_MAX);
}

/** Names close to what was asked, for an honest "no such" (contains, either way round). */
function closest(names: string[], q: string): string[] {
	const ql = q.toLowerCase();
	const near = names.filter((n) => n.toLowerCase().includes(ql) || ql.includes(n.toLowerCase()));
	return (near.length ? near : names).slice(0, 5);
}

function pick<T extends { id: string; name: string }>(rows: T[], ref: string): T | null | "many" {
	// Not isWardrobeId: as a type guard it narrows a string ref to never below.
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ref)) return rows.find((r) => r.id === ref) ?? null;
	const hits = rows.filter((r) => r.name.toLowerCase() === ref.toLowerCase());
	return hits.length === 1 ? hits[0] : hits.length > 1 ? "many" : null;
}

export type WardrobeRef = { ok: true; bytes: ArrayBuffer; type: string; note: string } | { ok: false; error: string };

const MEDIA: Record<string, string> = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" };

/** outfit:<name> / piece:<name> → the image bytes and the note. Never throws for a bad name. */
export async function wardrobeReference(
	env: Partial<WardrobeEnv>,
	supabase: SupabaseClient,
	source: string,
): Promise<WardrobeRef> {
	const m = WARDROBE_REF_RX.exec(source.trim());
	if (!m) return { ok: false, error: "a Dressing Room reference is outfit:<name> or piece:<name>" };
	// A house whose bucket isn't bound (a test, or an old deploy) has no pictures to give.
	const photos = wardrobePhotos(env as WardrobeEnv) as WardrobeBucket | undefined;
	if (!photos) return { ok: false, error: "this house has no Dressing Room" };
	const kind = m[1].toLowerCase();
	const ref = m[2].trim();
	const items = await listItems(supabase);

	let key: string | null;
	let note: string;
	if (kind === "outfit") {
		const outfits = await listOutfits(supabase);
		const o = pick(outfits, ref);
		if (o === "many") return { ok: false, error: `there's more than one outfit called "${ref}" — use its id` };
		if (!o) {
			const near = closest(outfits.map((x) => x.name), ref);
			return { ok: false, error: named(`no outfit "${ref}"${near.length ? ` ({they} has: ${near.join(", ")})` : " — {they} hasn't saved any outfits yet"}`) };
		}
		if (!o.picture_key) return { ok: false, error: `"${o.name}" has no picture yet — open it once in the Dressing Room and it makes one` };
		const byId = new Map(items.map((i) => [i.id, i]));
		key = o.picture_key;
		// A gone piece is still in the picture, so it stays in the note.
		note = outfitNote(o.name, piecesOf(o, byId));
	} else {
		const i = pick(items, ref);
		if (i === "many") return { ok: false, error: `there's more than one piece called "${ref}" — use its id` };
		if (!i) {
			const near = closest(items.filter((x) => !isGone(x)).map((x) => x.name), ref);
			return { ok: false, error: `no piece "${ref}"${near.length ? ` (close: ${near.join(", ")})` : ""}` };
		}
		key = i.prefer_original ? i.photo_key : (i.cutout_key ?? i.photo_key);
		if (!key) return { ok: false, error: `"${i.name}" has no photo yet` };
		note = pieceNote(i);
	}

	const obj = await photos.get(key);
	if (!obj) return { ok: false, error: "that picture isn't in the Dressing Room's bucket" };
	const ext = key.split(".").pop() ?? "";
	return { ok: true, bytes: await obj.arrayBuffer(), type: obj.httpMetadata?.contentType ?? MEDIA[ext] ?? "image/webp", note };
}
