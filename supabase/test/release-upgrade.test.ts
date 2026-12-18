/**
 * A house built from a release takes a later one, the way the Update button does it.
 *
 * v1.0.2/ is that release's database, kept as it was: its one paste and its room
 * files. A house is made from them, lived in, then given today's room files
 * through the house's own function, as an update does. Nothing it had may go,
 * and it has to end up the same shape as a house set up today.
 *
 * When a room moves into Haven, or a room file gets a new version, this is the
 * test that says a house already out there can take it.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { ORDER, bareProject, newHouse, putIn, shapeOf } from "./rooms.ts";
import { LIVED_IN, NEW_ROOMS, everything, lost, type Row } from "./lived-in.ts";

const RELEASE = new URL("./v1.0.2/", import.meta.url);
const read = async (url: URL) => (await readFile(fileURLToPath(url), "utf8")).replaceAll("\r\n", "\n");

/** A house as v1.0.2 made it: its one paste, then the rooms its owner picked, through its own function. */
async function houseFrom102(rooms: string[]): Promise<PGlite> {
	const db = await bareProject();
	await db.exec('set search_path = "$user", public, extensions;');
	await db.exec(await read(new URL("setup.sql", RELEASE)));
	const there = (await readdir(fileURLToPath(new URL("rooms/", RELEASE)))).map((f) => f.slice(0, -4));
	for (const id of rooms.filter((r) => there.includes(r))) {
		const sql = await read(new URL(`rooms/${id}.sql`, RELEASE));
		await db.exec("set role service_role");
		try {
			await db.query("select public.apply_room_file($1, $2, $3)", [id, Number(sql.match(/^-- version: (\d+)$/m)![1]), sql]);
		} finally {
			await db.exec("reset role");
		}
	}
	return db;
}

/** What a house set up today looks like, every room in. */
let today: Awaited<ReturnType<typeof shapeOf>>;
before(async () => {
	const fresh = await newHouse();
	today = await shapeOf(fresh);
	await fresh.close();
});

describe("a house built from v1.0.2, with every room it had, takes today's", () => {
	let db: PGlite;
	let before_: Record<string, Row[]>;
	let after_: Record<string, Row[]>;
	before(async () => {
		db = await houseFrom102(ORDER);
		await db.exec(LIVED_IN);
		await db.exec(`insert into preferences (key, value) values
			('house.update', '{"to": "1.0.2", "build": "made-up", "at": "2026-12-15T13:00:00Z"}'),
			('house.rooms_taken_out', '["hearth"]'),
			('house.awake', '{"at": "2026-12-15T14:00:00Z"}');
			insert into request_ids (id, status, body) values ('made-up-request', 200, '{"ok": true}');
			insert into sync_runs (worker, ran_at, ok, items) values ('calendar-sync', '2026-12-15T13:00:00Z', true, 2);`);
		before_ = await everything(db);
		await putIn(db, ORDER);
		after_ = await everything(db);
	});
	after(() => db.close());

	it("and had something in every table to lose", () => {
		for (const [t, rows] of Object.entries(before_)) assert.ok(rows.length > 0, `nothing made up in ${t}`);
	});

	it("and loses nothing", () => {
		assert.deepEqual(lost(before_, after_, true, NEW_ROOMS), []);
	});

	it("and is the same shape as a house set up today", async () => {
		const now = await shapeOf(db);
		assert.deepEqual({ missing: today.shape.filter((l) => !now.shape.includes(l)), extra: now.shape.filter((l) => !today.shape.includes(l)) }, { missing: [], extra: [] });
		assert.deepEqual(now.names, today.names);
		assert.deepEqual(now.open, [], "the public keys can do nothing");
	});

	it("and writes down the version of every file it has", async () => {
		const files = (await db.query<{ room: string }>("select room from room_files order by room")).rows.map((r) => r.room);
		assert.deepEqual(files, [...ORDER].sort());
	});

	it("and taking it again changes nothing", async () => {
		const was = await everything(db);
		await putIn(db, ORDER);
		assert.deepEqual(await everything(db), was);
	});
});

describe("a house built from v1.0.2 with only the Front Room", () => {
	it("takes today's, then adds every other room, and is the same shape as a house set up today", async () => {
		const db = await houseFrom102(["core"]);
		await db.exec(`insert into preferences (key, value) values ('identity.profile', '{"house_name": "A small house", "timezone": "Europe/London"}');`);
		const was = await everything(db);
		await putIn(db, ["core"]);
		await putIn(db, ORDER.filter((r) => r !== "core"));
		assert.deepEqual(lost(was, await everything(db)), []);
		const now = await shapeOf(db);
		assert.deepEqual({ missing: today.shape.filter((l) => !now.shape.includes(l)), extra: now.shape.filter((l) => !today.shape.includes(l)) }, { missing: [], extra: [] });
		await db.close();
	});
});
