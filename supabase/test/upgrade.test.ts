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
import { SETUP, bareProject, newHouse, putIn, shapeOf, sqlOf } from "./rooms.ts";

const A = "aaaaaaaa-0000-4000-8000-00000000000";
const vec = (first: number) => `[${[first, ...Array(1535).fill(0.01)].join(",")}]`;

const LIVED_IN = `
	insert into preferences (key, value) values
		('identity.profile', '{"house_name": "Lantern House", "user_name": "Alex", "companion_name": "Robin", "companion_role": "partner", "timezone": "Europe/London"}'),
		('identity.voice', '{"voice_id": "made-up", "model_id": "eleven_v3"}'),
		('auth.password', '{"salt": "made up", "hash": "made up", "iterations": 100000}'),
		('hearth.registry', '{"scene_lights": ["Lamp", "Shelf"], "scenes": [{"name": "Film night", "icon": "ti-movie", "values": [30, 0]}], "goodnight": {"light": "Lamp", "brightness": 20}}'),
		('workshop.mappings', '{"journal_ds": "11111111-2222-4222-8222-222222222222"}'),
		('workshop.blocks', '[{"id": "b1", "name": "Reading"}]'),
		('something.of_theirs', '"kept"');
	update rooms set display_name = 'The Kitchen Table', icon = 'ti-coffee', sort_order = 7, state = '{"mood": "quiet"}', last_entered_at = '2026-09-20T08:00Z' where name = 'front_room';
	update rooms set status = 'soon' where name = 'gallery';
	insert into conversations (id, room_id, state, started_at) select '${A}1', id, 'active', '2026-08-01T10:00Z' from rooms where name = 'front_room';
	insert into conversations (id, room_id, state, started_at) select '${A}2', id, 'archived', '2026-07-01T10:00Z' from rooms where name = 'front_room';
	insert into messages (id, conversation_id, role, content, content_modality, created_at, metadata) values
		('${A}3', '${A}1', 'elle', 'Morning. Did you see the frost?', 'text', '2026-08-01T10:00Z', '{"photos": ["a.webp"]}'),
		('${A}4', '${A}1', 'jay', 'All over the shed roof.', 'voice', '2026-08-01T10:01Z', '{"audio": {"key": "x.mp3"}}'),
		('${A}5', '${A}2', 'system', '', 'system_event', '2026-07-01T10:00Z', '{}');
	insert into tier_fires (tier, trigger, message_id) values (2, 'made up', '${A}4');
	insert into awareness_signals (signal_type, payload) values ('mood_status', '{"mood": "quiet"}'), ('ha_state', '{}');
	insert into categories (name, description) values ('garden', 'a category of their own');
	update types set description = 'in their own words' where name = 'canon';
	insert into memories (type, category, title, content, core, active, entry_date, tags, embedding) values
		('canon', 'garden', 'The frost', 'Comes early to the shed.', false, true, null, '{garden,winter}', '${vec(0.9)}'),
		('daily', 'general', 'A Tuesday', 'Nothing much.', false, true, '2026-08-04', '{}', null),
		('anchor', 'identity', 'Who', 'A pinned one.', true, true, null, '{}', '${vec(0.1)}'),
		('resolved', 'health', 'Old', 'Put away.', false, false, null, '{}', null);
	select save_prompt_version('The first prompt.', 'first'); select save_prompt_version('The second prompt.');
	select save_decor_version('Dusk', '{"bg": "#111111"}', 'theirs');
	select activate_decor_version((select id from decor_theme_versions));
	insert into gallery_references (slug, kind, display_name, description, storage_path) values ('alex', 'character', 'Alex', 'Made up.', 'refs/alex.png'), ('the-den', 'location', 'The Den', 'Made up.', 'refs/den.png');
	insert into images (id, source, status, prompt_raw, model, cost, tags, favourite, conversation_id, created_at, completed_at, path, storage_path, reference_images) values
		('${A}6', 'elle', 'complete', 'a lantern', 'made-up', 0.0345, '{cosy}', true, null, '2026-08-02T10:00Z', '2026-08-02T10:01Z', 'verbatim', 'a.png', null),
		('${A}7', 'vosjay', 'complete', 'the shed', 'made-up', 0.1, '{}', false, '${A}1', '2026-08-03T10:00Z', '2026-08-03T10:01Z', 'authored', 'b.png', '["alex"]'),
		('${A}8', 'chatjay', 'error', 'nope', 'made-up', null, '{}', false, null, '2026-08-04T10:00Z', null, 'authored', null, null);
	insert into calendar_mirror (source, source_id, kind, title, starts_at, ends_at, is_datetime) values
		('gcal', 'e1', 'event', 'Dentist', '2026-10-05T23:30Z', '2026-10-06T00:30Z', true), ('gcal', 'e2', 'event', 'Away', '2026-10-06T23:00Z', null, false);
	insert into sync_health (worker, ok, items, last_ok_at) values ('calendar-sync', true, 2, now());
`;

let db: PGlite;
type Row = Record<string, unknown>;
let before_: Record<string, Row[]>;
let after_: Record<string, Row[]>;

/** Every table, every row, by the columns the old house had. */
const tables = async (): Promise<string[]> =>
	(await db.query<{ t: string }>("select relname t from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1")).rows.map((r) => r.t);
async function everything(): Promise<Record<string, Row[]>> {
	const out: Record<string, Row[]> = {};
	for (const t of await tables()) out[t] = (await db.query<{ j: Row }>(`select to_jsonb(x) j from ${t} x order by to_jsonb(x)::text`)).rows.map((r) => r.j);
	return out;
}

before(async () => {
	db = await bareProject();
	// Where a Supabase project looks for a name.
	await db.exec('set search_path = "$user", public, extensions;');
	await db.exec(await sqlOf("setup-2026-09-26.sql"));
	await db.exec(LIVED_IN);
	before_ = await everything();
	await db.exec(await readFile(SETUP, "utf8"));
	await putIn(db, ["core", "workshop", "hearth", "gallery"]);
	after_ = await everything();
});
after(() => db.close());

describe("a house from 26 September takes the update", () => {
	it("and had something in every table to lose", () => {
		for (const [t, rows] of Object.entries(before_)) assert.ok(rows.length > 0, `nothing made up in ${t}`);
		assert.equal(Object.keys(before_).length, 15);
	});

	it("and loses no table, no row, and no word in one", () => {
		const key = (r: Row) => String(r.id ?? r.key ?? r.name ?? r.worker);
		for (const [t, rows] of Object.entries(before_)) {
			const now = new Map(after_[t].map((r) => [key(r), r]));
			assert.equal(after_[t].length, rows.length, `${t} has a different number of rows`);
			for (const was of rows) {
				const is = now.get(key(was));
				assert.ok(is, `${t}: ${key(was)} is gone`);
				// New columns may have come; every one it had says the same.
				assert.deepEqual(Object.fromEntries(Object.keys(was).map((c) => [c, is[c]])), was, `${t}: ${key(was)}`);
			}
		}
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
