/**
 * The Workshop's Notion finder: a read-only window across everything in Notion
 * the house can see. A recently-edited list by default, full-text search on a
 * query, and each result tagged with the area it lives in so the screen can
 * colour its spine.
 *
 * Notion hands back only one parent level, but pages nest, so the area comes from
 * walking parents up to a known root: shared ancestors are remembered, the depth
 * is capped, and anything unknown is neutral. Nothing is written.
 */

import { createClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "./http";
import { choicesOf } from "./notion-columns";
import { authHeaders } from "./notion";

const NOTION_API = "https://api.notion.com/v1";

// Known roots for area detection, normalised (dashes stripped, lower-cased) so
// dashed and undashed ids compare equal. They're workshop.mappings config (the
// Fuse Box), loaded once per search and threaded through the walk — never per result.
const norm = (id: string) => id.replace(/-/g, "").toLowerCase();

type NotionRoots = {
	journalDs: string;
	projectsDb: string;
	projectsDs: string;
	companionRoot: string;
	workspaceRoot: string;
	/** Db/data-source title prefixes excluded from the finder (config). */
	excludePrefixes: string[];
};

async function loadRoots(env: Env): Promise<NotionRoots> {
	// The owner's Notion choices (notion-choices.ts). Any of these can be unset: an empty one matches nothing.
	const m = await choicesOf(env);
	// The exclude list is optional config (`workshop.finder_excludes`, an array
	// of title prefixes, case-insensitive) — absence just means nothing excluded.
	let excludePrefixes: string[] = [];
	try {
		const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
			auth: { persistSession: false, autoRefreshToken: false },
		});
		const { data } = await supabase
			.from("preferences")
			.select("value")
			.eq("key", "workshop.finder_excludes")
			.maybeSingle();
		if (Array.isArray(data?.value)) {
			excludePrefixes = (data.value as unknown[])
				.map((v) => String(v).trim().toLowerCase())
				.filter(Boolean);
		}
	} catch {
		// Best-effort — a failed read only widens the finder, never breaks it.
	}
	return {
		journalDs: norm(m.journal[0]?.id ?? ""),
		// Only data sources are picked now; a projects database is known by its data source.
		projectsDb: "",
		projectsDs: norm(m.projects[0]?.id ?? ""),
		companionRoot: norm(m.roots.companion),
		workspaceRoot: norm(m.roots.workspace),
		excludePrefixes,
	};
}

// How far up the ancestry to walk before giving up and defaulting to neutral.
// Six covers the deepest known case (page → Projects row → data source →
// database → its page → …) with headroom.
const WALK_CAP = 6;

/** The area a result lives in — drives the spine colour on the client. */
export type Area = "journal" | "companion" | "project-child" | "else";

/** One search/recent result, with its resolved area. */
export type NotionResult = {
	id: string;
	title: string;
	url: string;
	last_edited_time: string;
	area: Area;
	breadcrumb: string | null;
};

// --- Notion shapes (loose; the payload is large) ---
type ParentRef =
	| { type: "data_source_id"; data_source_id: string; database_id?: string }
	| { type: "database_id"; database_id: string }
	| { type: "page_id"; page_id: string }
	| { type: "block_id"; block_id: string }
	| { type: "workspace"; workspace: true };
type RichText = { plain_text: string };
type NotionProp = { type: string; title?: RichText[] };
type NotionPage = {
	object: "page" | "database" | string;
	id: string;
	url: string;
	last_edited_time: string;
	parent: ParentRef;
	properties?: Record<string, NotionProp>;
	title?: RichText[]; // databases carry their title here
};

/** The plain title of a page (its title-typed property) or a database (top-level title). */
function resultTitle(node: NotionPage): string {
	if (node.title?.length) return node.title.map((t) => t.plain_text).join("").trim();
	for (const prop of Object.values(node.properties ?? {})) {
		if (prop.type === "title") return (prop.title ?? []).map((t) => t.plain_text).join("").trim();
	}
	return "";
}

// --- Ancestry resolution ---
// The id a parent ref points at, normalised — or null for workspace/unknown.
function parentId(ref: ParentRef | undefined): string | null {
	if (!ref) return null;
	switch (ref.type) {
		case "data_source_id":
			return norm(ref.data_source_id);
		case "database_id":
			return norm(ref.database_id);
		case "page_id":
			return norm(ref.page_id);
		case "block_id":
			return norm(ref.block_id);
		default:
			return null; // workspace / unrecognised
	}
}

// A node fetched while walking: its own parent ref, plus (for databases/data
// sources) its title, for the breadcrumb and the exclude list.
type NodeInfo = { parent: ParentRef | undefined; title: string };

// Persistent memo of id → node info. Ancestry structure is effectively immutable
// for our purposes, so caching across requests means the shared spine of the
// workspace (the Projects database, the root page) is fetched once per isolate, not once
// per result.
const nodeMemo = new Map<string, NodeInfo>();

/** Fetch a page / database / data source by id (memoised) and return its parent + title. */
async function fetchNode(env: Env, ref: ParentRef): Promise<NodeInfo | null> {
	const id = parentId(ref);
	if (!id) return null;
	const cached = nodeMemo.get(id);
	if (cached) return cached;

	const path =
		ref.type === "data_source_id"
			? `data_sources/${id}`
			: ref.type === "database_id"
				? `databases/${id}`
				: ref.type === "block_id"
					? `blocks/${id}`
					: `pages/${id}`;

	const res = await fetchWithTimeout(`${NOTION_API}/${path}`, { headers: await authHeaders(env) }, { service: "notion" });
	if (!res.ok) return null; // unreadable ancestor — stop the walk, default neutral
	const node = (await res.json()) as NotionPage;
	const info: NodeInfo = { parent: node.parent, title: resultTitle(node) };
	nodeMemo.set(id, info);
	return info;
}

// Is this ref the Projects database or its data source?
function isProjects(roots: NotionRoots, ref: ParentRef): boolean {
	const id = parentId(ref);
	return !!id && (id === roots.projectsDb || id === roots.projectsDs);
}

/**
 * Resolve a result's area by walking its ancestry to a known root.
 *
 * Precedence (first match wins): the journal → the companion's own pages → a
 * page under Projects → everything else. The first two stop the walk the moment
 * they're seen; Projects is flagged and settled after it.
 *
 * Returns null for an excluded result — a Projects tracker *row* (direct parent
 * is the Projects data source). The Projects tool owns those; their child pages
 * stay in (they resolve to project-child).
 */
async function resolveArea(
	env: Env,
	roots: NotionRoots,
	selfId: string,
	parent: ParentRef,
): Promise<{ area: Area; breadcrumb: string | null } | null> {
	// Exclusion: a row sits directly in the Projects data source.
	if (parent.type === "data_source_id" && norm(parent.data_source_id) === roots.projectsDs) {
		return null;
	}

	// A root page belongs to its own area too, not only what's under it: the walk
	// sees ancestors and never the result itself.
	if (selfId === roots.companionRoot) return { area: "companion", breadcrumb: null };
	if (selfId === roots.workspaceRoot) return { area: "else", breadcrumb: null };

	let ref: ParentRef | undefined = parent;
	let depth = 0;
	let sawProjects = false;
	let breadcrumb: string | null = null;

	while (ref && depth < WALK_CAP) {
		depth++;
		if (ref.type === "workspace") break;
		const id = parentId(ref);
		if (id === roots.journalDs) return { area: "journal", breadcrumb };
		if (id === roots.companionRoot) return { area: "companion", breadcrumb };
		if (id === roots.workspaceRoot) break; // reached the top — nothing more specific above
		if (isProjects(roots, ref)) sawProjects = true;

		const info = await fetchNode(env, ref);
		if (!info) break;
		// The nearest named ancestor becomes the breadcrumb (best-effort).
		if (!breadcrumb && info.title) breadcrumb = info.title;
		// Configured exclude prefixes (workshop.finder_excludes) drop whole
		// database subtrees from the finder (for a database that would
		// swamp the recent list). Matched by how the title starts.
		if (
			(ref.type === "database_id" || ref.type === "data_source_id") &&
			roots.excludePrefixes.some((p) => info.title.toLowerCase().startsWith(p))
		) {
			return null;
		}
		ref = info.parent;
	}

	if (sawProjects) return { area: "project-child", breadcrumb };
	return { area: "else", breadcrumb };
}

// --- Search ---
/** Hit Notion's search endpoint. Empty query = the recent list (last-edited desc). */
async function notionSearch(env: Env, query: string): Promise<NotionPage[]> {
	const body: Record<string, unknown> = {
		filter: { value: "page", property: "object" },
		sort: { direction: "descending", timestamp: "last_edited_time" },
		page_size: 25,
	};
	if (query) body.query = query;

	const res = await fetchWithTimeout(
		`${NOTION_API}/search`,
		{
			method: "POST",
			headers: await authHeaders(env),
			body: JSON.stringify(body),
		},
		{ service: "notion" },
	);
	if (!res.ok) throw new Error(`Notion search -> ${res.status}: ${await res.text()}`);
	const data = (await res.json()) as { results: NotionPage[] };
	return data.results ?? [];
}

/** Search, then resolve each result's area. Excluded rows are dropped. */
async function searchWithAreas(env: Env, query: string): Promise<NotionResult[]> {
	// The roots load ONCE per search and thread through every result's walk.
	const [pages, roots] = await Promise.all([notionSearch(env, query), loadRoots(env)]);
	const out: NotionResult[] = [];
	for (const page of pages) {
		const resolved = await resolveArea(env, roots, norm(page.id), page.parent);
		if (!resolved) continue; // excluded Projects row
		out.push({
			id: page.id,
			title: resultTitle(page) || "(untitled)",
			url: page.url,
			last_edited_time: page.last_edited_time,
			area: resolved.area,
			breadcrumb: resolved.breadcrumb,
		});
	}
	return out;
}

// Short cache on the recent list only — it's the same re-opened glance, so
// freshness-within-a-minute is ample and rapid re-opens stay off the API.
// Search is per-query and uncached. Last-good is served on a failed recent read.
const RECENT_CACHE_TTL_MS = 60_000;
let recentCache: { at: number; data: NotionResult[] } | null = null;

/** The recently-edited list (cached ~60s, last-good on failure). */
export async function getRecent(env: Env): Promise<NotionResult[]> {
	const now = Date.now();
	if (recentCache && now - recentCache.at < RECENT_CACHE_TTL_MS) return recentCache.data;
	try {
		const data = await searchWithAreas(env, "");
		recentCache = { at: now, data };
		return data;
	} catch (err) {
		if (recentCache) return recentCache.data;
		throw err;
	}
}

/** Search the workspace for a query. Uncached — each query is its own ask. */
export async function searchNotion(env: Env, query: string): Promise<NotionResult[]> {
	return searchWithAreas(env, query);
}
