/**
 * The Fuse Box's Notion page (Wave 7b, item 3): which databases are the
 * owner's tasks, projects and journal, and which of their columns is which.
 * Everything is picked from what the Notion token can actually see.
 */
import type { Circuit } from "../../room-code";
import { notionFetch } from "../../notion-tools";
import { loadChoices, saveChoices, validateChoices, ROLES, KINDS } from "../../notion-choices";

const said = (err: unknown) => (err instanceof Error ? err.message : String(err));
const title = (t: unknown) => (Array.isArray(t) ? t.map((x: { plain_text?: string }) => x.plain_text ?? "").join("").trim() : "");

export const handleNotionCircuit: Circuit = async (request, url, env, db, cors) => {
	const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

	if (request.method === "GET" && url.pathname === "/api/fusebox/notion") {
		try {
			return answer({ ok: true, choices: await loadChoices(db), roles: Object.fromEntries(KINDS.map((k) => [k, ROLES[k]])) });
		} catch (err) {
			return answer({ ok: false, error: said(err) }, 500);
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/notion/save") {
		const body = await request.json().catch(() => null);
		const valid = validateChoices(body);
		if (!valid.ok) return answer({ ok: false, error: valid.error }, 400);
		try {
			await saveChoices(db, valid.choices);
			return answer({ ok: true, choices: valid.choices });
		} catch (err) {
			return answer({ ok: false, error: said(err) }, 500);
		}
	}

	// Every database the token can see, a page at a time, with an optional search.
	if (request.method === "GET" && url.pathname === "/api/fusebox/notion/databases") {
		const q = url.searchParams.get("q")?.trim() ?? "";
		const cursor = url.searchParams.get("cursor")?.trim() ?? "";
		try {
			const found = (await notionFetch(env, "search", {
				method: "POST",
				body: {
					filter: { property: "object", value: "data_source" },
					page_size: 100,
					...(q ? { query: q } : {}),
					...(cursor ? { start_cursor: cursor } : {}),
				},
			})) as { results?: Array<{ id: string; title?: unknown }>; has_more?: boolean; next_cursor?: string | null };
			return answer({
				ok: true,
				databases: (found.results ?? []).map((d) => ({ id: d.id, title: title(d.title) || "(untitled)" })),
				next: found.has_more ? (found.next_cursor ?? null) : null,
			});
		} catch (err) {
			return answer({ ok: false, error: said(err) }, 502);
		}
	}

	// A database's columns: name and type, and the choices a select column offers.
	if (request.method === "GET" && url.pathname === "/api/fusebox/notion/columns") {
		const id = url.searchParams.get("id")?.trim() ?? "";
		if (!/^[0-9a-f-]{32,36}$/i.test(id)) return answer({ ok: false, error: "Which database?" }, 400);
		try {
			const ds = (await notionFetch(env, `data_sources/${id}`)) as { title?: unknown; properties?: Record<string, { name?: string; type?: string; [k: string]: unknown }> };
			const columns = Object.values(ds.properties ?? {}).map((p) => {
				const kind = p.type ?? "unknown";
				const opts = (p[kind] as { options?: Array<{ name?: string }> } | undefined)?.options;
				return { name: p.name ?? "", type: kind, ...(Array.isArray(opts) ? { options: opts.map((o) => o.name ?? "").filter(Boolean) } : {}) };
			});
			return answer({ ok: true, title: title(ds.title) || "(untitled)", columns: columns.filter((c) => c.name).sort((a, b) => a.name.localeCompare(b.name)) });
		} catch (err) {
			return answer({ ok: false, error: said(err) }, 502);
		}
	}

	return null;
};
