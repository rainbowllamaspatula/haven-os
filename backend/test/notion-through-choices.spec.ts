import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetColumns } from "../src/notion-columns";
import { createTask, writeJournalEntry } from "../src/notion-journal";
import { notionBoardTasks } from "../src/notion-board";
import { db } from "../src/config";

// A house whose owner picked a tasks database and a journal on the Notion page, with
// columns called whatever their Notion calls them, and a pretend Notion behind it.
const TASKS = "11111111-1111-4111-8111-111111111111";
const JOURNAL = "22222222-2222-4222-8222-222222222222";
const CHOICES = {
	tasks: [{ id: TASKS, title: "To do", columns: { title: "What", due: "When", status: "Stage", category: "Area", priority: "Urgent" } }],
	projects: [],
	journal: [{ id: JOURNAL, title: "Diary", columns: { title: "Headline", date: "Day", type: "Kind", tags: "Labels", author: "By" } }],
	roots: { companion: "", workspace: "" },
};
const SCHEMA: Record<string, unknown> = {
	[TASKS]: {
		properties: {
			a: { name: "What", type: "title" },
			b: { name: "When", type: "date" },
			c: { name: "Stage", type: "status", status: { options: [{ id: "s1", name: "Not yet" }, { id: "s2", name: "Finished" }], groups: [{ name: "Complete", option_ids: ["s2"] }] } },
			d: { name: "Area", type: "select", select: { options: [{ name: "Home" }, { name: "Work" }] } },
			e: { name: "Urgent", type: "checkbox" },
			f: { name: "Untouched", type: "rich_text" },
		},
	},
	[JOURNAL]: {
		properties: {
			a: { name: "Headline", type: "title" },
			b: { name: "Day", type: "date" },
			c: { name: "Kind", type: "select", select: { options: [{ name: "Thought" }, { name: "Letter" }] } },
			d: { name: "Labels", type: "multi_select", multi_select: { options: [{ name: "Garden" }, { name: "Us" }] } },
			e: { name: "By", type: "rich_text" },
		},
	},
};

let sent: { path: string; body: Record<string, unknown> }[];
const env = { NOTION_VERSION: "2025-09-03", NOTION_TOKEN: { get: async () => "made-up" }, SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "made-up", HOUSE_TIMEZONE: "Europe/London" } as unknown as Env;

beforeEach(() => {
	sent = [];
	forgetColumns();
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
		if (url.host === "db.test") {
			const key = url.searchParams.get("key");
			if (key === "eq.workshop.notion") return Response.json([{ value: CHOICES }]);
			return Response.json([]);
		}
		sent.push({ path: url.pathname, body });
		const ds = /\/v1\/data_sources\/([\w-]+)$/.exec(url.pathname);
		if (ds) return Response.json(SCHEMA[ds[1]]);
		if (url.pathname.endsWith("/query")) {
			return Response.json({
				results: [
					{ id: "t1", properties: { What: { type: "title", title: [{ plain_text: "Pay the gas" }] }, When: { type: "date", date: { start: "2026-12-17" } }, Area: { type: "select", select: { name: "Home" } } } },
					{ id: "t2", properties: { What: { type: "title", title: [{ plain_text: "Ring the vet" }] }, When: { type: "date", date: { start: "2026-12-18T09:30:00.000+00:00" } } } },
				],
			});
		}
		return Response.json({ url: "https://notion.test/new" });
	});
});
afterEach(() => vi.unstubAllGlobals());

const written = () => sent.find((s) => s.path === "/v1/pages")!.body as { parent: unknown; properties: Record<string, unknown> };

describe("a task the companion adds", () => {
	it("goes in the owner's own columns, and nowhere else", async () => {
		await createTask(env, { title: "Book the dentist", date: "2026-12-20", time: null, category: "Home", highPriority: true });
		const { parent, properties } = written();
		expect(parent).toEqual({ type: "data_source_id", data_source_id: TASKS });
		expect(properties).toEqual({
			What: { title: [{ type: "text", text: { content: "Book the dentist" } }] },
			When: { date: { start: "2026-12-20" } },
			Area: { select: { name: "Home" } },
			Urgent: { checkbox: true },
		});
	});

	it("is marked high in a priority column of choices, whatever it calls that", async () => {
		const was = SCHEMA[TASKS] as { properties: Record<string, unknown> };
		const withChoices = (...names: string[]) => {
			forgetColumns();
			sent = [];
			SCHEMA[TASKS] = { properties: { ...was.properties, e: { name: "Urgent", type: "select", select: { options: names.map((name) => ({ name })) } } } };
		};
		const add = (highPriority: boolean) => createTask(env, { title: "x", date: "2026-12-20", time: null, category: null, highPriority });
		try {
			withChoices("Low", "Medium", "High");
			expect(await add(true)).toEqual({ url: "https://notion.test/new" });
			expect(written().properties.Urgent).toEqual({ select: { name: "High" } });

			withChoices("Low", "🔥 Urgent!");
			await add(true);
			expect(written().properties.Urgent).toEqual({ select: { name: "🔥 Urgent!" } });

			// Not high: the column is left alone, not marked low.
			withChoices("Low", "High");
			await add(false);
			expect(Object.keys(written().properties)).not.toContain("Urgent");

			// Nothing there means high: the task still goes in, and it says so.
			withChoices("Red", "Blue");
			expect((await add(true)).note).toContain("Urgent");
			expect(Object.keys(written().properties)).not.toContain("Urgent");
		} finally {
			SCHEMA[TASKS] = was;
			forgetColumns();
		}
	});

	it("leaves the status to the database's own default", async () => {
		await createTask(env, { title: "x", date: "2026-12-20", time: null, category: null, highPriority: false });
		expect(Object.keys(written().properties)).not.toContain("Stage");
	});

	it("won't invent a category the column doesn't offer", async () => {
		await expect(createTask(env, { title: "x", date: "2026-12-20", time: null, category: "Garden", highPriority: false })).rejects.toThrow('"Garden" isn\'t one of the Area choices: "Home", "Work".');
	});
});

describe("a journal entry the companion writes", () => {
	it("goes in the owner's own columns, with the companion's name where they asked for it", async () => {
		await writeJournalEntry(env, { entry: "Frost on the shed", type: "Thought", tags: ["Garden"], date: "2026-12-18" });
		const { parent, properties } = written();
		expect(parent).toEqual({ type: "data_source_id", data_source_id: JOURNAL });
		expect(Object.keys(properties).sort()).toEqual(["By", "Day", "Headline", "Kind", "Labels"]);
		expect(properties.Kind).toEqual({ select: { name: "Thought" } });
		expect(properties.Labels).toEqual({ multi_select: [{ name: "Garden" }] });
	});

	it("needs no type at all, and refuses one the journal doesn't have, with the list", async () => {
		await writeJournalEntry(env, { entry: "Quiet day", date: "2026-12-18" } as never);
		expect(Object.keys(written().properties)).not.toContain("Kind");
		await expect(writeJournalEntry(env, { entry: "x", type: "Dynamic" })).rejects.toThrow('"Dynamic" isn\'t one of the Kind choices: "Thought", "Letter".');
		await expect(writeJournalEntry(env, { entry: "x", tags: ["Grief"] } as never)).rejects.toThrow("Labels choices");
	});
});

describe("who wrote a journal entry", () => {
	it("is left blank when the column is a choice list without the companion's name, and the entry still goes in", async () => {
		const journal = SCHEMA[JOURNAL] as { properties: Record<string, unknown> };
		const was = journal.properties.e;
		journal.properties.e = { name: "By", type: "select", select: { options: [{ name: "Someone else" }] } };
		try {
			await writeJournalEntry(env, { entry: "Still written", date: "2026-12-18" } as never);
			expect(Object.keys(written().properties)).not.toContain("By");
			expect(Object.keys(written().properties)).toContain("Headline");
		} finally {
			journal.properties.e = was;
		}
	});
});

describe("the tasks on the Noticeboard", () => {
	it("are due today or before, not done by the status's own Complete group, across the owner's columns", async () => {
		const board = await notionBoardTasks(db(env), { today: "2026-12-18" }, env);
		const query = sent.find((s) => s.path.endsWith("/query"))!.body;
		expect(query.filter).toEqual({ and: [{ property: "When", date: { on_or_before: "2026-12-18" } }, { property: "Stage", status: { does_not_equal: "Finished" } }] });
		expect(board.counts).toEqual({ today: 1, overdue: 1 });
		expect(board.items.map((t) => [t.title, t.overdue, t.due_time, t.tags])).toEqual([
			["Pay the gas", true, null, ["Home"]],
			["Ring the vet", false, "09:30", []],
		]);
	});
});
