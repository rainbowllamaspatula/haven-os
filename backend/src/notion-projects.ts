/**
 * Projects, read live from the owner's Notion: the Workshop's Projects tool.
 *
 * Deliberately not copied into the house's own database: it feeds one occasional
 * panel, with no ambient tile and no tool for the companion, so it reads Notion
 * behind a short in-Worker cache. It only ever queries. Nothing is written, not
 * to Notion and not here.
 *
 * Which database is workshop.mappings (the Fuse Box), read on every fetch, so a
 * repoint is live without a deploy.
 */
import { loadWorkshopMappings } from "./config";
import { queryAll, type NotionPage } from "./notion-reader";

type NotionProp = NotionPage["properties"][string];

// The property names it expects that database to have.
const PROP = {
	title: "Project",
	status: "Status",
	priority: "Priority",
	category: "Category",
	target: "Target",
	completion: "Completion Date",
} as const;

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

function buildProject(page: NotionPage): Project {
	const props = page.properties;
	return {
		id: page.id,
		project: plainTitle(props[PROP.title]) || "(untitled)",
		status: getSelect(props[PROP.status]),
		priority: getSelect(props[PROP.priority]),
		category: getMultiSelect(props[PROP.category]),
		target: getDateStart(props[PROP.target]),
		completion_date: getDateStart(props[PROP.completion]),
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
		const pages = await queryAll(env, (await loadWorkshopMappings(env)).projects_ds);
		const data = pages.map(buildProject);
		cache = { at: now, data };
		return data;
	} catch (err) {
		if (cache) return cache.data; // last-good beats a blank panel
		throw err;
	}
}
