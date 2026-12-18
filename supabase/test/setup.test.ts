/** The one paste (supabase/setup.sql) builds a working house, and can be pasted again. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { ROOM_IDS, factsOf } from "../../shared/rooms.ts";
import { HOUSE_ROOMS } from "../../shared/house-rooms.ts";
import { SETUP, houseIn, newHouse, putIn, roomFiles, setupFile, shapeOf } from "./rooms.ts";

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

	it("makes the Front Room and no other", async () => {
		const bare = await newHouse([]);
		const { rows } = await bare.query<{ name: string }>("select name from rooms");
		assert.deepEqual(rows, [{ name: "front_room" }]);
		assert.deepEqual((await bare.query("select to_regclass('public.images') t")).rows, [{ t: null }], "the Gallery's table waits until it's added");
		await bare.close();
	});

	it("and with every room added, has a drawer with every room the app has, and no other", async () => {
		const { rows } = await db.query<{ name: string; status: string }>("select name, status from rooms order by sort_order");
		assert.deepEqual(rows.map((r) => r.name), ["noticeboard", "front_room", "workshop", "hearth", "gallery", "kitchen", "wardrobe"]);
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

	it("every room an owner can pick has a file, and every file but the house's own is one they can pick or a tool inside one", async () => {
		const picked = HOUSE_ROOMS.map((r) => r.id);
		const inside = ROOM_IDS.filter((id) => picked.includes(factsOf(id).inside ?? ""));
		const files = (await roomFiles()).map((f) => f.id);
		for (const id of picked) assert.ok(files.includes(id), `${id} has no file`);
		for (const id of files) assert.ok(id === "core" || picked.includes(id) || (inside as string[]).includes(id), `${id} isn't a room to pick, or inside one`);
	});

	it("rooms can go in in any order", async () => {
		const other = await newHouse(["noticeboard", "wardrobe", "kitchen", "gallery", "birthdays", "core", "hearth"]);
		await putIn(other, ["workshop"]);
		assert.deepEqual((await shapeOf(other)).shape, built.shape);
		await other.close();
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
