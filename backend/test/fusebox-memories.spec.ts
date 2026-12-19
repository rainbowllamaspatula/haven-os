import { describe, it, expect, vi, afterEach } from "vitest";
import {
	validateMemory,
	needsReembed,
	updateMemory,
	createMemory,
	importMemories,
	listMemories,
	embedMissing,
} from "../src/fusebox-memories";
import type { SupabaseClient } from "@supabase/supabase-js";

const ENV = { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "svc" } as unknown as Env;

afterEach(() => vi.unstubAllGlobals());

const embedOk = () =>
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(JSON.stringify({ embedding: [0.1, 0.2] }), { status: 200 })),
	);
const embedDown = () =>
	vi.stubGlobal("fetch", vi.fn(async () => new Response("embedder on fire", { status: 500 })));

// A recording supabase stub for the memories table: one existing row, and a
// log of every write that reaches the table.
function memoriesDb(existing: Record<string, unknown> | null) {
	const writes: Array<{ kind: string; payload?: unknown }> = [];
	const db = {
		from: () => ({
			select: () => ({
				eq: () => ({
					maybeSingle: async () => ({ data: existing, error: null }),
				}),
			}),
			update: (payload: unknown) => {
				return { eq: async () => (writes.push({ kind: "update", payload }), { error: null }) };
			},
			insert: (payload: unknown) => {
				writes.push({ kind: "insert", payload });
				return { select: () => ({ single: async () => ({ data: { id: "new-id" }, error: null }) }) };
			},
		}),
	} as unknown as SupabaseClient;
	return { db, writes };
}

const EXISTING = {
	id: "m1",
	title: "Robo",
	content: "The robot vacuum.",
	type: "canon",
	category: "systems",
	tags: ["home"],
	entry_date: null,
	core: false,
	active: true,
};

describe("validateMemory", () => {
	it("accepts a clean row with defaults (active true, core false)", () => {
		const v = validateMemory({ title: "T", content: "C", type: "canon", category: "lore" });
		expect(v.ok).toBe(true);
		if (v.ok) expect(v.row).toMatchObject({ active: true, core: false, tags: [] });
	});

	it("rejects unknown types and categories, naming the valid sets", () => {
		const t = validateMemory({ title: "T", content: "C", type: "vibe", category: "lore" });
		expect(t.ok).toBe(false);
		if (!t.ok) expect(t.error).toContain("anchor");
		const c = validateMemory({ title: "T", content: "C", type: "canon", category: "vibes" });
		expect(c.ok).toBe(false);
		if (!c.ok) expect(c.error).toContain("dynamic");
	});

	it("requires entry_date for daily/weekly rows", () => {
		const v = validateMemory({ title: "T", content: "C", type: "daily", category: "general" });
		expect(v.ok).toBe(false);
		if (!v.ok) expect(v.error).toContain("entry_date");
	});
});

describe("needsReembed - the title\\ncontent rule", () => {
	it("content change re-embeds", () => {
		expect(needsReembed(EXISTING, { content: "different" })).toBe(true);
	});
	it("TITLE change re-embeds too — the embed input is title\\ncontent", () => {
		expect(needsReembed(EXISTING, { title: "Robo the vacuum" })).toBe(true);
	});
	it("no text change means no re-embed", () => {
		expect(needsReembed(EXISTING, {})).toBe(false);
		expect(needsReembed(EXISTING, { title: "Robo", content: "The robot vacuum." })).toBe(false);
	});
});

describe("updateMemory - embed-first, write-only-on-success", () => {
	it("re-embeds on a content edit and includes the fresh vector in the write", async () => {
		embedOk();
		const { db, writes } = memoriesDb(EXISTING);
		const result = await updateMemory(ENV, db, "m1", { content: "New content." });
		expect(result).toEqual({ ok: true, reembedded: true });
		const update = writes.find((w) => w.kind === "update")?.payload as Record<string, unknown>;
		expect(update.embedding).toBe(JSON.stringify([0.1, 0.2]));
	});

	it("🔴 rejects the save when embedding fails — the old row is untouched", async () => {
		embedDown();
		const { db, writes } = memoriesDb(EXISTING);
		const result = await updateMemory(ENV, db, "m1", { content: "New content." });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("NOT saved");
		expect(writes).toHaveLength(0); // nothing reached the table
	});

	it("a flag-only edit (archive) skips the re-embed and writes no vector", async () => {
		embedDown(); // embedder is DOWN — and the archive must still succeed
		const { db, writes } = memoriesDb(EXISTING);
		const result = await updateMemory(ENV, db, "m1", { active: false });
		expect(result).toEqual({ ok: true, reembedded: false });
		const update = writes.find((w) => w.kind === "update")?.payload as Record<string, unknown>;
		expect(update.embedding).toBeUndefined();
		expect(update.active).toBe(false);
	});

	it("retitling a daily row inherits its entry_date instead of tripping validation", async () => {
		embedOk();
		const daily = { ...EXISTING, type: "daily", entry_date: "2026-07-17" };
		const { db, writes } = memoriesDb(daily);
		const result = await updateMemory(ENV, db, "m1", { title: "Renamed" });
		expect(result.ok).toBe(true);
		const update = writes.find((w) => w.kind === "update")?.payload as Record<string, unknown>;
		expect(update.entry_date).toBe("2026-07-17");
	});
});

describe("createMemory - embed-first on the way in", () => {
	it("inserts with the vector when embedding succeeds", async () => {
		embedOk();
		const { db, writes } = memoriesDb(null);
		const result = await createMemory(ENV, db, {
			title: "T",
			content: "C",
			type: "canon",
			category: "lore",
		});
		expect(result).toEqual({ ok: true, id: "new-id" });
		const insert = writes.find((w) => w.kind === "insert")?.payload as Record<string, unknown>;
		expect(insert.embedding).toBe(JSON.stringify([0.1, 0.2]));
	});

	it("writes nothing when embedding fails", async () => {
		embedDown();
		const { db, writes } = memoriesDb(null);
		const result = await createMemory(ENV, db, {
			title: "T",
			content: "C",
			type: "canon",
			category: "lore",
		});
		expect(result.ok).toBe(false);
		expect(writes).toHaveLength(0);
	});
});

describe("importMemories - per-row failures, never fatal", () => {
	it("reports the malformed row by index and inserts the rest", async () => {
		embedOk();
		const { db } = memoriesDb(null);
		const result = await importMemories(ENV, db, [
			{ title: "Good", content: "C", type: "canon", category: "lore" },
			{ title: "Bad", content: "C", type: "nonsense", category: "lore" },
			{ title: "Also good", content: "C", type: "anchor", category: "people" },
		]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.report.inserted).toBe(2);
		expect(result.report.failed).toHaveLength(1);
		expect(result.report.failed[0]).toMatchObject({ index: 1, title: "Bad" });
	});

	it("refuses a non-array body outright", async () => {
		const { db } = memoriesDb(null);
		const result = await importMemories(ENV, db, { not: "an array" });
		expect(result.ok).toBe(false);
	});
});

// ── Memories with no embedding (audit 3.13, 10 Nov 2026) ─────────────────────
// A non-core memory is only ever found by similarity to its vector, so a row
// with no vector can never be recalled — and nothing errors. Thirteen live rows
// were like that. The list now says so, and embedMissing gives them one.

type Row = Record<string, unknown>;

/** A small in-memory memories table: select / update with eq, is, order, limit. */
function memoryTable(rows: Row[]) {
	const from = () => {
		const filters: Array<(r: Row) => boolean> = [];
		let patch: Row | null = null;
		let cap = Infinity;
		const run = () => {
			const hit = rows.filter((r) => filters.every((f) => f(r)));
			if (patch) for (const r of hit) Object.assign(r, patch);
			return { data: hit.slice(0, cap).map((r) => ({ ...r })), error: null };
		};
		const b: Record<string, unknown> = {
			select: () => b,
			update: (p: Row) => ((patch = p), b),
			eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
			is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), b),
			or: () => b,
			order: () => b,
			limit: (n: number) => ((cap = n), b),
			then: (resolve: (v: unknown) => unknown) => Promise.resolve(resolve(run())),
		};
		return b;
	};
	return { from } as unknown as SupabaseClient;
}

const mem = (id: string, over: Row = {}): Row => ({
	id,
	title: `Title ${id}`,
	content: `Content ${id}`,
	type: "canon",
	category: "lore",
	tags: [],
	core: false,
	active: true,
	entry_date: null,
	created_at: "2026-06-01T00:00:00Z",
	updated_at: "2026-06-01T00:00:00Z",
	embedding: null,
	...over,
});

describe("memories with no embedding", () => {
	/** Looking for a key in the house's database isn't the embedder being asked. None there. */
	const embedderOnly = (answer: typeof fetch) => (async (to, init) => (String(to instanceof Request ? to.url : to).includes("/rest/v1/") ? Response.json([]) : answer(to, init))) as typeof fetch;

	it("the list marks each row and counts every missing one, whatever the filter", async () => {
		const rows = [mem("a", { embedding: "[0.1]" }), mem("b"), mem("c", { active: false })];
		const out = await listMemories(memoryTable(rows), { active: "active" });
		expect(out.ok).toBe(true);
		if (!out.ok) return;
		expect(out.memories.map((m) => [(m as Row).id, (m as Row).has_embedding])).toEqual([
			["a", true],
			["b", false],
		]);
		expect(out.missing_embeddings).toBe(2); // b, and archived c — not in this list, still unfindable
		// The vector itself is never sent to the panel.
		expect(Object.keys(out.memories[0])).toContain("has_embedding");
	});

	it("embedMissing embeds title + content and writes ONLY the vector", async () => {
		const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ embedding: [0.1, 0.2] }), { status: 200 }));
		vi.stubGlobal("fetch", embedderOnly(fetchSpy));
		const rows = [mem("a", { embedding: "[0.9]" }), mem("b"), mem("c", { active: false })];
		const out = await embedMissing(ENV, memoryTable(rows));
		expect(out).toEqual({ ok: true, report: { embedded: 2, failed: [], remaining: 0 } });
		expect(rows.map((r) => r.embedding)).toEqual(["[0.9]", "[0.1,0.2]", "[0.1,0.2]"]); // a kept its own
		expect(rows[1]).toMatchObject({ title: "Title b", content: "Content b", updated_at: "2026-06-01T00:00:00Z" });
		// The same text every other path embeds: title, newline, content.
		const sent = fetchSpy.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)).text);
		expect(sent.sort()).toEqual(["Title b\nContent b", "Title c\nContent c"]);
	});

	it("a row that fails is reported and left alone; the rest still get theirs", async () => {
		let n = 0;
		vi.stubGlobal(
			"fetch",
			embedderOnly(async () => (++n === 1 ? new Response("embedder on fire", { status: 500 }) : new Response(JSON.stringify({ embedding: [0.3] }), { status: 200 }))),
		);
		const rows = [mem("a"), mem("b")];
		const out = await embedMissing(ENV, memoryTable(rows));
		expect(out.ok).toBe(true);
		if (!out.ok) return;
		expect(out.report.embedded).toBe(1);
		expect(out.report.failed).toHaveLength(1);
		expect(out.report.failed[0].error).toContain("embed 500");
		expect(out.report.remaining).toBe(1);
		expect(rows.filter((r) => r.embedding === null)).toHaveLength(1);
	});

	it("does nothing, and says so, when every memory already has one", async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
		const out = await embedMissing(ENV, memoryTable([mem("a", { embedding: "[0.1]" })]));
		expect(out).toEqual({ ok: true, report: { embedded: 0, failed: [], remaining: 0 } });
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
