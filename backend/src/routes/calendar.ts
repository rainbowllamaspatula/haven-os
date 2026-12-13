/**
 * The calendar's door: what's next, and a window of days. New events are calendar-events.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { AGENDA_HORIZON_DAYS, perthDate, agendaRange, annualInWindow, type AgendaRow, nextEvent } from "../calendar-feed";
import type { Cors, HouseRequest } from "./door";

export async function handleCalendar(
	request: HouseRequest,
	url: URL,
	_env: Env,
	supabase: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── GET /api/calendar — the single next event for the ambient tile ─────
	// Read-only. Lessons (a timetable's, period by period) are excluded —
	// the "next" tile is for events/appointments, not a class register.
	// Two candidates are fetched separately — the earliest still-future timed
	// event, and the earliest all-day event whose house day hasn't ended —
	// then pickNext() applies the timed-first rule between them. Fetching them
	// apart (rather than one ordered query) is what lets a same-day all-day
	// row avoid shadowing a timed one. Rendering (in the house's zone) is the client's
	// job; this stays a thin data route.
	if (request.method === "GET" && url.pathname === "/api/calendar") {
		try {
			const event = await nextEvent(supabase, new Date());
			return Response.json({ ok: true, event }, { headers: CORS });
		} catch (err) {
			return Response.json(
				{ ok: false, error: (err as Error).message },
				{ status: 500, headers: CORS },
			);
		}
	}

	// ── GET /api/calendar/agenda — the Workshop calendar tool's data ───────
	// Read-only. With no query it's today through ~30 house days out (the
	// agenda). With ?from=YYYY-MM-DD&to=YYYY-MM-DD (house days, at most ~6
	// weeks) it's that window, for the month view. Reuses read_calendar()
	// (SETOF calendar_mirror), which reads house days and returns a row for
	// every day it covers — so the window is asked for exactly, and an
	// event that began before it but runs into it is in the answer.
	// Lessons are left out (7 Nov 2026): they live in the Classroom now.
	// Birthdays sit in the mirror once, at their next date, so for a window
	// the annual rows are re-dated into it — a past or far month still
	// shows them.
	if (request.method === "GET" && url.pathname === "/api/calendar/agenda") {
		const now = new Date();
		const range = agendaRange(url.searchParams.get("from"), url.searchParams.get("to"));
		if (range === "bad") {
			return Response.json(
				{ ok: false, error: "from/to must be YYYY-MM-DD, at most 62 days apart" },
				{ status: 400, headers: CORS },
			);
		}
		const startDate = range ? range.from : perthDate(now, 0);
		const endDate = range ? range.to : perthDate(now, AGENDA_HORIZON_DAYS);
		const [windowR, annualR] = await Promise.all([
			supabase.rpc("read_calendar", { start_date: startDate, end_date: endDate }),
			range
				? supabase.from("calendar_mirror").select("*").eq("recurs_annual", true)
				: Promise.resolve({ data: [] as AgendaRow[], error: null }),
		]);
		const error = windowR.error ?? annualR.error;
		if (error) {
			return Response.json(
				{ ok: false, error: error.message },
				{ status: 500, headers: CORS },
			);
		}

		let rows = ((windowR.data ?? []) as AgendaRow[]).filter(
			(r) => r.starts_at != null && r.kind !== "lesson",
		);
		if (range) {
			// Swap the mirror's single birthday row for its date(s) in the window.
			rows = rows.filter((r) => !r.recurs_annual);
			for (const r of (annualR.data ?? []) as AgendaRow[]) {
				if (!r.starts_at) continue;
				for (const at of annualInWindow(r.starts_at, startDate, endDate)) {
					rows.push({ ...r, starts_at: at });
				}
			}
		}

		// Dated events only — drops the undated "planned" rows; carry just
		// the fields the calendar renders.
		const events = rows.map((r) => ({
			id: r.id,
			title: r.title,
			starts_at: r.starts_at,
			ends_at: r.ends_at,
			is_datetime: r.is_datetime,
			kind: r.kind,
			source: r.source,
			course: r.course,
			url: r.url,
			recurs_annual: r.recurs_annual,
		}));

		return Response.json({ ok: true, events }, { headers: CORS });
	}

	return null;
}
