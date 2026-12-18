import { afterEach, describe, expect, it, vi } from "vitest";
import { pretendDb } from "./pretend-db";
import { NO_CHOICES, loadChoices, validateChoices } from "../src/notion-choices";
import { handleNotionCircuit } from "../src/routes/fusebox/notion";

const T = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";

describe("the owner's Notion choices, as saved", () => {
	it("keeps the databases picked and the columns matched, and drops a role left unused", () => {
		const v = validateChoices({
			tasks: [{ id: T, title: "Work tasks", columns: { title: "Name", due: "Due", status: "", nonsense: "x" } }],
			projects: [],
			journal: [],
			roots: { companion: "", workspace: "" },
		});
		expect(v).toEqual({ ok: true, choices: { tasks: [{ id: T, title: "Work tasks", columns: { title: "Name", due: "Due" } }], projects: [], journal: [], roots: { companion: "", workspace: "" } } });
	});

	it("can hold more than one database of a kind, but not the same one twice", () => {
		const two = { id: P, title: "Home", columns: { title: "Task" } };
		const v = validateChoices({ tasks: [{ id: T, title: "Work", columns: { title: "Name" } }, two, two] });
		expect(v.ok && v.choices.tasks.map((s) => s.id)).toEqual([T, P]);
	});

	it("needs nothing at all: every kind and both pages are optional", () => {
		expect(validateChoices({})).toEqual({ ok: true, choices: NO_CHOICES });
	});

	it("says what's wrong in the page's words", () => {
		expect(validateChoices({ tasks: [{ id: "nope", columns: { title: "Name" } }] })).toEqual({ ok: false, error: "One of the tasks databases isn't a Notion database." });
		expect(validateChoices({ journal: [{ id: T, title: "Journal", columns: {} }] })).toEqual({ ok: false, error: '"Journal" needs its name column.' });
		expect(validateChoices({ roots: { companion: "a page" } })).toEqual({ ok: false, error: "The companion's page isn't a Notion page id." });
		expect(validateChoices(null)).toEqual({ ok: false, error: "Nothing to save." });
	});

	it("a house with none saved has none, and the old mappings row isn't read", async () => {
		const house = pretendDb({ preferences: [{ key: "workshop.mappings", value: { tasks_ds: T } }] });
		expect(await loadChoices(house.db())).toEqual(NO_CHOICES);
	});
});

describe("the Notion page asks Notion", () => {
	let asked: string[];
	afterEach(() => vi.unstubAllGlobals());
	const notion = (answer: (path: string, body: Record<string, unknown>) => unknown) => {
		asked = [];
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
			asked.push(`${init?.method ?? "GET"} ${url.pathname} ${init?.body ?? ""}`.trim());
			return Response.json(answer(url.pathname, body));
		});
	};
	const env = { NOTION_VERSION: "2025-09-03", NOTION_TOKEN: { get: async () => "made-up" } } as unknown as Env;
	const ask = async (path: string) => {
		const url = new URL(`https://house.test/api/fusebox/${path}`);
		const res = await handleNotionCircuit(new Request(url) as never, url, env, pretendDb({ preferences: [] }).db(), {});
		return (await res!.json()) as Record<string, unknown>;
	};

	it("for every database, a page at a time, and searches when asked", async () => {
		notion((_p, body) =>
			body.start_cursor
				? { results: [{ id: P, title: [{ plain_text: "Home" }] }], has_more: false, next_cursor: null }
				: { results: [{ id: T, title: [{ plain_text: "Work" }] }], has_more: true, next_cursor: "more" },
		);
		expect(await ask("notion/databases")).toEqual({ ok: true, databases: [{ id: T, title: "Work" }], next: "more" });
		expect(await ask("notion/databases?cursor=more&q=home")).toEqual({ ok: true, databases: [{ id: P, title: "Home" }], next: null });
		expect(asked[1]).toContain('"query":"home"');
		expect(asked[1]).toContain('"start_cursor":"more"');
		expect(asked[0]).toContain('"page_size":100');
	});

	it("for a database's columns, with the choices a select offers", async () => {
		notion(() => ({
			title: [{ plain_text: "Work" }],
			properties: {
				a: { name: "Name", type: "title", title: {} },
				b: { name: "Stage", type: "status", status: { options: [{ name: "To do" }, { name: "Done" }] } },
				c: { name: "Due", type: "date", date: {} },
			},
		}));
		expect(await ask(`notion/columns?id=${T}`)).toEqual({
			ok: true,
			title: "Work",
			columns: [
				{ name: "Due", type: "date" },
				{ name: "Name", type: "title" },
				{ name: "Stage", type: "status", options: ["To do", "Done"] },
			],
		});
	});
});
