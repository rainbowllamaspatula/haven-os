/**
 * Which rooms this house has. Its owner picks them, at setup and on the Fuse
 * Box's Rooms page.
 *
 * A room is here when it has a row in `rooms` (its file makes that) and isn't on
 * the list of ones taken out. Taking one out only puts it on the list: its tables
 * and everything in them stay, so adding it back brings everything back.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE_ROOMS } from "../../shared/house-rooms";
import { ROOM_IDS, factsOf, type RoomId } from "../../shared/rooms";
import { FILES, type RoomFile } from "./house-files";

export const TAKEN_OUT = "house.rooms_taken_out";

/** The database hasn't got the function yet: an older house, or one that isn't set up. */
export class NeedsPaste extends Error {
	constructor() {
		super("This house's database needs its one last paste before it can do this.");
	}
}

type Reply = { data: unknown; error: { code?: string; message: string } | null };
const notThere = (e: Reply["error"]) => !!e && (["PGRST202", "PGRST205", "42883", "42P01"].includes(e.code ?? "") || /could not find the (function|table)/i.test(e.message));

async function takenOut(db: SupabaseClient): Promise<string[]> {
	const { data, error } = await db.from("preferences").select("value").eq("key", TAKEN_OUT).maybeSingle();
	if (error) throw new Error(`Couldn't read which rooms are in: ${error.message}`);
	return Array.isArray(data?.value) ? data.value.filter((v: unknown): v is string => typeof v === "string") : [];
}

async function ask(db: SupabaseClient): Promise<Set<string>> {
	const [rows, out] = await Promise.all([db.from("rooms").select("name"), takenOut(db)]);
	if (rows.error) throw new Error(`Couldn't read the rooms: ${rows.error.message}`);
	return new Set((rows.data ?? []).map((r) => String(r.name)).filter((n) => !out.includes(n)));
}

// Every room asks the same question on every request, so it's asked once for each (a client lasts one request).
const asked = new WeakMap<SupabaseClient, Promise<Set<string>>>();
export function roomsIn(db: SupabaseClient): Promise<Set<string>> {
	let answer = asked.get(db);
	if (!answer) asked.set(db, (answer = ask(db)));
	return answer;
}

/** For the manifest's `open`. If the question can't be answered the room stays: a slow database doesn't lose anyone a room. */
export const isIn = (row: string) => async (db: SupabaseClient): Promise<boolean> =>
	roomsIn(db).then(
		(here) => here.has(row),
		(err) => {
			console.error("which rooms are in:", err);
			return true;
		},
	);

// ── The database's part ─────────────────────────────────────────────────────

/** The version of each room's file this house has, by room. */
export async function versionsIn(db: SupabaseClient): Promise<Map<string, number>> {
	const { data, error } = (await db.from("room_files").select("room, version")) as Reply;
	if (notThere(error)) throw new NeedsPaste();
	if (error) throw new Error(`Couldn't read the database's versions: ${error.message}`);
	return new Map(((data ?? []) as { room: string; version: number }[]).map((r) => [r.room, r.version]));
}

/** Puts one file in. All of it or none of it; one that's in already does nothing. */
export async function putIn(db: SupabaseClient, file: RoomFile): Promise<void> {
	const { error } = (await db.rpc("apply_room_file", { p_room: file.room, p_version: file.version, p_sql: file.sql })) as Reply;
	if (notThere(error)) throw new NeedsPaste();
	if (error) throw new Error(`The database wouldn't take ${file.room} (version ${file.version}), and nothing in it changed: ${error.message}`);
}

/** A file and everything it stands on, in order. */
export function withNeeds(room: string, files: RoomFile[] = FILES): RoomFile[] {
	const want = new Set<string>();
	const add = (id: string) => {
		const file = files.find((f) => f.room === id);
		if (!file) throw new Error(`There's no room called ${id}.`);
		for (const need of file.needs) add(need);
		want.add(id);
	};
	add(room);
	return files.filter((f) => want.has(f.room));
}

/**
 * The room a file goes in with. A tool inside a room (Birthdays, in the Workshop)
 * has no row in the drawer of its own: its file goes in with the room it's in.
 */
export function roomOfFile(room: string): string {
	return (ROOM_IDS as readonly string[]).includes(room) ? (factsOf(room as RoomId).inside ?? room) : room;
}

/** A room's own file, and the files of the tools inside it, each with what it stands on. */
export function filesFor(room: string, files: RoomFile[] = FILES): RoomFile[] {
	const theirs = files.filter((f) => f.room !== room && roomOfFile(f.room) === room).map((f) => f.room);
	const want = new Set([room, ...theirs].flatMap((r) => withNeeds(r, files)).map((f) => f.room));
	return files.filter((f) => want.has(f.room));
}

/** The files this house is behind on: the core's, and those of the rooms it has (and of the tools inside them). */
export async function behind(db: SupabaseClient, files: RoomFile[] = FILES): Promise<RoomFile[]> {
	const [has, here] = await Promise.all([versionsIn(db), roomsIn(db)]);
	return files.filter((f) => (f.room === "core" || here.has(roomOfFile(f.room))) && (has.get(f.room) ?? 0) < f.version);
}

/** Brings the database level with the code. Safe to ask at any time. */
export async function catchUp(db: SupabaseClient, files: RoomFile[] = FILES): Promise<string[]> {
	const todo = await behind(db, files);
	for (const file of todo) await putIn(db, file);
	return todo.map((f) => f.room);
}

let level = false;
/**
 * Every minute, until it's level: a house can also get new code without anyone
 * pressing Update (Cloudflare was asked to build again). After that this Worker
 * never asks again.
 */
export async function keepLevel(_env: Env, db: SupabaseClient): Promise<void> {
	if (level) return;
	try {
		const done = await catchUp(db);
		if (done.length) console.log(`the database took: ${done.join(", ")}`);
		level = true;
	} catch (err) {
		// Waiting for its paste: the Updates page says so, and once it's in this picks up
		// from there. Saying it here every minute helps nobody.
		if (!(err instanceof NeedsPaste)) console.error("bringing the database level:", err);
	}
}

// ── In and out ──────────────────────────────────────────────────────────────

const known = (id: string) => {
	if (!HOUSE_ROOMS.some((r) => r.id === id)) throw new Error(`There's no room called ${id}.`);
};

async function setTakenOut(db: SupabaseClient, rooms: string[]): Promise<void> {
	const { error } = await db.from("preferences").upsert({ key: TAKEN_OUT, value: rooms, updated_at: new Date().toISOString() }, { onConflict: "key" });
	if (error) throw new Error(`Couldn't save which rooms are in: ${error.message}`);
	asked.delete(db);
}

export async function addRoom(db: SupabaseClient, id: string): Promise<void> {
	known(id);
	for (const file of filesFor(id)) await putIn(db, file);
	const out = await takenOut(db);
	if (out.includes(id)) await setTakenOut(db, out.filter((r) => r !== id));
	asked.delete(db);
}

export async function removeRoom(db: SupabaseClient, id: string): Promise<void> {
	known(id);
	const out = await takenOut(db);
	if (!out.includes(id)) await setTakenOut(db, [...out, id]);
}
