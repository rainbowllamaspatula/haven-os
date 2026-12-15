/** How a house takes an update: the one function that can change its database, and who can ask it to. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { newHouse } from "./rooms.ts";

let db: PGlite;
before(async () => {
	db = await newHouse(["core"]);
	await db.exec("reset search_path");
});
after(() => db.close());

const as = async <T>(role: string, run: () => Promise<T>): Promise<T> => {
	await db.exec(`set role ${role}`);
	try {
		return await run();
	} finally {
		await db.exec("reset role");
	}
};
const apply = async (room: string, version: number, sql: string) =>
	(await db.query<{ v: unknown }>("select public.apply_room_file($1, $2, $3) v", [room, version, sql])).rows[0].v;
const version = async (room: string) => (await db.query<{ version: number }>("select version from public.room_files where room = $1", [room])).rows[0]?.version;
const SHED = "set search_path = public, extensions; create table if not exists shed (tool text); insert into shed values ('rake');";

describe("the function that takes an update", () => {
	it("is the only way the house's key can change the database's shape", async () => {
		await assert.rejects(as("service_role", () => db.exec("create table public.sneaky (id int)")), /permission denied/);
	});

	it("says no to everybody else", async () => {
		for (const role of ["anon", "authenticated"]) {
			await assert.rejects(as(role, () => apply("shed", 1, SHED)), /permission denied/);
			await assert.rejects(as(role, () => db.query("select * from public.room_files")), /permission denied/);
		}
	});

	it("runs a file once, and writes down its version", async () => {
		const path = async () => (await db.query<{ search_path: string }>("show search_path")).rows[0].search_path;
		const was = await path();
		assert.deepEqual(await as("service_role", () => apply("shed", 1, SHED)), { applied: true, version: 1 });
		assert.deepEqual(await as("service_role", () => apply("shed", 1, SHED)), { applied: false, version: 1 });
		assert.equal(await path(), was, "names are looked up where they were before");
		assert.equal((await db.query("select * from public.shed")).rows.length, 1);
		assert.equal(await version("shed"), 1);
	});

	it("takes a newer one, and won't go back to an older one", async () => {
		const add = "alter table public.shed add column if not exists hook integer;";
		assert.deepEqual(await as("service_role", () => apply("shed", 3, add)), { applied: true, version: 3 });
		assert.deepEqual(await as("service_role", () => apply("shed", 2, "drop table public.shed;")), { applied: false, version: 3 });
		assert.deepEqual((await db.query("select tool, hook from public.shed")).rows, [{ tool: "rake", hook: null }]);
	});

	it("leaves nothing behind when a file goes wrong half-way", async () => {
		await assert.rejects(as("service_role", () => apply("shed", 4, "create table public.half (id int); insert into public.shed values ('spade'); select no_such_thing();")), /no_such_thing/);
		assert.equal((await db.query<{ t: unknown }>("select to_regclass('public.half') t")).rows[0].t, null);
		assert.equal((await db.query("select * from public.shed")).rows.length, 1);
		assert.equal(await version("shed"), 3);
	});
});
