/**
 * The house before it has a database: deployed, and nothing else done. It can
 * serve its setup wizard, tell whether it's the owner asking, and build the
 * database. Everything else waits. Once there's a database the ordinary setup
 * (setup.ts) takes over, and this never answers again.
 */
import { hasDatabase, whereItIs } from "./house-database";
import { NOT_OWNER, isOwner } from "./owner";
import { Refused, buildDatabase, makeProject, organisations } from "./supabase-door";

// Never a 401: the app takes one to mean it's been logged out, and reloads (frontend api.ts).
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function firstDay(request: Request, env: Env): Promise<Response | null> {
	if (hasDatabase(env) || env.ENVIRONMENT !== "production" || !env.SESSION_SECRET || request.method === "OPTIONS") return null;
	const url = new URL(request.url);

	if (!/^\/(api|mcp|oauth)(\/|$)/.test(url.pathname)) {
		const page = await env.ASSETS.fetch(request);
		if (!(page.headers.get("Content-Type") ?? "").includes("text/html")) return page;
		const headers = new Headers(page.headers);
		headers.set("Cache-Control", "no-cache");
		return new Response(page.body, { status: page.status, headers });
	}

	if (request.method === "GET" && url.pathname === "/api/setup/status") {
		return json({ ok: true, setup_required: true, database: (await whereItIs(env)).is });
	}

	const what = /^\/api\/setup\/(owner|database\/(?:look|make|build))$/.exec(url.pathname)?.[1];
	if (request.method !== "POST" || !what) return json({ ok: false, error: "This house needs its first-run setup." }, 403);

	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!isOwner(env, body?.session_secret)) return json({ ok: false, error: NOT_OWNER }, 403);
	if (what === "owner") return json({ ok: true });

	const token = typeof body?.token === "string" ? body.token.trim() : "";
	if (!token) return json({ ok: false, error: "Paste the token first." }, 400);
	try {
		if (what === "database/look") return json({ ok: true, database: (await whereItIs(env)).is, organisations: await organisations(token) });
		if (what === "database/make") {
			await makeProject(env, token, String(body?.organisation ?? ""), String(body?.city ?? ""));
			return json({ ok: true });
		}
		return json({ ok: true, built: await buildDatabase(env, token) });
	} catch (err) {
		if (err instanceof Refused) return json({ ok: false, error: err.message }, 400);
		console.error("building the database:", err instanceof Error ? err.message : err);
		return json({ ok: false, error: "Something went wrong on the way to Supabase. Nothing is lost: try again in a moment." }, 502);
	}
}
