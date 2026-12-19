/**
 * What lives where in the owner's Notion (Wave 7b, item 3): which databases are
 * their tasks, their projects and the companion's journal, and which column in
 * each is the title, the status, the due date and so on. Picked in the Fuse Box
 * (routes/fusebox/notion.ts) from their real Notion, never typed: no database
 * or column name is written into the code. A column they didn't match is left
 * alone, never guessed.
 *
 * Kept as `workshop.notion`. The older `workshop.mappings` row is left exactly
 * as it is (an update never renames), and nothing here reads it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The kinds of database a house can point at. */
export const KINDS = ["tasks", "projects", "journal"] as const;
export type Kind = (typeof KINDS)[number];

/**
 * A column the house can use, and which Notion column types can be it. `called`: names
 * it usually goes by, so the page can fill in the plain ones for the owner to check.
 */
export type Role = { key: string; label: string; types: readonly string[]; called?: readonly string[] };

/** What each kind can use. The title is a database's own title column, always there. */
export const ROLES: Record<Kind, readonly Role[]> = {
	tasks: [
		{ key: "title", label: "Name", types: ["title"] },
		{ key: "due", label: "Due date", types: ["date"], called: ["due", "deadline"] },
		{ key: "start", label: "Start date", types: ["date"] },
		{ key: "status", label: "Status", types: ["status", "select", "checkbox"] },
		{ key: "category", label: "Category", types: ["select", "multi_select"], called: ["task type", "type"] },
		{ key: "priority", label: "High priority", types: ["checkbox", "select", "status"], called: ["priority", "urgent", "important"] },
	],
	projects: [
		{ key: "title", label: "Name", types: ["title"] },
		{ key: "status", label: "Status", types: ["status", "select"] },
		{ key: "priority", label: "Priority", types: ["select", "status"] },
		{ key: "category", label: "Category", types: ["select", "multi_select"], called: ["type"] },
		{ key: "target", label: "Target date", types: ["date"], called: ["target", "due date", "due", "deadline"] },
		{ key: "completed", label: "Date completed", types: ["date"], called: ["completed", "completion date", "finished"] },
	],
	journal: [
		{ key: "title", label: "Entry", types: ["title"] },
		{ key: "date", label: "Date", types: ["date", "created_time"] },
		{ key: "type", label: "Type", types: ["select"] },
		{ key: "mood", label: "Mood", types: ["select"] },
		{ key: "tags", label: "Tags", types: ["multi_select"] },
		{ key: "notes", label: "Notes", types: ["rich_text"] },
		{ key: "author", label: "Written by", types: ["select", "rich_text"], called: ["author", "by"] },
	],
};

/** One database the owner picked: its id, its name (for the page), and their columns by role. */
export type Source = { id: string; title: string; columns: Record<string, string> };

export type NotionChoices = {
	tasks: Source[];
	projects: Source[];
	journal: Source[];
	/** Pages the finder groups results under, if the owner sets them. Optional. */
	roots: { companion: string; workspace: string };
};

export const NO_CHOICES: NotionChoices = { tasks: [], projects: [], journal: [], roots: { companion: "", workspace: "" } };

const KEY = "workshop.notion";
const ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** Most databases a kind can have. Every one is read each time, so it stays small. */
export const MAX_SOURCES = 5;

/** What's saved, checked. Says what's wrong in the words the page uses. */
export function validateChoices(value: unknown): { ok: true; choices: NotionChoices } | { ok: false; error: string } {
	const v = value as Partial<Record<string, unknown>> | null;
	if (!v || typeof v !== "object") return { ok: false, error: "Nothing to save." };
	const out: NotionChoices = { tasks: [], projects: [], journal: [], roots: { companion: "", workspace: "" } };
	for (const kind of KINDS) {
		const list = v[kind] ?? [];
		if (!Array.isArray(list) || list.length > MAX_SOURCES) return { ok: false, error: `Pick up to ${MAX_SOURCES} databases for ${kind}.` };
		for (const s of list as Partial<Source>[]) {
			const id = typeof s?.id === "string" ? s.id.trim() : "";
			if (!ID.test(id)) return { ok: false, error: `One of the ${kind} databases isn't a Notion database.` };
			const columns: Record<string, string> = {};
			for (const role of ROLES[kind]) {
				const col = s.columns?.[role.key];
				if (typeof col === "string" && col.trim()) columns[role.key] = col.trim();
			}
			if (!columns.title) return { ok: false, error: `"${s.title || id}" needs its name column.` };
			if (out[kind].some((x) => x.id === id)) continue;
			out[kind].push({ id, title: typeof s.title === "string" ? s.title.slice(0, 200) : "", columns });
		}
	}
	const roots = (v.roots ?? {}) as Partial<Record<"companion" | "workspace", unknown>>;
	for (const r of ["companion", "workspace"] as const) {
		const id = typeof roots[r] === "string" ? (roots[r] as string).trim() : "";
		if (id && !ID.test(id)) return { ok: false, error: `The ${r === "companion" ? "companion's" : "workspace"} page isn't a Notion page id.` };
		out.roots[r] = id;
	}
	return { ok: true, choices: out };
}

/** The owner's choices, or none. A row that doesn't check out counts as none, and says so in the log. */
export async function loadChoices(db: SupabaseClient): Promise<NotionChoices> {
	const { data, error } = await db.from("preferences").select("value").eq("key", KEY).maybeSingle();
	if (error) throw new Error(`Couldn't read the Notion choices: ${error.message}`);
	if (!data?.value) return NO_CHOICES;
	const valid = validateChoices(data.value);
	if (!valid.ok) {
		console.error("workshop.notion doesn't check out:", valid.error);
		return NO_CHOICES;
	}
	return valid.choices;
}

export async function saveChoices(db: SupabaseClient, choices: NotionChoices): Promise<void> {
	const at = new Date().toISOString();
	const { error } = await db.from("preferences").upsert({ key: KEY, value: choices, updated_at: at }, { onConflict: "key" });
	if (error) throw new Error(`Couldn't save the Notion choices: ${error.message}`);
}
