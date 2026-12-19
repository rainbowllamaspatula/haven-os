/**
 * The house before it has a database: deployed, and nothing else done. It can
 * serve its setup wizard, tell whether it's the owner asking, and build the
 * database. Everything else waits. Once there's a database the ordinary setup
 * (setup.ts) takes over, and this never answers again.
 */
import { hasDatabase, whereItIs } from "./house-database";
import { isOwner, isOwnerHere, notOwner, ownerPass } from "./owner";
import { connected, finishConnect, handBack, startConnect } from "./supabase-connect";
import { Denied, Refused, buildDatabase, makeProject, organisations } from "./supabase-door";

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
		return json({ ok: true, setup_required: true, database: (await whereItIs(env)).is, owner: await isOwnerHere(request, env) });
	}

	const what = /^\/api\/setup\/(owner|connect\/(?:start|finish)|database\/(?:look|make|build))$/.exec(url.pathname)?.[1];
	if (request.method !== "POST" || !what) return json({ ok: false, error: "This house needs its first-run setup." }, 403);

	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (what === "owner") {
		if (!isOwner(env, body?.session_secret)) return json({ ok: false, error: notOwner(env) }, 403);
		return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store", "Set-Cookie": await ownerPass(env) } });
	}
	if (!(await isOwnerHere(request, env, body?.session_secret))) return json({ ok: false, error: notOwner(env) }, 403);

	let pasted = "";
	try {
		if (what === "connect/start") return json({ ok: true, to: await startConnect(env, url.origin) });
		if (what === "connect/finish") {
			if (await finishConnect(env, body?.code, body?.nonce)) return json({ ok: true });
			throw new Refused("The permission didn't get through. Nothing was made. Press Connect Supabase to try again.");
		}

		// A token they pasted, or the permission the Connect button got.
		pasted = typeof body?.token === "string" ? body.token.trim() : "";
		const token = pasted || (await connected(env));
		if (!token) return json({ ok: false, error: "Your house hasn't got permission from Supabase yet, or it ran out. Press Connect Supabase.", reconnect: true }, 400);
		if (what === "database/look") return json({ ok: true, database: (await whereItIs(env)).is, organisations: await organisations(token) });
		if (what === "database/make") {
			await makeProject(env, token, String(body?.organisation ?? ""), String(body?.city ?? ""));
			return json({ ok: true });
		}
		const built = await buildDatabase(env, token);
		if (built.is === "ready") await handBack(env).catch((err) => console.error("handing the permission back:", err instanceof Error ? err.message : err));
		return json({ ok: true, built });
	} catch (err) {
		if (err instanceof Denied && !pasted) {
			await handBack(env).catch(() => {});
			return json({ ok: false, error: "Supabase didn't accept the permission. Press Connect Supabase to give it again.", reconnect: true }, 400);
		}
		if (err instanceof Refused) return json({ ok: false, error: err.message }, 400);
		console.error("building the database:", err instanceof Error ? err.message : err);
		return json({ ok: false, error: "Something went wrong on the way to Supabase. Nothing is lost: try again in a moment." }, 502);
	}
}
