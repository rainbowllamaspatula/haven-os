/**
 * The Dressing Room's packing lists (stage 4, 7 Nov 2026): the rules (pure,
 * tested) and the store, one module — the routes and Jay's tools call the
 * same functions. Built from the template's trips / trip_entries and its
 * trip-dates.ts, with our own plumbing.
 *
 *   a trip      name, dates, a place (geocoded once, the match named back),
 *               an optional calendar link by the event's STABLE source +
 *               source_id, notes, a cover; kind 'move' for the move.
 *   a line      a catalogue piece (once per trip; from_outfit_id remembers an
 *               outfit brought it) or an extra (label + kind + qty), each with
 *               a packed tick and a position.
 *
 * Elle's calls (7 Nov): extras are Toiletries · Meds · Electronics ·
 * Documents · Clothing (not in the catalogue) · Other; the move is a trip of
 * kind 'move' with "Add everything Moving with me"; a gone piece on a list
 * shows greyed. Deleting a piece removes its lines (the template's: a list is a plan).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { getOutfit, isGone } from "./outfits";
import { isWardrobeId, type ItemRow } from "./rules";
import { listItems, type PhotoBucket } from "./store";
import { listBasics } from "./basics";
import { dayOf, timeOf } from "../../../shared/place";

export const EXTRA_KINDS = ["toiletries", "meds", "electronics", "documents", "clothing", "other"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
export const TRIP_KINDS = ["trip", "move"] as const;

export type TripRow = {
	id: string;
	created_at: string;
	updated_at: string;
	name: string;
	kind: "trip" | "move";
	starts_on: string | null;
	ends_on: string | null;
	place: string | null;
	place_lat: number | null;
	place_lon: number | null;
	calendar_source: string | null;
	calendar_source_id: string | null;
	notes: string | null;
	cover_key: string | null;
};

export type EntryRow = {
	id: string;
	created_at: string;
	trip_id: string;
	item_id: string | null;
	label: string | null;
	from_outfit_id: string | null;
	extra_kind: ExtraKind | null;
	qty: number;
	packed: boolean;
	position: number;
	/** A line from the Basics drawer (an extra that remembers which basic). */
	basic_id: string | null;
};

/** A linked calendar event, as the trip shows it. */
export type LinkedEvent = { title: string; starts_on: string; ends_on: string } | { missing: true };
export type Trip = TripRow & { entries: EntryRow[]; linked_event: LinkedEvent | null };

export type TripFields = Partial<
	Pick<TripRow, "name" | "kind" | "starts_on" | "ends_on" | "place" | "place_lat" | "place_lon" | "calendar_source" | "calendar_source_id" | "notes">
>;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
type Check<T> = { ok: true; fields: T } | { ok: false; error: string };

/** Validates a trip create (`partial` false: a name) or edit. */
export function checkTrip(body: Record<string, unknown>, partial: boolean): Check<TripFields> {
	const f: TripFields = {};
	const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
	const text = (k: string, max: number): string | null | { error: string } => {
		const v = body[k];
		if (v === null || v === "") return null;
		if (typeof v !== "string") return { error: `${k} must be text.` };
		const t = v.trim();
		if (t.length > max) return { error: `${k} is longer than ${max} characters.` };
		return t || null;
	};
	if (has("name") || !partial) {
		const n = typeof body.name === "string" ? body.name.trim() : "";
		if (!n) return { ok: false, error: "A trip needs a name." };
		if (n.length > 80) return { ok: false, error: "That name is longer than 80 characters." };
		f.name = n;
	}
	if (has("kind")) {
		if (!(TRIP_KINDS as readonly unknown[]).includes(body.kind)) return { ok: false, error: "kind is trip or move." };
		f.kind = body.kind as TripRow["kind"];
	}
	for (const k of ["starts_on", "ends_on"] as const) {
		if (!has(k)) continue;
		const v = body[k];
		if (v !== null && v !== "" && (typeof v !== "string" || !YMD.test(v))) return { ok: false, error: `${k} is a date (YYYY-MM-DD) or nothing.` };
		f[k] = v ? (v as string) : null;
	}
	const s = f.starts_on, e = f.ends_on;
	if (s && e && e < s) return { ok: false, error: "The trip ends before it starts." };
	for (const [k, max] of [["place", 120], ["notes", 2000], ["calendar_source", 40], ["calendar_source_id", 200]] as const) {
		if (!has(k)) continue;
		const r = text(k, max);
		if (r && typeof r === "object") return { ok: false, error: r.error };
		f[k] = r as string | null;
	}
	if (has("place_lat") || has("place_lon")) {
		const lat = body.place_lat, lon = body.place_lon;
		if (lat === null && lon === null) {
			f.place_lat = null;
			f.place_lon = null;
		} else if (typeof lat !== "number" || typeof lon !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
			return { ok: false, error: "place_lat and place_lon come together, as numbers." };
		} else {
			f.place_lat = lat;
			f.place_lon = lon;
		}
	}
	if (has("calendar_source") !== has("calendar_source_id")) return { ok: false, error: "A calendar link needs both its source and its id." };
	return { ok: true, fields: f };
}

export type ExtraInput = { label: string; kind: ExtraKind; qty: number };

export function checkExtra(v: unknown): { ok: true; extra: ExtraInput } | { ok: false; error: string } {
	const o = (v ?? {}) as Record<string, unknown>;
	const label = typeof o.label === "string" ? o.label.trim() : "";
	if (!label) return { ok: false, error: "An extra needs a label." };
	if (label.length > 120) return { ok: false, error: "That label is longer than 120 characters." };
	const kind = typeof o.kind === "string" ? o.kind.toLowerCase() : "other";
	if (!(EXTRA_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `"${kind}" isn't one of: ${EXTRA_KINDS.join(", ")}.` };
	const qty = o.qty === undefined || o.qty === null ? 1 : Number(o.qty);
	if (!Number.isInteger(qty) || qty < 1 || qty > 99) return { ok: false, error: "qty is a whole number from 1 to 99." };
	return { ok: true, extra: { label, kind: kind as ExtraKind, qty } };
}

// ── Dates (the template's trip-dates.ts) ────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (d: string, withMonth: boolean) => `${Number(d.slice(8, 10))}${withMonth ? ` ${MONTHS[Number(d.slice(5, 7)) - 1]}` : ""}`;

/** "3–7 Nov", "3 Nov – 2 Dec", "from 3 Nov", "until 7 Nov", or "". */
export function tripDates(starts: string | null, ends: string | null): string {
	if (starts && ends) {
		if (starts === ends) return dm(starts, true);
		return starts.slice(0, 7) === ends.slice(0, 7) ? `${dm(starts, false)}–${dm(ends, true)}` : `${dm(starts, true)} – ${dm(ends, true)}`;
	}
	if (starts) return `from ${dm(starts, true)}`;
	if (ends) return `until ${dm(ends, true)}`;
	return "";
}

/** The dates a trip runs on: a linked event's, else its own. */
export function effectiveDates(t: Pick<Trip, "starts_on" | "ends_on" | "linked_event">): { starts: string | null; ends: string | null } {
	if (t.linked_event && !("missing" in t.linked_event)) return { starts: t.linked_event.starts_on, ends: t.linked_event.ends_on };
	return { starts: t.starts_on, ends: t.ends_on };
}

/** Upcoming and undated first (soonest first), then past (most recent first). */
export function sortTrips<T extends Pick<Trip, "starts_on" | "ends_on" | "linked_event" | "created_at">>(trips: T[], today: string): T[] {
	const d = (t: T) => effectiveDates(t);
	const isPast = (t: T) => {
		const end = d(t).ends ?? d(t).starts;
		return !!end && end < today;
	};
	const up = trips.filter((t) => !isPast(t)).sort((a, b) => (d(a).starts ?? "9999").localeCompare(d(b).starts ?? "9999") || b.created_at.localeCompare(a.created_at));
	const past = trips.filter(isPast).sort((a, b) => (d(b).starts ?? "").localeCompare(d(a).starts ?? ""));
	return [...up, ...past];
}

/** Every day from start to end, inclusive (at most 60). */
export function tripDays(starts: string, ends: string): string[] {
	const out: string[] = [];
	let t = Date.parse(`${starts}T00:00:00Z`);
	const end = Date.parse(`${ends}T00:00:00Z`);
	while (t <= end && out.length < 60) {
		out.push(new Date(t).toISOString().slice(0, 10));
		t += 86_400_000;
	}
	return out;
}

export const packedCount = (entries: Pick<EntryRow, "packed">[]) => entries.filter((e) => e.packed).length;

// ── The store ───────────────────────────────────────────────────────────────

const TRIPS = "wardrobe_trips";
const ENTRIES = "wardrobe_trip_entries";

/** Calendar rows, as the link picker and the linked dates read them (house days). */
export type CalendarEvent = { source: string; source_id: string; title: string; starts_on: string; ends_on: string; time: string | null };

function eventOf(r: { source: string; source_id: string; title: string; starts_at: string; ends_at: string | null; is_datetime: boolean }): CalendarEvent {
	const starts = dayOf(r.starts_at);
	// An all-day event's end is exclusive (midnight after the last day).
	const endIso = r.ends_at ?? r.starts_at;
	const ends = r.is_datetime ? dayOf(endIso) : dayOf(new Date(Date.parse(endIso) - 1).toISOString());
	return {
		source: r.source,
		source_id: r.source_id,
		title: r.title,
		starts_on: starts,
		ends_on: ends < starts ? starts : ends,
		time: r.is_datetime ? timeOf(r.starts_at) : null,
	};
}

/** Her own calendar's upcoming events (the link picker): read-only, the mirror's gcal rows. */
export async function upcomingEvents(db: SupabaseClient, now = new Date(), limit = 60): Promise<CalendarEvent[]> {
	const { data, error } = await db
		.from("calendar_mirror")
		.select("source, source_id, title, starts_at, ends_at, is_datetime")
		.eq("source", "gcal")
		.gte("starts_at", new Date(now.getTime() - 86_400_000).toISOString())
		.order("starts_at", { ascending: true })
		.limit(limit);
	if (error) throw new Error(error.message);
	return (data ?? []).map(eventOf);
}

async function linkedEvents(db: SupabaseClient, trips: TripRow[]): Promise<Map<string, CalendarEvent>> {
	const ids = [...new Set(trips.filter((t) => t.calendar_source_id).map((t) => t.calendar_source_id!))];
	if (!ids.length) return new Map();
	const { data, error } = await db
		.from("calendar_mirror")
		.select("source, source_id, title, starts_at, ends_at, is_datetime")
		.in("source_id", ids);
	if (error) throw new Error(error.message);
	return new Map((data ?? []).map((r) => [`${r.source}:${r.source_id}`, eventOf(r)]));
}

function withLinks(trips: TripRow[], entries: EntryRow[], links: Map<string, CalendarEvent>): Trip[] {
	const by = new Map<string, EntryRow[]>();
	for (const e of entries) by.set(e.trip_id, [...(by.get(e.trip_id) ?? []), e]);
	return trips.map((t) => {
		let linked: LinkedEvent | null = null;
		if (t.calendar_source && t.calendar_source_id) {
			const ev = links.get(`${t.calendar_source}:${t.calendar_source_id}`);
			linked = ev ? { title: ev.title, starts_on: ev.starts_on, ends_on: ev.ends_on } : { missing: true };
		}
		return { ...t, entries: (by.get(t.id) ?? []).sort((a, b) => a.position - b.position), linked_event: linked };
	});
}

export async function listTrips(db: SupabaseClient): Promise<Trip[]> {
	const [t, e] = await Promise.all([
		db.from(TRIPS).select("*").order("created_at", { ascending: false }),
		db.from(ENTRIES).select("*").order("position", { ascending: true }),
	]);
	if (t.error) throw new Error(t.error.message);
	if (e.error) throw new Error(e.error.message);
	const trips = (t.data ?? []) as TripRow[];
	return withLinks(trips, (e.data ?? []) as EntryRow[], await linkedEvents(db, trips));
}

export async function getTrip(db: SupabaseClient, id: string): Promise<Trip | null> {
	const { data, error } = await db.from(TRIPS).select("*").eq("id", id).maybeSingle();
	if (error) throw new Error(error.message);
	if (!data) return null;
	const e = await db.from(ENTRIES).select("*").eq("trip_id", id).order("position", { ascending: true });
	if (e.error) throw new Error(e.error.message);
	const trip = data as TripRow;
	return withLinks([trip], (e.data ?? []) as EntryRow[], await linkedEvents(db, [trip]))[0];
}

const suffix = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
export type CoverUpload = { ext: string; type: string; bytes: ArrayBuffer };

async function drop(bucket: PhotoBucket, key: string | null) {
	if (!key) return;
	try {
		await bucket.delete(key);
	} catch (e) {
		console.error("wardrobe: couldn't delete a trip cover", key, (e as Error).message);
	}
}

export async function createTrip(db: SupabaseClient, fields: TripFields): Promise<Trip> {
	const { data, error } = await db.from(TRIPS).insert(fields).select("*").single();
	if (error || !data) throw new Error(error?.message ?? "The trip wasn't saved.");
	return { ...(data as TripRow), entries: [], linked_event: null };
}

/** Edits a trip; a new cover replaces the old, which goes once the row points at the new. */
export async function updateTrip(db: SupabaseClient, bucket: PhotoBucket, id: string, fields: TripFields, cover: CoverUpload | null): Promise<Trip | null> {
	const before = await getTrip(db, id);
	if (!before) return null;
	let key: string | null = null;
	if (cover) {
		key = `trips/${id}/cover-${suffix()}.${cover.ext}`;
		await bucket.put(key, cover.bytes, { httpMetadata: { contentType: cover.type } });
	}
	const { error } = await db
		.from(TRIPS)
		.update({ ...fields, ...(key ? { cover_key: key } : {}), updated_at: new Date().toISOString() })
		.eq("id", id);
	if (error) {
		await drop(bucket, key);
		throw new Error(error.message);
	}
	if (key) await drop(bucket, before.cover_key);
	return getTrip(db, id);
}

export async function deleteTrip(db: SupabaseClient, bucket: PhotoBucket, id: string): Promise<boolean> {
	const before = await getTrip(db, id);
	if (!before) return false;
	const { error } = await db.from(TRIPS).delete().eq("id", id);
	if (error) throw new Error(error.message);
	await drop(bucket, before.cover_key);
	return true;
}

/** A fresh, unpacked copy (the template's). The cover isn't copied — it recomposes. */
export async function copyTrip(db: SupabaseClient, id: string): Promise<Trip | null> {
	const src = await getTrip(db, id);
	if (!src) return null;
	const { data, error } = await db
		.from(TRIPS)
		.insert({ name: `${src.name} (copy)`.slice(0, 80), kind: src.kind, place: src.place, place_lat: src.place_lat, place_lon: src.place_lon, notes: src.notes })
		.select("*")
		.single();
	if (error || !data) throw new Error(error?.message ?? "The copy wasn't saved.");
	const copy = data as TripRow;
	if (src.entries.length) {
		const rows = src.entries.map((e) => ({
			trip_id: copy.id, item_id: e.item_id, label: e.label, from_outfit_id: e.from_outfit_id,
			extra_kind: e.extra_kind, qty: e.qty, packed: false, position: e.position,
		}));
		const ins = await db.from(ENTRIES).insert(rows);
		if (ins.error) throw new Error(ins.error.message);
	}
	return getTrip(db, copy.id);
}

export async function unpackTrip(db: SupabaseClient, id: string): Promise<Trip | null> {
	const { error } = await db.from(ENTRIES).update({ packed: false }).eq("trip_id", id);
	if (error) throw new Error(error.message);
	return getTrip(db, id);
}

/** A basic from the drawer, and how many to pack (1–99). */
export type BasicPick = { id: string; qty: number };
export type AddInput = { item_ids?: string[]; outfit_id?: string; extras?: ExtraInput[]; moving?: boolean; basics?: BasicPick[] };
export type AddResult = { trip: Trip; added: number; already: string[] };

/**
 * Adds to a list: pieces (once per trip — ones already there are skipped and
 * named back), every piece in an outfit (remembering the outfit), extras, or
 * — for the move — every keep and maybe piece not yet on it.
 */
export async function addToTrip(db: SupabaseClient, tripId: string, input: AddInput): Promise<AddResult | null> {
	const trip = await getTrip(db, tripId);
	if (!trip) return null;
	const items = await listItems(db);
	const byId = new Map(items.map((i) => [i.id, i]));
	const onList = new Set(trip.entries.filter((e) => e.item_id).map((e) => e.item_id!));
	let position = trip.entries.reduce((m, e) => Math.max(m, e.position), -1) + 1;
	const rows: Record<string, unknown>[] = [];
	const already: string[] = [];

	const addPiece = (id: string, fromOutfit: string | null) => {
		const item = byId.get(id);
		if (!item) throw new Error("That's a piece that doesn't exist.");
		if (onList.has(id)) {
			already.push(item.name);
			return;
		}
		onList.add(id);
		rows.push({ trip_id: tripId, item_id: id, from_outfit_id: fromOutfit, position: position++ });
	};

	for (const id of input.item_ids ?? []) {
		if (!isWardrobeId(id)) throw new Error("item_ids are piece ids.");
		addPiece(id, null);
	}
	if (input.outfit_id) {
		const o = await getOutfit(db, input.outfit_id);
		if (!o) throw new Error("No such outfit.");
		for (const p of o.layout) addPiece(p.item_id, o.id);
	}
	if (input.moving) {
		const moving = items
			.filter((i: ItemRow) => !isGone(i) && (i.fate === "keep" || i.fate === "maybe"))
			.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
		for (const i of moving) if (!onList.has(i.id)) addPiece(i.id, null);
	}
	for (const x of input.extras ?? []) {
		rows.push({ trip_id: tripId, label: x.label, extra_kind: x.kind, qty: x.qty, position: position++ });
	}
	// The Basics drawer: once per basic per trip; the move takes the whole
	// drawer at its full counts (capped at a line's 99).
	if (input.basics?.length || input.moving) {
		const drawer = await listBasics(db);
		const byBasic = new Map(drawer.map((b) => [b.id, b]));
		const packedBasics = new Set(trip.entries.filter((e) => e.basic_id).map((e) => e.basic_id!));
		const picks: BasicPick[] = [...(input.basics ?? [])];
		if (input.moving) for (const b of drawer) if (b.qty > 0 && !picks.some((p) => p.id === b.id)) picks.push({ id: b.id, qty: Math.min(b.qty, 99) });
		for (const p of picks) {
			const b = byBasic.get(p.id);
			if (!b) throw new Error("That's a basic that isn't in the drawer.");
			if (!Number.isInteger(p.qty) || p.qty < 1 || p.qty > 99) throw new Error(`How many ${b.label} is a whole number from 1 to 99.`);
			if (packedBasics.has(b.id)) {
				already.push(b.label);
				continue;
			}
			packedBasics.add(b.id);
			rows.push({ trip_id: tripId, label: b.label, extra_kind: "clothing", qty: p.qty, basic_id: b.id, position: position++ });
		}
	}
	if (rows.length) {
		const { error } = await db.from(ENTRIES).insert(rows);
		if (error) throw new Error(error.message);
	}
	return { trip: (await getTrip(db, tripId))!, added: rows.length, already };
}

export async function updateEntry(
	db: SupabaseClient,
	id: string,
	fields: Partial<Pick<EntryRow, "packed" | "qty" | "position">>,
): Promise<EntryRow | null> {
	const { data, error } = await db.from(ENTRIES).update(fields).eq("id", id).select("*").maybeSingle();
	if (error) throw new Error(error.message);
	return (data as EntryRow | null) ?? null;
}

export async function deleteEntry(db: SupabaseClient, id: string): Promise<boolean> {
	const { data, error } = await db.from(ENTRIES).delete().eq("id", id).select("id");
	if (error) throw new Error(error.message);
	return (data ?? []).length > 0;
}

/** Validates an entry edit: packed, qty, position. */
export function checkEntry(body: Record<string, unknown>): Check<Partial<Pick<EntryRow, "packed" | "qty" | "position">>> {
	const f: Partial<Pick<EntryRow, "packed" | "qty" | "position">> = {};
	if (body.packed !== undefined) {
		if (typeof body.packed !== "boolean") return { ok: false, error: "packed is true or false." };
		f.packed = body.packed;
	}
	if (body.qty !== undefined) {
		const q = Number(body.qty);
		if (!Number.isInteger(q) || q < 1 || q > 99) return { ok: false, error: "qty is a whole number from 1 to 99." };
		f.qty = q;
	}
	if (body.position !== undefined) {
		const p = Number(body.position);
		if (!Number.isInteger(p) || p < 0) return { ok: false, error: "position is a whole number." };
		f.position = p;
	}
	if (!Object.keys(f).length) return { ok: false, error: "Nothing to change — packed, qty or position." };
	return { ok: true, fields: f };
}
