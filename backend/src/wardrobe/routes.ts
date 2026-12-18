/**
 * /api/wardrobe/* — the Dressing Room's door (session-gated like every room;
 * network-only in the service worker like every /api/* route).
 *
 *   GET  /api/wardrobe/state             every piece (archived ones flagged), plus the category list
 *   POST /api/wardrobe/categories        { action: add|edit|remove, … } — Elle's list (categories.ts)
 *   POST /api/wardrobe/basic             the Basics drawer: create { label, qty?, notes? }
 *   POST /api/wardrobe/basic/{id}        edit { label?, qty?, notes?, position? }
 *   POST /api/wardrobe/basic/{id}/delete
 *   POST /api/wardrobe/item              create (multipart; photo optional)
 *   POST /api/wardrobe/item/{id}         edit fields (JSON) or fields + a new
 *                                        photo set (multipart)
 *   POST /api/wardrobe/item/{id}/worn    "Wore this" — stamps the house's today
 *   POST /api/wardrobe/item/{id}/delete  the row, then its photos
 *   POST /api/wardrobe/outfit            stage 3: create (multipart: fields + picture)
 *   POST /api/wardrobe/outfit/{id}       edit (JSON, or multipart with a new picture)
 *   POST /api/wardrobe/outfit/{id}/worn  stamps the outfit and every piece in it
 *   POST /api/wardrobe/outfit/{id}/delete  the outfit and its picture, never its pieces
 *   POST /api/wardrobe/trip              stage 4: create a trip (JSON)
 *   POST /api/wardrobe/trip/{id}         edit (JSON, or multipart with a new cover)
 *   POST /api/wardrobe/trip/{id}/(delete|copy|unpack)
 *   POST /api/wardrobe/trip/{id}/add     { item_ids?, outfit_id?, extras?, moving?, basics?: [{ id, qty }] }
 *   POST /api/wardrobe/entry/{id}        { packed?, qty?, position? }
 *   POST /api/wardrobe/entry/{id}/delete
 *   GET  /api/wardrobe/trip/{id}/forecast  the forecast strip (days in range, or why not)
 *   GET  /api/wardrobe/calendar-events   upcoming events for the trip link (read-only)
 *   GET  /api/wardrobe/file/{key}        a photo, outfit picture or trip cover from R2 (the only way out)
 *
 * A piece that's in an outfit can't be deleted (409, naming the outfits) —
 * only archived. the template's rule, settled in the stage 1 brief.
 *
 * Writes are all POST, like every room's (the Worker's CORS allows GET and
 * POST only, which the local sandbox's cross-origin dev server needs).
 *
 * Multipart bodies carry `fields` (JSON text) and up to three files:
 * `original` and `thumb` together, plus `cutout` when there is one. All the
 * image work (background removal, framing, the thumb) happens on the phone
 * before upload; the Worker checks types and sizes and stores the bytes.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
	FILE_KEY,
	PHOTO_MAX_BYTES,
	PHOTO_SLOTS,
	checkFields,
	isWardrobeId,
	perthToday,
	type PhotoSlot,
} from "./rules";
import {
	PICTURE_TYPES,
	checkOutfit,
	createOutfit,
	deleteOutfit,
	listOutfits,
	outfitsWith,
	stampOutfitWorn,
	updateOutfit,
	type PictureUpload,
} from "./outfits";
import { changeCategories, loadCategories } from "./categories";
import { checkBasic, createBasic, deleteBasic, listBasics, updateBasic } from "./basics";
import { createItem, deleteItem, getItem, listItems, stampWorn, updateItem, type PhotoUpload } from "./store";
import { clashes, movedResponse, wasOf } from "../changed";
import {
	addToTrip,
	checkEntry,
	checkExtra,
	checkTrip,
	copyTrip,
	createTrip,
	deleteEntry,
	deleteTrip,
	getTrip,
	listTrips,
	unpackTrip,
	upcomingEvents,
	updateEntry,
	updateTrip,
	type ExtraInput,
} from "./trips";
import { tripWeather } from "./trip-tools";
import { wardrobePhotos } from "../this-house";

type Headers = Record<string, string>;

/** The Worker env slice the room needs: what this house keeps its pictures in (a fake bucket stands in for tests). */
export type WardrobeEnv = Parameters<typeof wardrobePhotos>[0];

type Parsed = { ok: true; body: Record<string, unknown>; photos: PhotoUpload[] } | { ok: false; error: string };

async function readMultipart(request: Request): Promise<Parsed> {
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return { ok: false, error: "That upload couldn't be read." };
	}
	let body: Record<string, unknown> = {};
	const raw = form.get("fields");
	if (raw !== null) {
		try {
			body = JSON.parse(typeof raw === "string" ? raw : await raw.text()) ?? {};
		} catch {
			return { ok: false, error: "fields must be JSON." };
		}
	}
	const photos: PhotoUpload[] = [];
	for (const slot of Object.keys(PHOTO_SLOTS) as PhotoSlot[]) {
		const file = form.get(slot);
		if (file === null) continue;
		if (typeof file === "string") return { ok: false, error: `${slot} must be a file.` };
		const types = PHOTO_SLOTS[slot] as Record<string, string>;
		const ext = types[file.type];
		if (!ext) return { ok: false, error: `"${file.type || "unknown"}" isn't an accepted ${slot} type.` };
		if (file.size === 0) return { ok: false, error: `The ${slot} is empty.` };
		if (file.size > PHOTO_MAX_BYTES) {
			return { ok: false, error: `The ${slot} is ${(file.size / 1024 / 1024).toFixed(1)} MB; the cap is 10 MB.` };
		}
		photos.push({ slot, ext, type: file.type, bytes: await file.arrayBuffer() });
	}
	const has = (s: PhotoSlot) => photos.some((p) => p.slot === s);
	if (photos.length && !(has("original") && has("thumb"))) {
		return { ok: false, error: "A photo comes as an original and a thumb together." };
	}
	return { ok: true, body, photos };
}

const isMultipart = (request: Request) =>
	(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("multipart/form-data");

export async function handleWardrobe(
	request: Request,
	url: URL,
	env: WardrobeEnv,
	supabase: SupabaseClient,
	cors: Headers,
	now: () => Date = () => new Date(),
): Promise<Response | null> {
	if (!url.pathname.startsWith("/api/wardrobe/")) return null;
	const path = url.pathname.slice("/api/wardrobe/".length);
	const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
	const bad = (error: string, status = 400) => json({ ok: false, error }, status);

	try {
		// ── The one way a photo leaves the bucket ──────────────────────────────
		// Keys are unique per upload, so private immutable caching is safe (the
		// browser's own cache; the service worker never caches /api/*).
		if (path.startsWith("file/")) {
			if (request.method !== "GET") return null;
			const key = path.slice("file/".length);
			if (!FILE_KEY.test(key)) return bad("No such photo.", 404);
			const obj = await wardrobePhotos(env).get(key);
			if (!obj) return bad("No such photo.", 404);
			return new Response(obj.body, {
				headers: {
					...cors,
					"Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
					"Content-Length": String(obj.size),
					"Cache-Control": "private, max-age=31536000, immutable",
				},
			});
		}

		if (path === "state" && request.method === "GET") {
			const [items, outfits, trips, categories, basics] = await Promise.all([
				listItems(supabase),
				listOutfits(supabase),
				listTrips(supabase),
				loadCategories(supabase),
				listBasics(supabase),
			]);
			return json({ ok: true, items, outfits, trips, categories, basics, today: perthToday(now()) });
		}

		// ── The Basics drawer ──────────────────────────────────────────────────
		if (path === "basic" && request.method === "POST") {
			const parsed = await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const check = checkBasic(parsed.body, false);
			if (!check.ok) return bad(check.error);
			return json({ ok: true, basic: await createBasic(supabase, check.fields) });
		}
		const bm = /^basic\/([^/]+)(?:\/(delete))?$/.exec(path);
		if (bm && request.method === "POST") {
			if (!isWardrobeId(bm[1])) return bad("Nothing like that in the drawer.", 404);
			if (bm[2] === "delete") {
				return (await deleteBasic(supabase, bm[1])) ? json({ ok: true }) : bad("Nothing like that in the drawer.", 404);
			}
			const parsed = await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const check = checkBasic(parsed.body, true);
			if (!check.ok) return bad(check.error);
			const basic = await updateBasic(supabase, bm[1], check.fields);
			return basic ? json({ ok: true, basic }) : bad("Nothing like that in the drawer.", 404);
		}

		if (path === "categories" && request.method === "POST") {
			const parsed = await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const r = await changeCategories(supabase, parsed.body);
			if (!r.ok) return bad(r.error, r.status);
			return json({ ok: true, categories: r.categories, moved: r.moved, items: r.moved ? await listItems(supabase) : undefined });
		}

		if (path === "item" && request.method === "POST") {
			const parsed = isMultipart(request) ? await readMultipart(request) : await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const check = checkFields(parsed.body, false, (await loadCategories(supabase)).map((c) => c.value));
			if (!check.ok) return bad(check.error);
			const item = await createItem(supabase, wardrobePhotos(env), check.fields, parsed.photos);
			return json({ ok: true, item });
		}

		const m = /^item\/([^/]+)(?:\/(worn|delete))?$/.exec(path);
		if (m && request.method === "POST") {
			const id = m[1];
			if (!isWardrobeId(id)) return bad("No such piece.", 404);
			if (m[2] === "worn") {
				const item = await stampWorn(supabase, id, perthToday(now()));
				return item ? json({ ok: true, item }) : bad("No such piece.", 404);
			}
			if (m[2] === "delete") {
				const used = await outfitsWith(supabase, id);
				if (used.length) {
					const names = used.map((o) => `"${o.name}"`).join(", ");
					return bad(
						`This piece is in ${used.length === 1 ? "an outfit" : "outfits"}: ${names}. Archive it instead, or take it out of ${used.length === 1 ? "that outfit" : "those"} first.`,
						409,
					);
				}
				return (await deleteItem(supabase, wardrobePhotos(env), id)) ? json({ ok: true }) : bad("No such piece.", 404);
			}
			const parsed = isMultipart(request) ? await readMultipart(request) : await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const cats = parsed.body.category === undefined ? undefined : (await loadCategories(supabase)).map((c) => c.value);
			const check = checkFields(parsed.body, true, cats);
			if (!check.ok) return bad(check.error);
			// Changed while she had the form open? (changed.ts) What she started
			// from goes through the same check as what she is saving, so both are
			// compared with the piece like for like. Asked before any photo is
			// stored, so a refusal leaves nothing behind in the bucket.
			const was = wasOf(parsed.body);
			const started = was ? checkFields(was, true, cats) : null;
			if (started?.ok) {
				const current = await getItem(supabase, id);
				if (!current) return bad("No such piece.", 404);
				const moved = clashes(current as unknown as Record<string, unknown>, started.fields, check.fields);
				if (moved.length) return movedResponse("item", current, moved, cors);
			}
			const item = await updateItem(supabase, wardrobePhotos(env), id, check.fields, parsed.photos);
			return item ? json({ ok: true, item }) : bad("No such piece.", 404);
		}
		// ── Outfits (stage 3) ─────────────────────────────────────────────────
		if (path === "outfit" && request.method === "POST") {
			const parsed = await readOutfitBody(request);
			if (!parsed.ok) return bad(parsed.error);
			const real = new Set((await listItems(supabase)).map((i) => i.id));
			const check = checkOutfit(parsed.body, false, real);
			if (!check.ok) return bad(check.error);
			const outfit = await createOutfit(supabase, wardrobePhotos(env), check.fields, parsed.picture);
			return json({ ok: true, outfit });
		}

		const o = /^outfit\/([^/]+)(?:\/(worn|delete))?$/.exec(path);
		if (o && request.method === "POST") {
			const id = o[1];
			if (!isWardrobeId(id)) return bad("No such outfit.", 404);
			if (o[2] === "worn") {
				const outfit = await stampOutfitWorn(supabase, id, perthToday(now()));
				return outfit ? json({ ok: true, outfit, items: await listItems(supabase) }) : bad("No such outfit.", 404);
			}
			if (o[2] === "delete") {
				return (await deleteOutfit(supabase, wardrobePhotos(env), id)) ? json({ ok: true }) : bad("No such outfit.", 404);
			}
			const parsed = await readOutfitBody(request);
			if (!parsed.ok) return bad(parsed.error);
			const real = new Set((await listItems(supabase)).map((i) => i.id));
			const check = checkOutfit(parsed.body, true, real);
			if (!check.ok) return bad(check.error);
			const outfit = await updateOutfit(supabase, wardrobePhotos(env), id, check.fields, parsed.picture);
			return outfit ? json({ ok: true, outfit }) : bad("No such outfit.", 404);
		}
		// ── Trips (stage 4) ───────────────────────────────────────────────────
		if (path === "calendar-events" && request.method === "GET") {
			return json({ ok: true, events: await upcomingEvents(supabase, now()) });
		}

		if (path === "trip" && request.method === "POST") {
			const parsed = await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const check = checkTrip(parsed.body, false);
			if (!check.ok) return bad(check.error);
			return json({ ok: true, trip: await createTrip(supabase, check.fields) });
		}

		// A trip's forecast strip (read-only): the days in range, or why not.
		const tf = /^trip\/([^/]+)\/forecast$/.exec(path);
		if (tf && request.method === "GET") {
			if (!isWardrobeId(tf[1])) return bad("No such trip.", 404);
			const trip = await getTrip(supabase, tf[1]);
			if (!trip) return bad("No such trip.", 404);
			const w = await tripWeather(supabase, trip, now());
			return json({ ok: true, days: w.days, bands: w.bands, note: w.note });
		}

		const t = /^trip\/([^/]+)(?:\/(delete|copy|unpack|add))?$/.exec(path);
		if (t && request.method === "POST") {
			const id = t[1];
			if (!isWardrobeId(id)) return bad("No such trip.", 404);
			if (t[2] === "delete") return (await deleteTrip(supabase, wardrobePhotos(env), id)) ? json({ ok: true }) : bad("No such trip.", 404);
			if (t[2] === "copy") {
				const trip = await copyTrip(supabase, id);
				return trip ? json({ ok: true, trip }) : bad("No such trip.", 404);
			}
			if (t[2] === "unpack") {
				const trip = await unpackTrip(supabase, id);
				return trip ? json({ ok: true, trip }) : bad("No such trip.", 404);
			}
			if (t[2] === "add") {
				const parsed = await readJson(request);
				if (!parsed.ok) return bad(parsed.error);
				const b = parsed.body;
				const extras: ExtraInput[] = [];
				for (const x of Array.isArray(b.extras) ? b.extras : b.extra ? [b.extra] : []) {
					const c = checkExtra(x);
					if (!c.ok) return bad(c.error);
					extras.push(c.extra);
				}
				const item_ids = Array.isArray(b.item_ids) ? b.item_ids.filter((x): x is string => typeof x === "string") : [];
				const outfit_id = typeof b.outfit_id === "string" ? b.outfit_id : undefined;
				if (outfit_id && !isWardrobeId(outfit_id)) return bad("No such outfit.", 404);
				const basics = Array.isArray(b.basics)
					? b.basics.map((x) => ({ id: String((x as { id?: unknown })?.id ?? ""), qty: Number((x as { qty?: unknown })?.qty) }))
					: [];
				if (basics.some((x) => !isWardrobeId(x.id))) return bad("basics are drawer ids.");
				let r;
				try {
					r = await addToTrip(supabase, id, { item_ids, outfit_id, extras, moving: b.moving === true, basics });
				} catch (e) {
					return bad((e as Error).message);
				}
				return r ? json({ ok: true, ...r }) : bad("No such trip.", 404);
			}
			// An edit: JSON, or multipart with a new cover.
			let body: Record<string, unknown>;
			let cover: { ext: string; type: string; bytes: ArrayBuffer } | null = null;
			if (isMultipart(request)) {
				const o = await readOutfitBody(request);
				if (!o.ok) return bad(o.error);
				body = o.body;
				cover = o.picture;
			} else {
				const j = await readJson(request);
				if (!j.ok) return bad(j.error);
				body = j.body;
			}
			const check = checkTrip(body, true);
			if (!check.ok) return bad(check.error);
			// Changed while she had the form open? The same check as a piece's.
			const was = wasOf(body);
			const started = was ? checkTrip(was, true) : null;
			if (started?.ok) {
				const current = await getTrip(supabase, id);
				if (!current) return bad("No such trip.", 404);
				const moved = clashes(current as unknown as Record<string, unknown>, started.fields, check.fields);
				if (moved.length) return movedResponse("trip", current, moved, cors);
			}
			const trip = await updateTrip(supabase, wardrobePhotos(env), id, check.fields, cover);
			return trip ? json({ ok: true, trip }) : bad("No such trip.", 404);
		}

		const en = /^entry\/([^/]+)(\/delete)?$/.exec(path);
		if (en && request.method === "POST") {
			const id = en[1];
			if (!isWardrobeId(id)) return bad("No such line.", 404);
			if (en[2]) return (await deleteEntry(supabase, id)) ? json({ ok: true }) : bad("No such line.", 404);
			const parsed = await readJson(request);
			if (!parsed.ok) return bad(parsed.error);
			const check = checkEntry(parsed.body);
			if (!check.ok) return bad(check.error);
			const entry = await updateEntry(supabase, id, check.fields);
			return entry ? json({ ok: true, entry }) : bad("No such line.", 404);
		}
		return null;
	} catch (e) {
		return bad((e as Error).message, 500);
	}
}

async function readJson(request: Request): Promise<Parsed> {
	try {
		const body = (await request.json()) as unknown;
		if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Body must be a JSON object." };
		return { ok: true, body: body as Record<string, unknown>, photos: [] };
	} catch {
		return { ok: false, error: "Body must be JSON." };
	}
}

/** An outfit body: JSON, or multipart with `fields` and an optional `picture`. */
async function readOutfitBody(
	request: Request,
): Promise<{ ok: true; body: Record<string, unknown>; picture: PictureUpload | null } | { ok: false; error: string }> {
	if (!isMultipart(request)) {
		const j = await readJson(request);
		return j.ok ? { ok: true, body: j.body, picture: null } : j;
	}
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return { ok: false, error: "That upload couldn't be read." };
	}
	let body: Record<string, unknown> = {};
	const raw = form.get("fields");
	if (raw !== null) {
		try {
			body = JSON.parse(typeof raw === "string" ? raw : await raw.text()) ?? {};
		} catch {
			return { ok: false, error: "fields must be JSON." };
		}
	}
	const file = form.get("picture");
	if (file === null) return { ok: true, body, picture: null };
	if (typeof file === "string") return { ok: false, error: "picture must be a file." };
	const ext = PICTURE_TYPES[file.type];
	if (!ext) return { ok: false, error: `"${file.type || "unknown"}" isn't an accepted picture type.` };
	if (file.size === 0) return { ok: false, error: "The picture is empty." };
	if (file.size > PHOTO_MAX_BYTES) return { ok: false, error: "The picture is over the 10 MB cap." };
	return { ok: true, body, picture: { ext, type: file.type, bytes: await file.arrayBuffer() } };
}
