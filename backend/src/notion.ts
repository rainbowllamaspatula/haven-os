/**
 * Notion search — the brain tools' lightweight search over the cathedral.
 *
 * WAS also the Workshop Notion finder's source (recent list, search, and an
 * ancestry walk that tagged each result with its area for spine colours).
 * The finder card was retired 14 Oct 2026 — Notion is School-only now and
 * Elle works there directly — so only the shared pieces remain: auth headers,
 * the search call, and the title reader that searchNotionLight needs.
 *
 * Read-only: only ever issues search against Notion. Nothing is written.
 */

import { fetchWithTimeout } from "./http";
import { getSecret } from "./secrets";

const NOTION_API = "https://api.notion.com/v1";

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

export async function authHeaders(env: Env): Promise<Record<string, string>> {
	return {
		Authorization: `Bearer ${await getSecret(env, "NOTION_TOKEN")}`,
		"Notion-Version": env.NOTION_VERSION,
		"Content-Type": "application/json",
	};
}

/** The plain title of a page (its title-typed property) or a database (top-level title). */
function resultTitle(node: NotionPage): string {
	if (node.title?.length) return node.title.map((t) => t.plain_text).join("").trim();
	for (const prop of Object.values(node.properties ?? {})) {
		if (prop.type === "title") return (prop.title ?? []).map((t) => t.plain_text).join("").trim();
	}
	return "";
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

/**
 * The brain-tool search: raw results, NO area walk. (The retired finder's
 * ancestry resolution was dozens of hidden per-result fetches that blew the
 * Worker's subrequest ceiling on a two-search turn, seen live 2 Jul 2026.)
 * One subrequest, titles + ids — the model follows up with notion_read_page.
 */
export async function searchNotionLight(
	env: Env,
	query: string,
): Promise<{ id: string; title: string; last_edited_time: string }[]> {
	const pages = await notionSearch(env, query);
	return pages.map((p) => ({
		id: p.id,
		title: resultTitle(p) || "(untitled)",
		last_edited_time: p.last_edited_time,
	}));
}
