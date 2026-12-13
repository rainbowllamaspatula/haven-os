/**
 * The shared Notion database reader — auth headers, the paged data-source
 * query, and database-vs-data-source ID drift.
 *
 * Born in projects.ts as the old Projects reader and reused by the generic
 * parent blocks (workshop-blocks.ts, 18 Jul). When Projects came home to
 * Supabase (3 Oct 2026) the reader moved here, verbatim, so the generic blocks
 * keep their query path while projects.ts becomes the Supabase module.
 *
 * Read-only: this only ever issues queries against Notion.
 */

import { fetchWithTimeout } from "./http";
import { getSecret } from "./secrets";

const NOTION_API = "https://api.notion.com/v1";

// --- Notion property types we read (loose; Notion's payload is large) ---
type RichText = { plain_text: string };
type NotionDateValue = { start: string; end: string | null } | null;
type NotionProp = {
	title?: RichText[];
	date?: NotionDateValue;
	select?: { name: string } | null;
	multi_select?: { name: string }[];
	status?: { name: string } | null;
};
export type NotionPage = { id: string; url: string; properties: Record<string, NotionProp> };

export async function authHeaders(env: Env): Promise<Record<string, string>> {
	return {
		Authorization: `Bearer ${await getSecret(env, "NOTION_TOKEN")}`,
		"Notion-Version": env.NOTION_VERSION,
		"Content-Type": "application/json",
	};
}

/**
 * If a configured ID isn't a data source (404), it may be a database ID — in the
 * 2025-09-03 API a database holds one or more data sources. Resolve to the first
 * data source so the query can proceed.
 */
async function resolveViaDatabase(env: Env, id: string): Promise<string | null> {
	const res = await fetchWithTimeout(`${NOTION_API}/databases/${id}`, { headers: await authHeaders(env) }, { service: "notion" });
	if (!res.ok) return null;
	const body = (await res.json()) as { data_sources?: { id: string }[] };
	return body.data_sources?.[0]?.id ?? null;
}

/** Query every page of a data source, resolving database-vs-data-source ID drift once. */
export async function queryAll(env: Env, dataSourceId: string): Promise<NotionPage[]> {
	let dsId = dataSourceId;
	let resolved = false;
	const out: NotionPage[] = [];
	let cursor: string | undefined;

	do {
		const body: Record<string, unknown> = { page_size: 100 };
		if (cursor) body.start_cursor = cursor;

		const res = await fetchWithTimeout(
			`${NOTION_API}/data_sources/${dsId}/query`,
			{
				method: "POST",
				headers: await authHeaders(env),
				body: JSON.stringify(body),
			},
			{ service: "notion" },
		);

		if (res.status === 404 && !resolved) {
			const alt = await resolveViaDatabase(env, dataSourceId);
			resolved = true;
			if (alt && alt !== dsId) {
				dsId = alt;
				continue; // retry this page against the resolved data source
			}
		}
		if (!res.ok) {
			throw new Error(`Notion query [${dataSourceId}] -> ${res.status}: ${await res.text()}`);
		}

		const data = (await res.json()) as {
			results: NotionPage[];
			has_more: boolean;
			next_cursor: string | null;
		};
		out.push(...data.results);
		cursor = data.has_more ? (data.next_cursor ?? undefined) : undefined;
	} while (cursor);

	return out;
}
