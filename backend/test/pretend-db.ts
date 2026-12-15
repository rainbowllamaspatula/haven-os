/** A database small enough to keep in your head: the tables a test gives it, and the few questions the house's own pages ask. */
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
export type Pretend = {
	tables: Record<string, Row[]>;
	/** Every file that went in, in order. */
	applied: string[];
	/** A file the database won't take, by room. */
	refuses?: string;
	db: () => SupabaseClient;
	setting: (key: string) => unknown;
};

export function pretendDb(tables: Record<string, Row[]>): Pretend {
	const house: Pretend = {
		tables,
		applied: [],
		setting: (key) => tables.preferences?.find((r) => r.key === key)?.value,
		// A new one each time, as each request makes its own.
		db: () => ({ ...client }) as unknown as SupabaseClient,
	};
	const missing = (name: string) => ({ data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${name}' in the schema cache` } });
	const client = {
		from(name: string) {
			const rows = tables[name];
			const answer = (found: Row[]) => ({
				eq: (col: string, v: unknown) => answer(found.filter((r) => r[col] === v)),
				maybeSingle: async () => (rows ? { data: found[0] ?? null, error: null } : missing(name)),
				then: (ok: (v: unknown) => unknown) => ok(rows ? { data: found, error: null } : missing(name)),
			});
			return {
				select: () => answer(rows ?? []),
				upsert: async (row: Row) => {
					const had = rows.find((r) => r.key === row.key);
					if (had) Object.assign(had, row);
					else rows.push(row);
					return { error: null };
				},
			};
		},
		async rpc(name: string, a: { p_room: string; p_version: number; p_sql: string }) {
			const has = tables.room_files;
			if (name !== "apply_room_file" || !has) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` } };
			if (a.p_room === house.refuses) return { data: null, error: { code: "42601", message: "syntax error" } };
			const row = has.find((r) => r.room === a.p_room);
			if (row && (row.version as number) >= a.p_version) return { data: { applied: false }, error: null };
			if (row) row.version = a.p_version;
			else has.push({ room: a.p_room, version: a.p_version });
			house.applied.push(`${a.p_room} ${a.p_version}`);
			// A room's file gives it a row in the drawer.
			const drawer = a.p_room === "core" ? "front_room" : a.p_room;
			if (!tables.rooms.some((r) => r.name === drawer)) tables.rooms.push({ name: drawer });
			return { data: { applied: true }, error: null };
		},
	};
	return house;
}
