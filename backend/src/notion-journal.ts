/**
 * The companion's journal and the owner's task list, in Notion: two typed
 * writes, and the tools that make them. Reading them back is the house's own
 * Notion tools (notion_query_database).
 *
 * Which database each one is, and which of its columns is which, are the
 * owner's choices in the Fuse Box's Notion page (notion-choices.ts, Wave 7b).
 * A column they didn't match is left alone. A select, status or tags value is
 * checked against the choices that column offers, read live, so nothing is
 * invented in their Notion.
 */
import { dayOf, stamp } from "../../shared/place";
import { named } from "./house-place";
import { cell, choicesOf, columnsOf, firstOf, oneOf } from "./notion-columns";
import { markdownToBlocks, notionFetch, type LoosePage } from "./notion-tools";
import { err, ok, type ToolEntry } from "./tool-types";

export type JournalInput = {
	entry: string;
	type: string;
	content?: string;
	mood?: string;
	tags?: string[];
	notes?: string;
	date?: string;
};

/**
 * write_journal_entry: an entry in the companion's journal. Only the columns
 * the owner matched are written; type, mood and tags must be among the
 * choices those columns already offer.
 */
export async function writeJournalEntry(env: Env, input: JournalInput): Promise<string> {
	const entry = input.entry?.trim();
	if (!entry) throw new Error("The entry needs a title.");
	const date = input.date?.trim() || dayOf();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must be YYYY-MM-DD.");

	const journal = firstOf(await choicesOf(env), "journal", "journal");
	const col = journal.columns;
	const info = await columnsOf(env, journal.id);
	const properties: Record<string, unknown> = { [col.title]: cell("title", entry) };
	const put = (role: string, value: string | string[]) => {
		const name = col[role];
		const shaped = name ? cell(info[name]?.type, value) : null;
		if (name && shaped) properties[name] = shaped;
	};
	if (col.date && info[col.date]?.type === "date") put("date", date);
	if (input.type?.trim() && col.type) put("type", oneOf(col.type, info[col.type], input.type.trim()));
	if (input.mood?.trim() && col.mood) put("mood", oneOf(col.mood, info[col.mood], input.mood.trim()));
	const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
	if (tags.length && col.tags) put("tags", tags.map((t) => oneOf(col.tags, info[col.tags], t)));
	if (input.notes?.trim()) put("notes", input.notes.trim());
	// Who wrote it: the companion's name, if that column can take it. A choice list without
	// that name is left blank rather than stopping the entry (Moonlight Bay, 18 Dec).
	if (col.author) {
		const me = named("{companion}");
		const authors = info[col.author];
		if (authors?.type !== "select" || authors.options.includes(me)) put("author", me);
	}

	const body: Record<string, unknown> = { parent: { type: "data_source_id", data_source_id: journal.id }, properties };
	if (input.content?.trim()) body.children = markdownToBlocks(input.content);

	const page = (await notionFetch(env, "pages", { method: "POST", body })) as LoosePage;
	return JSON.stringify({ action: "journal_entry_created", title: entry, url: page.url });
}

// ── create_task: a row in the owner's tasks database ─────────────────────────
// The first tasks database they picked. The date goes in the due-date column,
// and the start-date column too if they matched one (a time makes both timed).
// Status is left to the database's own default; category and high priority go
// in only if those columns are matched. High priority is a tick, or the choice
// that says so: High, Urgent or the like, whatever their column calls it.
export type TaskInput = {
	title: string;
	date: string; // YYYY-MM-DD ({place}), resolved by the model from the ask
	time: string | null; // HH:MM ({place}) or null for all-day
	category: string | null;
	highPriority: boolean;
};

const HIGH = ["high priority", "high", "urgent", "critical", "important", "top"];
/** The choice in their priority column that means high, if it has one. */
export const highOf = (options: readonly string[]): string | undefined =>
	HIGH.map((word) => options.find((o) => o.replace(/[^\p{L} ]/gu, "").trim().toLowerCase() === word)).find(Boolean);

export async function createTask(env: Env, t: TaskInput): Promise<{ url: string; note?: string }> {
	const tasks = firstOf(await choicesOf(env), "tasks", "tasks");
	const col = tasks.columns;
	const info = await columnsOf(env, tasks.id);
	// A time → datetime with the house's own offset that day; no time → all-day.
	const start = t.time ? stamp(t.date, t.time) : t.date;

	const properties: Record<string, unknown> = { [col.title]: cell("title", t.title) };
	if (col.due) properties[col.due] = cell("date", start);
	if (col.start) properties[col.start] = cell("date", start);
	if (t.category && col.category) {
		properties[col.category] = cell(info[col.category]?.type, oneOf(col.category, info[col.category], t.category));
	}
	let note: string | undefined;
	const priority = col.priority ? info[col.priority] : undefined;
	if (priority?.type === "checkbox") properties[col.priority] = cell("checkbox", t.highPriority);
	else if (priority && t.highPriority) {
		const high = highOf(priority.options);
		if (high) properties[col.priority] = cell(priority.type, high);
		else note = `It isn't marked high priority: the ${col.priority} column has no choice that says so.`;
	}

	const page = (await notionFetch(env, "pages", {
		method: "POST",
		body: { parent: { type: "data_source_id", data_source_id: tasks.id }, properties },
	})) as { url: string };
	return { url: page.url, ...(note ? { note } : {}) };
}

export const NOTION_JOURNAL_TOOLS: ToolEntry[] = [
	{
		resident: false,
		blurb: "Write an entry to {companion}'s Journal in Notion — type, mood, tags, and the entry body.",
		keywords: [
			"journal", "diary", "log", "entry", "bedtime", "recap", "letter",
			"notion", "record", "write",
		],
		definition: {
			name: "write_journal_entry",
			description:
				"Write an entry to {companion}'s Journal — the shared brain. Use for significant moments, observations, letters, recaps. entry is the title; content is the markdown body; date defaults to today ({place}). Tell {user} when you've logged something. (This tool only WRITES. To read entries back, load notion_query_database via search_tools and query the journal by Date — don't text-search for dated entries.)",
			input_schema: {
				type: "object",
				properties: {
					entry: { type: "string", description: "The entry title — the moment in a line." },
					type: { type: "string", description: "Optional: what kind of entry, one of the journal's own Type choices. A wrong one is refused with the list." },
					content: { type: "string", description: "The entry body, markdown." },
					mood: { type: "string", description: "Optional: one of the journal's own Mood choices." },
					tags: {
						type: "array",
						items: { type: "string" },
						description: "Optional: tags from the journal's own Tags choices.",
					},
					notes: { type: "string", description: "Optional short Notes property." },
					date: { type: "string", description: "YYYY-MM-DD. Defaults to today in {place}." },
				},
				required: ["entry"],
			},
		},
		execute: async (env, _supabase, input) =>
			ok(await writeJournalEntry(env, input as unknown as JournalInput)),
	},
	{
		resident: false,
		blurb: "Add a task to {user}'s tasks list — title, date, optional time/category/priority.",
		keywords: [
			"task", "tasks", "todo", "reminder", "remind", "add", "create",
			"list", "due", "notion",
		],
		definition: {
			name: "create_task",
			description:
				"Add a real task row to {user}'s tasks list in Notion. Give it an action-oriented title and a date (YYYY-MM-DD, {place}); time (HH:MM) makes it a timed task, otherwise all-day. Use when {user} asks to be reminded of something, or to add something to the list.",
			input_schema: {
				type: "object",
				properties: {
					title: { type: "string", description: "Action-oriented task title." },
					date: { type: "string", description: "YYYY-MM-DD ({place})." },
					time: { type: "string", description: "Optional HH:MM ({place}) for a timed task." },
					category: { type: "string", description: "Optional: one of the tasks database's own Category choices." },
					high_priority: { type: "boolean", description: "Mark as high priority. Default false." },
				},
				required: ["title", "date"],
			},
		},
		execute: async (env, _supabase, input) => {
			const title = String(input.title ?? "").trim();
			const date = String(input.date ?? "").trim();
			if (!title) return err("A task needs a title.");
			if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err("date must be YYYY-MM-DD.");
			const time = typeof input.time === "string" && input.time.trim() ? input.time.trim() : null;
			if (time && !/^\d{2}:\d{2}$/.test(time)) return err("time must be HH:MM.");
			const r = await createTask(env, {
				title,
				date,
				time,
				category:
					typeof input.category === "string" && input.category.trim()
						? input.category.trim()
						: null,
				highPriority: input.high_priority === true,
			});
			return ok(JSON.stringify({ action: "task_created", title, date, url: r.url, ...(r.note ? { note: r.note } : {}) }));
		},
	},
];
