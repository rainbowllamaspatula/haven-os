/** The one paste (supabase/setup.sql) builds a working house, and can be pasted again. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { ROOM_IDS, factsOf } from "../../shared/rooms.ts";
import { SETUP, houseIn, newHouse, setupFile, shapeOf } from "./rooms.ts";

let db: PGlite;
let built: Awaited<ReturnType<typeof shapeOf>>;
const paste = async () => (await readFile(SETUP, "utf8")).replaceAll("\r\n", "\n");
before(async () => {
	db = await newHouse();
	built = await shapeOf(db);
});
after(() => db.close());

describe("the one paste", () => {
	it("is what the room files make", async () => {
		assert.equal(await paste(), await setupFile(), "supabase/rooms changed: run `npm run setup-file` in supabase/test");
	});

	it("has a drawer with every room the app has, and no other", async () => {
		const { rows } = await db.query<{ name: string; status: string }>("select name, status from rooms order by sort_order");
		assert.deepEqual(rows.map((r) => r.name), ["front_room", "workshop", "hearth", "gallery"]);
		assert.ok(rows.every((r) => r.status === "live"));
		assert.deepEqual(built.names, ROOM_IDS.flatMap((id) => [...factsOf(id).rows]).sort());
	});

	it("starts with no conversation, no memory and nobody's name", async () => {
		for (const t of ["conversations", "messages", "memories", "prompt_versions", "decor_theme_versions", "images", "gallery_references", "calendar_mirror"]) {
			assert.equal((await db.query(`select 1 from ${t}`)).rows.length, 0, t);
		}
		assert.deepEqual((await db.query("select key from preferences where key like 'identity%' or key like 'auth%'")).rows, []);
	});

	it("gives the public keys nothing at all", () => {
		assert.deepEqual(built.open, []);
	});

	it("changes nothing when it's pasted again", async () => {
		await houseIn(db, "Europe/London");
		await db.exec("update rooms set display_name = 'The Den', sort_order = 9 where name = 'workshop'; delete from rooms where name = 'nothing';");
		const rows = async () => (await db.query("select (select json_agg(r order by name) from rooms r) rooms, (select json_agg(p order by key) from preferences p) settings")).rows;
		const was = await rows();
		await db.exec(await paste());
		assert.deepEqual(await rows(), was);
		const now = await shapeOf(db);
		assert.deepEqual({ shape: now.shape, open: now.open }, { shape: built.shape, open: [] });
	});
});
