/**
 * The room files (supabase/rooms), the one paste (supabase/setup.sql), and the
 * shape a database has once they're in.
 */
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { vector } from "@electric-sql/pglite-pgvector";

const ROOMS_DIR = new URL("../rooms/", import.meta.url);
export const SETUP = new URL("../setup.sql", import.meta.url);
const UPDATES = new URL("../updates.sql", import.meta.url);

/** The order they go in: the house itself, then its rooms as they sit in the drawer. */
export const ORDER = ["core", "workshop", "birthdays", "hearth", "gallery", "kitchen", "wardrobe", "noticeboard"];

const text = async (url: URL) => (await readFile(fileURLToPath(url), "utf8")).replaceAll("\r\n", "\n");
export const sqlOf = (name: string) => text(new URL(name, import.meta.url));

/** Every room file there is, in order. */
export async function roomFiles(): Promise<{ id: string; sql: string }[]> {
	const there = (await readdir(fileURLToPath(ROOMS_DIR))).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4));
	const missed = there.filter((id) => !ORDER.includes(id));
	if (missed.length) throw new Error(`supabase/rooms/${missed[0]}.sql isn't in ORDER (supabase/test/rooms.ts)`);
	return Promise.all(ORDER.map(async (id) => ({ id, sql: await text(new URL(`${id}.sql`, ROOMS_DIR)) })));
}

const HELPERS = "-- ── For this run only";
const HEADER = `-- ============================================================
-- Haven OS — one-paste database setup.
--
-- Paste this in the Supabase web SQL editor (Dashboard → SQL
-- Editor → paste → Run). It is safe to run again, and on a house
-- that's already lived in: it adds what's missing, brings older
-- tables up to date, and leaves everything anyone has put in.
--
-- It makes what every house has: the Front Room, the memories
-- and the settings. The other rooms are yours to pick in the
-- app, which makes what each one needs when you add it. No
-- content ships here — canon, memories, themes, keys and names
-- are all born in the app's own setup wizard and Fuse Box
-- panels.
--
-- The last part is how the house takes updates, and adds rooms,
-- with nothing more pasted after this.
--
-- The role values 'elle'/'jay' and the image-door values
-- 'elle'/'vosjay'/'chatjay' are STABLE INTERNAL SLUGS meaning
-- user/companion/connector. Every screen shows the names you
-- choose; these strings never surface.
--
-- Made from supabase/rooms/core.sql and supabase/updates.sql by
-- \`npm run setup-file\` in supabase/test. Change those, not this.
-- ============================================================

`;

/** The one paste: the house itself, then how it takes an update. */
export async function setupFile(): Promise<string> {
	const [core, ...rooms] = (await roomFiles()).map(({ id, sql }) => {
		const from = sql.indexOf(HELPERS);
		const to = sql.indexOf("\n-- ── ", from + 10);
		if (from < 0 || to < 0) throw new Error(`supabase/rooms/${id}.sql has no helpers at the top`);
		return { title: sql.slice(3, sql.indexOf("\n")), helpers: sql.slice(from, to).trimEnd(), body: sql.slice(to + 1).trimEnd() };
	});
	for (const p of rooms) if (p.helpers !== core.helpers) throw new Error(`"${p.title}" has different helpers from the others`);
	const updates = await text(UPDATES);
	const part = (title: string, body: string) => `\n-- ════════ ${title} ════════\n\n${body.trim()}\n`;
	return `${HEADER}${core.helpers}\n${part(core.title, core.body)}${part(updates.slice(3, updates.indexOf("\n")), updates.slice(updates.indexOf("\n") + 1))}`;
}

/** A bare Supabase project: its roles and its extensions' schema, and nothing else. */
export async function bareProject(): Promise<PGlite> {
	const db = new PGlite({ extensions: { vector, uuid_ossp, pgcrypto } });
	await db.exec(`create schema if not exists extensions;
		create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
		alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
		alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
	return db;
}

const ROLES = ["anon", "authenticated", "service_role"];

/** Everything about the public schema that can differ, one line each. Columns by name: their order says nothing. */
export async function shapeOf(db: PGlite): Promise<{ shape: string[]; names: string[]; open: string[] }> {
	await db.exec("set search_path = public, extensions;");
	const lines = async (sql: string) => (await db.query<{ l: string }>(sql)).rows.map((r) => r.l);
	const inPublic = "'public'::regnamespace";
	const shape = [
		...(await lines(`select format('column %s.%s %s default %s%s%s%s', c.relname, a.attname, format_type(a.atttypid, a.atttypmod), coalesce(pg_get_expr(d.adbin, d.adrelid), '-'),
			case when a.attnotnull then ' not null' else '' end, case a.attidentity when '' then '' else ' identity ' || a.attidentity::text end, case a.attgenerated when '' then '' else ' generated ' || a.attgenerated::text end) l
			from pg_attribute a join pg_class c on c.oid = a.attrelid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
			where c.relnamespace = ${inPublic} and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped`)),
		...(await lines(`select format('rule %s %s %s', conrelid::regclass, conname, pg_get_constraintdef(oid)) l from pg_constraint where connamespace = ${inPublic} and contype in ('p', 'u', 'c', 'f') and conname <> 'rooms_name_check'`)),
		...(await lines(`select format('index %s', pg_get_indexdef(i.indexrelid)) l from pg_index i join pg_class t on t.oid = i.indrelid where t.relnamespace = ${inPublic}`)),
		...(await lines(`select format('function %s', replace(pg_get_functiondef(oid), E'\\r', '')) l from pg_proc where pronamespace = ${inPublic}`)),
		...(await lines(`select format('trigger %s', pg_get_triggerdef(t.oid)) l from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = ${inPublic} and not t.tgisinternal`)),
		...(await lines(`select format('guard %s %s %s', evtname, evtevent, evtfoid::regproc) l from pg_event_trigger`)),
		...(await lines(`select format('locked %s %s', relname, relrowsecurity) l from pg_class where relnamespace = ${inPublic} and relkind = 'r'`)),
		...(await lines(`select format('policy %s %s', tablename, policyname) l from pg_policies where schemaname = 'public'`)),
		...(await lines(`select format('the Worker can %s %s', p, relname) l from pg_class, unnest(array['select', 'insert', 'update', 'delete']) p where relnamespace = ${inPublic} and relkind = 'r' and has_table_privilege('service_role', oid, p)`)),
		// Not the triggers' own functions: nobody can call those, whatever they've been given.
		...(await lines(`select format('the Worker can call %s', oid::regprocedure) l from pg_proc where pronamespace = ${inPublic} and prorettype not in ('trigger'::regtype, 'event_trigger'::regtype) and has_function_privilege('service_role', oid, 'execute')`)),
	].sort();
	const names = await lines(`select m[1] l from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m where c.conname = 'rooms_name_check' order by 1`);
	// What the public keys can do: nothing, when it comes from the room files.
	const open = [
		...(await lines(`select format('%s can %s %s', r, p, relname) l from pg_class, unnest(array['${ROLES.slice(0, 2).join("','")}']) r, unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p where relnamespace = ${inPublic} and relkind = 'r' and has_table_privilege(r, oid, p)`)),
		...(await lines(`select format('%s can call %s', r, oid::regprocedure) l from pg_proc, unnest(array['${ROLES.slice(0, 2).join("','")}']) r where pronamespace = ${inPublic} and has_function_privilege(r, oid, 'execute')`)),
	].sort();
	return { shape, names, open };
}

/** Puts room files in the way the house does it: with its own key, through its one function. */
export async function putIn(db: PGlite, rooms: string[]): Promise<void> {
	const files = await roomFiles();
	for (const id of rooms) {
		const sql = files.find((f) => f.id === id)!.sql;
		await db.exec("set role service_role");
		try {
			await db.query("select public.apply_room_file($1, $2, $3)", [id, Number(sql.match(/^-- version: (\d+)$/m)![1]), sql]);
		} finally {
			await db.exec("reset role");
		}
	}
}

/** A house set up from scratch, the way a new owner does it: the one paste, then the rooms they pick. Every room, unless it's told. */
export async function newHouse(rooms: string[] = ORDER): Promise<PGlite> {
	const db = await bareProject();
	await db.exec(await text(SETUP));
	await putIn(db, rooms);
	await db.exec(`set time zone 'UTC'; set search_path = "$user", public, extensions;`);
	return db;
}

/** Say where the house is, as the Fuse Box's Identity panel does. Until then it's on UTC. */
export async function houseIn(db: PGlite, timezone: string): Promise<void> {
	await db.query(
		`insert into preferences (key, value) values ('identity.profile', jsonb_build_object('house_name', 'A house', 'timezone', $1::text))
		 on conflict (key) do update set value = excluded.value`,
		[timezone],
	);
}
