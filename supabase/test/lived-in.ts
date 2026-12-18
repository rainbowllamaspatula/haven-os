/**
 * A house with something made up in every table, and a way to see all of it:
 * what the upgrade tests fill a house with before it takes an update, and then
 * compare with what comes out.
 */
import type { PGlite } from "@electric-sql/pglite";

export const A = "aaaaaaaa-0000-4000-8000-00000000000";
export const vec = (first: number) => `[${[first, ...Array(1535).fill(0.01)].join(",")}]`;

export const LIVED_IN = `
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

export type Row = Record<string, unknown>;

/** Every table, every row, by the columns it has. */
export async function everything(db: PGlite): Promise<Record<string, Row[]>> {
	const tables = (await db.query<{ t: string }>("select relname t from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1")).rows.map((r) => r.t);
	const out: Record<string, Row[]> = {};
	for (const t of tables) out[t] = (await db.query<{ j: Row }>(`select to_jsonb(x) j from ${t} x order by to_jsonb(x)::text`)).rows.map((r) => r.j);
	return out;
}

/** Rooms that came to Haven after v1.0.2: a house from before gets them new, with their own rows. */
export const NEW_ROOMS = ["kitchen", "birthdays", "wardrobe", "noticeboard"];

/**
 * What's gone or changed: every row it had is there, and every column it had says
 * the same. New columns and new rows may have come (a room added brings its own);
 * `sameRows` says none may, but for the rows of a room in `added` (its drawer row,
 * its file, its own settings).
 */
export function lost(before: Record<string, Row[]>, after: Record<string, Row[]>, sameRows = false, added: string[] = []): string[] {
	const key = (r: Row) => String(r.id ?? r.key ?? r.name ?? r.room ?? r.worker ?? JSON.stringify(r));
	const theirs = (r: Row) => [r.name, r.room, r.key].some((k) => typeof k === "string" && added.some((room) => k === room || k.startsWith(`${room}.`)));
	const out: string[] = [];
	for (const [t, rows] of Object.entries(before)) {
		if (!after[t]) {
			out.push(`${t} is gone`);
			continue;
		}
		const kept = after[t].filter((r) => !theirs(r));
		if (sameRows && kept.length !== rows.length) out.push(`${t} had ${rows.length} rows and has ${kept.length}`);
		const now = new Map(after[t].map((r) => [key(r), r]));
		for (const was of rows) {
			const is = now.get(key(was));
			if (!is) out.push(`${t}: ${key(was)} is gone`);
			// A room file's version and when it went in are meant to move on with an update.
			else if (t === "room_files") continue;
			else if (JSON.stringify(Object.fromEntries(Object.keys(was).map((c) => [c, is[c]]))) !== JSON.stringify(was)) out.push(`${t}: ${key(was)} changed`);
		}
	}
	return out;
}
