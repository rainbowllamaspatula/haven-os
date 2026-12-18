/**
 * The Workshop's Birthdays (birthdays.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BirthdayError, createBirthday, deleteBirthday, listBirthdays, updateBirthday } from "../birthdays";
import type { Cors, HouseRequest } from "./door";

export async function handleBirthdays(
	request: HouseRequest,
	url: URL,
	_env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── /api/birthdays* — the Workshop Birthdays tool (25 Oct 2026) ───────
	// GET /api/birthdays — everyone, soonest first, with the next date and age.
	// POST /api/birthdays/create | update | delete — validated by birthdays.ts
	// (the rules the companion's tools pass), each returning the row as held.
	// In a house with a calendar sync, the calendar follows on its next run.
	if (request.method === "GET" && url.pathname === "/api/birthdays") {
		try {
			return Response.json({ ok: true, birthdays: await listBirthdays(supabase) }, { headers: CORS });
		} catch (err) {
			return Response.json({ ok: false, error: (err as Error).message }, { status: 500, headers: CORS });
		}
	}
	if (request.method === "POST" && url.pathname.startsWith("/api/birthdays/")) {
		const action = url.pathname.slice("/api/birthdays/".length);
		let body: Record<string, unknown>;
		try {
			body = (await request.json()) ?? {};
		} catch {
			return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400, headers: CORS });
		}
		try {
			const { id, ...fields } = body;
			if (action === "create") return Response.json({ ok: true, birthday: await createBirthday(supabase, body) }, { headers: CORS });
			if (action === "update") return Response.json({ ok: true, birthday: await updateBirthday(supabase, id, fields) }, { headers: CORS });
			if (action === "delete") {
				await deleteBirthday(supabase, id);
				return Response.json({ ok: true }, { headers: CORS });
			}
		} catch (err) {
			const status = err instanceof BirthdayError ? err.status : 500;
			return Response.json({ ok: false, error: (err as Error).message }, { status, headers: CORS });
		}
	}

	return null;
}
