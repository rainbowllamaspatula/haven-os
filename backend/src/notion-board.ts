/**
 * What Haven's Notion rooms put on the Noticeboard (rooms.ts `board`, Wave 7b
 * item 3): today's and overdue tasks from the owner's tasks databases, and the
 * newest entry in the companion's journal. Both go through the owner's choices
 * (notion-choices.ts). A database without a due-date or date column matched
 * has nothing to offer, and says nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BoardJournal, BoardTasks } from "./room-code";
import { db } from "./config";
import { columnsOf } from "./notion-columns";
import { loadChoices } from "./notion-choices";
import { notionFetch } from "./notion-tools";

type Page = { id: string; properties: Record<string, { type?: string; title?: { plain_text?: string }[]; rich_text?: { plain_text?: string }[]; date?: { start?: string } | null; multi_select?: { name?: string }[]; select?: { name?: string } | null }> };

const text = (p: Page["properties"][string] | undefined) => (p?.title ?? p?.rich_text ?? []).map((t) => t.plain_text ?? "").join("").trim();

/** Due today or before, not done: across every tasks database with a due date matched. */
export async function notionBoardTasks(supabase: SupabaseClient, at: { today: string }, env: Env): Promise<BoardTasks> {
	const items: BoardTasks["items"] = [];
	for (const s of (await loadChoices(supabase)).tasks) {
		const due = s.columns.due;
		if (!due) continue;
		const info = await columnsOf(env, s.id);
		const status = s.columns.status ? info[s.columns.status] : undefined;
		// Done means the status's own "Complete" group, or a ticked box. A plain select can't say, so nothing is left out.
		const notDone =
			status?.type === "status" && status.done.length
				? status.done.map((name) => ({ property: s.columns.status, status: { does_not_equal: name } }))
				: status?.type === "checkbox"
					? [{ property: s.columns.status, checkbox: { equals: false } }]
					: [];
		const found = (await notionFetch(env, `data_sources/${s.id}/query`, {
			method: "POST",
			body: { page_size: 100, filter: { and: [{ property: due, date: { on_or_before: at.today } }, ...notDone] } },
		})) as { results?: Page[] };
		for (const page of found.results ?? []) {
			const start = page.properties[due]?.date?.start ?? null;
			const day = start?.slice(0, 10) ?? null;
			const tags = s.columns.category ? [page.properties[s.columns.category]?.select?.name, ...(page.properties[s.columns.category]?.multi_select ?? []).map((t) => t.name)].filter((t): t is string => !!t) : [];
			items.push({
				id: page.id,
				title: text(page.properties[s.columns.title]) || "(untitled)",
				due_date: day,
				due_time: start && start.length > 10 ? start.slice(11, 16) : null,
				overdue: !!day && day < at.today,
				tags,
			});
		}
	}
	items.sort((a, b) => (a.due_date ?? "").localeCompare(b.due_date ?? "") || (a.due_time ?? "").localeCompare(b.due_time ?? ""));
	return { items, counts: { today: items.filter((t) => !t.overdue).length, overdue: items.filter((t) => t.overdue).length } };
}

/** The newest entry in the first journal database, by its date column. */
export async function notionBoardJournal(env: Env): Promise<BoardJournal> {
	const j = (await loadChoices(db(env))).journal[0];
	if (!j?.columns.date) return { stale: false, latest: null };
	const found = (await notionFetch(env, `data_sources/${j.id}/query`, {
		method: "POST",
		body: { page_size: 1, sorts: [{ property: j.columns.date, direction: "descending" }] },
	})) as { results?: Page[] };
	const page = found.results?.[0];
	if (!page) return { stale: false, latest: null };
	const date = page.properties[j.columns.date]?.date?.start?.slice(0, 10) ?? null;
	const notes = j.columns.notes ? text(page.properties[j.columns.notes]) : "";
	return {
		stale: false,
		latest: { id: page.id, title: text(page.properties[j.columns.title]) || "(untitled)", dayLabel: null, date, excerpt: notes.slice(0, 280), author: null },
	};
}
