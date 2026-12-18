/**
 * What a database's columns are right now: each one's type, the choices a
 * select or status offers, and which statuses count as done. Read from the
 * owner's Notion so a write never guesses (Wave 7b, item 3). Kept a minute
 * per copy of the Worker, so a burst of writes asks once.
 */
import { db as config } from "./config";
import { notionFetch } from "./notion-tools";
import { loadChoices, type Kind, type NotionChoices, type Source } from "./notion-choices";

export type ColumnInfo = { type: string; options: string[]; done: string[] };

const KEEP_MS = 60_000;
const seen = new Map<string, { at: number; columns: Record<string, ColumnInfo> }>();

/** A database's columns by name. */
export async function columnsOf(env: Env, id: string): Promise<Record<string, ColumnInfo>> {
	const was = seen.get(id);
	if (was && Date.now() - was.at < KEEP_MS) return was.columns;
	const ds = (await notionFetch(env, `data_sources/${id}`)) as {
		properties?: Record<string, { name?: string; type?: string; [k: string]: unknown }>;
	};
	const columns: Record<string, ColumnInfo> = {};
	for (const p of Object.values(ds.properties ?? {})) {
		if (!p.name || !p.type) continue;
		const inner = (p[p.type] ?? {}) as {
			options?: Array<{ id?: string; name?: string }>;
			groups?: Array<{ name?: string; option_ids?: string[] }>;
		};
		const options = (inner.options ?? []).map((o) => o.name ?? "").filter(Boolean);
		// A status column's "Complete" group is what done means there, whatever its options are called.
		const complete = new Set((inner.groups ?? []).filter((g) => (g.name ?? "").toLowerCase() === "complete").flatMap((g) => g.option_ids ?? []));
		const done = (inner.options ?? []).filter((o) => o.id && complete.has(o.id)).map((o) => o.name ?? "");
		columns[p.name] = { type: p.type, options, done };
	}
	seen.set(id, { at: Date.now(), columns });
	return columns;
}

/** For the tests: start again, as a new copy of the Worker would. */
export const forgetColumns = () => seen.clear();

/** The owner's choices, read with the house's own key. */
export const choicesOf = (env: Env): Promise<NotionChoices> => loadChoices(config(env));

/** The first database of a kind, or a plain word on where to pick one. */
export function firstOf(choices: NotionChoices, kind: Kind, what: string): Source {
	const s = choices[kind][0];
	if (!s) throw new Error(`No ${what} database is picked yet. In the Fuse Box, open Notion and pick one.`);
	return s;
}

const words = (list: string[]) => list.map((o) => `"${o}"`).join(", ");

/** A value for a select or status column, checked against the choices it offers. */
export function oneOf(column: string, info: ColumnInfo | undefined, value: string): string {
	if (info && info.options.length && !info.options.includes(value)) {
		throw new Error(`"${value}" isn't one of the ${column} choices: ${words(info.options)}.`);
	}
	return value;
}

/** Notion's shape for writing a value into a column of this type. Null: this type can't take it. */
export function cell(type: string | undefined, value: string | string[] | boolean): unknown {
	const text = (s: string) => [{ type: "text", text: { content: s.slice(0, 2000) } }];
	switch (type) {
		case "title":
			return { title: text(String(value)) };
		case "rich_text":
			return { rich_text: text(String(value)) };
		case "date":
			return { date: { start: String(value) } };
		case "select":
			return { select: { name: String(value) } };
		case "status":
			return { status: { name: String(value) } };
		case "multi_select":
			return { multi_select: (Array.isArray(value) ? value : [String(value)]).map((name) => ({ name })) };
		case "checkbox":
			return { checkbox: value === true };
		default:
			return null;
	}
}
