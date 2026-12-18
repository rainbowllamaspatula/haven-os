/**
 * A house that's been lived in takes the new setup file and loses nothing.
 *
 * setup-2026-09-26.sql is the setup file every house before this update was made
 * with. Here's one, with something made up in every table, pasted over with
 * today's, then left to bring its own rooms up to date. Every row, and every
 * column of it, has to come out as it went in.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { ORDER, SETUP, bareProject, newHouse, putIn, shapeOf, sqlOf } from "./rooms.ts";
import { A, LIVED_IN, NEW_ROOMS, everything as everythingIn, lost, vec, type Row } from "./lived-in.ts";

let db: PGlite;
let before_: Record<string, Row[]>;
let after_: Record<string, Row[]>;

const everything = () => everythingIn(db);

before(async () => {
	db = await bareProject();
	// Where a Supabase project looks for a name.
	await db.exec('set search_path = "$user", public, extensions;');
	await db.exec(await sqlOf("setup-2026-09-26.sql"));
	await db.exec(LIVED_IN);
	before_ = await everything();
	await db.exec(await readFile(SETUP, "utf8"));
	// Every room there is, so each one a later version brings is in this test too.
	await putIn(db, ORDER);
	after_ = await everything();
});
after(() => db.close());

describe("a house from 26 September takes the update", () => {
	it("and had something in every table to lose", () => {
		for (const [t, rows] of Object.entries(before_)) assert.ok(rows.length > 0, `nothing made up in ${t}`);
		assert.equal(Object.keys(before_).length, 15);
	});

	it("and loses no table, no row, and no word in one", () => {
		assert.deepEqual(lost(before_, after_, true, NEW_ROOMS), []);
	});

	it("and has the same shape as a house set up today", async () => {
		const fresh = await newHouse();
		const [old, now] = [await shapeOf(db), await shapeOf(fresh)];
		await fresh.close();
		assert.deepEqual({ missing: now.shape.filter((l) => !old.shape.includes(l)), extra: old.shape.filter((l) => !now.shape.includes(l)) }, { missing: [], extra: [] });
		assert.deepEqual(old.names, now.names);
		assert.deepEqual(old.open, [], "the public keys can do nothing");
	});

	it("and everything still works: the prompt, the theme, the memories, the calendar, a new message, a new picture", async () => {
		const one = async (sql: string) => (await db.query<{ v: unknown }>(`select (${sql}) v`)).rows[0].v;
		assert.equal(await one("select content from prompt_versions where is_active"), "The second prompt.");
		assert.equal(await one("select name from decor_theme_versions where is_active"), "Dusk");
		assert.equal(await one(`select title from match_memories('${vec(0.9)}', 5, 0.5) limit 1`), "The frost");
		assert.equal(await one(`select title from match_memory_for_dedup('${vec(0.9)}', 'garden')`), "The frost");
		// 23:30 UTC on the 5th is already the 6th in this house, in summer time.
		assert.equal(await one("select string_agg(title, ', ') from read_calendar('2026-10-06', '2026-10-06')"), "Dentist");
		await db.exec(`insert into messages (conversation_id, role, content) values ('${A}1', 'elle', 'Still here.');
			insert into images (id, source, prompt_raw, model) values ('${A}9', 'elle', 'another lantern', 'made-up');`);
		// The gallery's order is the day a picture was made, for the old ones too.
		assert.equal(await one("select string_agg(prompt_raw, ', ' order by sort_at) from images where status = 'complete'"), "a lantern, the shed");
	});

	it("and can take it again", async () => {
		const was = await everything();
		await db.exec(await readFile(SETUP, "utf8"));
		assert.deepEqual(await everything(), was);
	});
});
