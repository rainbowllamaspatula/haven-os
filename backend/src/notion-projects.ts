/**
 * Projects, read live from the owner's Notion: the Workshop's Projects tool.
 *
 * Which databases, and which column is which, are the owner's choices in the
 * Fuse Box's Notion page (notion-choices.ts, Wave 7b): every projects database
 * they picked, merged. A column they didn't match comes back empty. It only
 * ever reads, behind a short in-Worker cache.
 */
import { choicesOf } from "./notion-columns";
import type { Source } from "./notion-choices";
import { queryAll, type NotionPage } from "./notion-reader";

type NotionProp = NotionPage["properties"][string];

// One project as the Workshop tool needs it. Sorting and the status→pill mapping
// are the client's job; this stays the raw, thin data shape. Dates are the raw
// Notion `start` (date-only "YYYY-MM-DD" or null) — the client formats them.
export type Project = {
	id: string;
	project: string;
	status: string | null;
	priority: string | null;
	category: string[];
	target: string | null;
	completion_date: string | null;
	url: string;
};

// --- Property extractors ---
function plainTitle(prop: NotionProp | undefined): string {
	return (prop?.title ?? []).map((t) => t.plain_text).join("").trim();
}
function getSelect(prop: NotionProp | undefined): string | null {
	return prop?.select?.name ?? prop?.status?.name ?? null;
}
function getMultiSelect(prop: NotionProp | undefined): string[] {
	return (prop?.multi_select ?? []).map((o) => o.name);
}
// The raw date `start` (date-only "YYYY-MM-DD" or a datetime), or null. The
// client formats it; the reader doesn't parse it into a Date (which would risk a
// timezone shift on a date-only value).
function getDateStart(prop: NotionProp | undefined): string | null {
	return prop?.date?.start ?? null;
}

/** A select's one value or a multi-select's several, as a list. */
function getChoices(prop: NotionProp | undefined): string[] {
	const one = getSelect(prop);
	return one ? [one] : getMultiSelect(prop);
}

function buildProject(page: NotionPage, c: Source["columns"]): Project {
	const props = page.properties;
	const at = (role: string) => (c[role] ? props[c[role]] : undefined);
	return {
		id: page.id,
		project: plainTitle(at("title")) || "(untitled)",
		status: getSelect(at("status")),
		priority: getSelect(at("priority")),
		category: getChoices(at("category")),
		target: getDateStart(at("target")),
		completion_date: getDateStart(at("completed")),
		url: page.url,
	};
}

// Short in-Worker cache. The panel is an
// occasional scan, so freshness-within-a-minute is ample; the cache just stops
// rapid re-opens hammering the Notion API. Per-isolate and best-effort by
// design — that's all this needs to be.
const PROJECTS_CACHE_TTL_MS = 60_000;
let cache: { at: number; data: Project[] } | null = null;

/**
 * The projects, live (cached ~60s). On a failed read, serve last-good
 * rather than blanking; only a failure with no last-good throws, so the route
 * can surface it.
 */
export async function getProjects(env: Env): Promise<Project[]> {
	const now = Date.now();
	if (cache && now - cache.at < PROJECTS_CACHE_TTL_MS) return cache.data;

	try {
		const sources = (await choicesOf(env)).projects;
		if (!sources.length) throw new Error("No projects database is picked yet. In the Fuse Box, open Notion and pick one.");
		const lists = await Promise.all(sources.map(async (s) => (await queryAll(env, s.id)).map((p) => buildProject(p, s.columns))));
		const data = lists.flat();
		cache = { at: now, data };
		return data;
	} catch (err) {
		if (cache) return cache.data; // last-good beats a blank panel
		throw err;
	}
}
