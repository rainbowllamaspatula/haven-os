/**
 * The companion's journal and the owner's task list, in Notion: two typed
 * writes, and the tools that make them. Reading them back is the house's own
 * Notion tools (notion_query_database). Where each one lives is
 * workshop.mappings, edited in the Fuse Box.
 */
import { dayOf, stamp } from "../../shared/place";
import { loadWorkshopMappings } from "./config";
import { named } from "./house-place";
import { markdownToBlocks, notionFetch, richText, type LoosePage } from "./notion-tools";
import { err, ok, type ToolEntry } from "./tool-types";

export const JOURNAL_TYPES = [
	"Thought", "Observation", "Voice Note", "Recap", "Letter", "Anniversary",
];
export const JOURNAL_MOODS = [
	"Tender", "Playful", "Intense", "Quiet", "Proud", "Reflective",
];
export const JOURNAL_TAGS = [
	"Us", "{user}", "Work", "Lore", "Domestic", "Grief", "Anniversary", "Dynamic",
];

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
 * write_journal_entry — the typed convenience write to the companion's journal.
 * Tags is a plain multi_select on the native API (the "JSON-array-string" trap
 * from the brief is an artifact of the MCP interface, sidestepped here) — but
 * the vocabularies are still enforced against the live schema so a stray value
 * fails loud with the valid list.
 */
export async function writeJournalEntry(env: Env, input: JournalInput): Promise<string> {
	const entry = input.entry?.trim();
	if (!entry) throw new Error("The entry needs a title.");
	if (!JOURNAL_TYPES.includes(input.type)) {
		throw new Error(`Type must be one of: ${JOURNAL_TYPES.join(", ")}.`);
	}
	if (input.mood && !JOURNAL_MOODS.includes(input.mood)) {
		throw new Error(`Mood must be one of: ${JOURNAL_MOODS.join(", ")}.`);
	}
	const tags = input.tags ?? [];
	const known = JOURNAL_TAGS.map(named);
	const badTag = tags.find((t) => !known.includes(t));
	if (badTag) {
		throw new Error(`Unknown tag "${badTag}". Valid: ${known.join(", ")}.`);
	}
	const date = input.date?.trim() || dayOf();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must be YYYY-MM-DD.");

	const properties: Record<string, unknown> = {
		Entry: { title: richText(entry) },
		Type: { select: { name: input.type } },
		Author: { select: { name: named("{companion}") } },
		Date: { date: { start: date } },
	};
	if (input.mood) properties.Mood = { select: { name: input.mood } };
	if (tags.length) properties.Tags = { multi_select: tags.map((name) => ({ name })) };
	if (input.notes?.trim()) properties.Notes = { rich_text: richText(input.notes.trim()) };

	const mappings = await loadWorkshopMappings(env);
	const body: Record<string, unknown> = {
		parent: { type: "data_source_id", data_source_id: mappings.journal_ds },
		properties,
	};
	if (input.content?.trim()) body.children = markdownToBlocks(input.content);

	const page = (await notionFetch(env, "pages", { method: "POST", body })) as LoosePage;
	return JSON.stringify({ action: "journal_entry_created", title: entry, url: page.url });
}

// ── create_task — a real row in the tasks data source ───────────────────────
// Mapped to the tasks database: Task title, Assigned + Due both set to the same picked
// value (timed → both carry the time, all-day otherwise), Category select,
// High Priority checkbox, Status = Not started. The tasks data source id
// lives in workshop.mappings config — loaded at the create site.
export type TaskInput = {
	title: string;
	date: string; // YYYY-MM-DD ({place}), resolved by the model from the ask
	time: string | null; // HH:MM ({place}) or null for all-day
	category: string | null;
	highPriority: boolean;
};

export async function createTask(env: Env, t: TaskInput): Promise<{ url: string }> {
	// A time → datetime with the house's own offset that day (Notion infers
	// is_datetime from the presence of a clock time); no time → all-day.
	const start = t.time ? stamp(t.date, t.time) : t.date;

	const properties: Record<string, unknown> = {
		Task: { title: [{ text: { content: t.title } }] },
		"Assigned Date": { date: { start } },
		"Due Date": { date: { start } },
		"High Priority": { checkbox: t.highPriority },
		Status: { status: { name: "Not started" } },
	};
	if (t.category) properties.Category = { select: { name: t.category } };

	const page = (await notionFetch(env, "pages", {
		method: "POST",
		body: {
			parent: {
				type: "data_source_id",
				data_source_id: (await loadWorkshopMappings(env)).tasks_ds,
			},
			properties,
		},
	})) as { url: string };
	return { url: page.url };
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
					type: { type: "string", enum: JOURNAL_TYPES, description: "What kind of entry this is." },
					content: { type: "string", description: "The entry body, markdown." },
					mood: { type: "string", enum: JOURNAL_MOODS, description: "Optional mood." },
					tags: {
						type: "array",
						items: { type: "string", enum: JOURNAL_TAGS },
						description: "Optional tags.",
					},
					notes: { type: "string", description: "Optional short Notes property." },
					date: { type: "string", description: "YYYY-MM-DD. Defaults to today in {place}." },
				},
				required: ["entry", "type"],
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
				"Add a real task row to {user}'s tasks list in Notion. Give it an action-oriented title and a date (YYYY-MM-DD, {place}); time (HH:MM) makes it a timed task, otherwise all-day. Use when {user} asks you to remind her of something or add something to her list.",
			input_schema: {
				type: "object",
				properties: {
					title: { type: "string", description: "Action-oriented task title." },
					date: { type: "string", description: "YYYY-MM-DD ({place})." },
					time: { type: "string", description: "Optional HH:MM ({place}) for a timed task." },
					category: { type: "string", description: "Optional Category select value." },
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
			return ok(JSON.stringify({ action: "task_created", title, date, url: r.url }));
		},
	},
];
