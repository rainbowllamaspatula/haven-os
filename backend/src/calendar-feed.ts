/**
 * Reading the calendar mirror for the app: the next thing on, and a window of days.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { dayEnd, dayOf, dayStart, fromWall, wall } from "../../shared/place";

// The "next event" query is anchored to house days: all-day rows live at
// house-midnight, so today's lower bound must be house-midnight (not UTC
// midnight) or today's all-day events leak out of the window.

// The UTC instant of house-midnight today.
export const perthMidnightToday = (now: Date): string => new Date(dayStart(dayOf(now))).toISOString();

// The Workshop agenda's horizon: today through ~30 house days out.
export const AGENDA_HORIZON_DAYS = 30;

// The house's calendar date (YYYY-MM-DD) `offsetDays` from today — the agenda
// route's window, in the house days read_calendar now reads.
export function perthDate(now: Date, offsetDays: number): string {
	const perth = wall(now);
	return new Date(
		Date.UTC(perth.getUTCFullYear(), perth.getUTCMonth(), perth.getUTCDate() + offsetDays),
	)
		.toISOString()
		.slice(0, 10);
}

// The month view's window: two house dates, in order, at most 62 days apart.
// null = no window asked for (the plain agenda); "bad" = a malformed ask.
export function agendaRange(
	from: string | null,
	to: string | null,
): { from: string; to: string } | null | "bad" {
	if (from === null && to === null) return null;
	const iso = /^\d{4}-\d{2}-\d{2}$/;
	if (!from || !to || !iso.test(from) || !iso.test(to)) return "bad";
	const a = Date.parse(`${from}T00:00:00Z`);
	const b = Date.parse(`${to}T00:00:00Z`);
	if (Number.isNaN(a) || Number.isNaN(b) || b < a || b - a > 62 * 86400000) return "bad";
	return { from, to };
}

// An annual row's start (an ISO timestamp) re-dated into each year the
// [start, end] window touches, keeping its house month, day and time (the
// arithmetic runs on the house's wall clock, so house-midnight all-day rows
// never slip a day). A 29 Feb lands on 28 Feb in other years.
export function annualInWindow(startsAt: string, start: string, end: string): string[] {
	const t0 = Date.parse(startsAt);
	if (Number.isNaN(t0)) return [];
	const t = wall(t0); // house's wall clock, read via UTC getters
	const out: string[] = [];
	const lo = Date.parse(`${start}T00:00:00Z`);
	const hi = Date.parse(`${end}T23:59:59Z`);
	for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
		const month = t.getUTCMonth();
		const lastDay = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
		const day = Math.min(t.getUTCDate(), lastDay);
		const at = Date.UTC(y, month, day, t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds());
		if (at >= lo && at <= hi) out.push(new Date(fromWall(at)).toISOString());
	}
	return out;
}

// One read_calendar row, narrowed to the fields the agenda renders.
export type AgendaRow = {
	id: number;
	title: string;
	starts_at: string | null;
	ends_at: string | null;
	is_datetime: boolean;
	kind: string;
	source: string;
	course: string | null;
	url: string | null;
	recurs_annual: boolean | null;
};

// The two "next" candidates and the timed-first rule between them. An all-day
// row sits at house-midnight, which would always sort before any clock time on
// the same day — so a same-day appointment would be shadowed all day. Instead we
// sort an all-day event at the END of its house day. A still-upcoming timed event then surfaces ahead of a same-day
// all-day one; the all-day banner only wins once that timed event has passed, or
// across days where it's genuinely the sooner thing.
export type NextRow = { title: string; starts_at: string; is_datetime: boolean };
export function pickNext(timed: NextRow | null, allDay: NextRow | null): NextRow | null {
	if (!timed) return allDay;
	if (!allDay) return timed;
	const allDayKey = dayEnd(dayOf(allDay.starts_at)); // end of its house day
	return new Date(timed.starts_at).getTime() <= allDayKey ? timed : allDay;
}

// The single next event for the ambient tile, shared by GET /api/calendar and the
// composed GET /api/ambient. Two candidates — the earliest still-future timed
// event and the earliest all-day event whose house day hasn't ended — fetched
// apart so a same-day all-day row can't shadow a timed one, then pickNext()
// applies the timed-first rule. Lessons are excluded (the tile is for events, not
// the class register). Throws on a query error so the caller owns the status.
export async function nextEvent(supabase: SupabaseClient, now: Date): Promise<NextRow | null> {
	const nowISO = now.toISOString();
	const perthMidnight = perthMidnightToday(now);
	const [timedRes, allDayRes] = await Promise.all([
		supabase
			.from("calendar_mirror")
			.select("title, starts_at, is_datetime")
			.neq("kind", "lesson")
			.eq("is_datetime", true)
			.gte("starts_at", nowISO)
			.order("starts_at", { ascending: true })
			.limit(1),
		supabase
			.from("calendar_mirror")
			.select("title, starts_at, is_datetime")
			.neq("kind", "lesson")
			.eq("is_datetime", false)
			.gte("starts_at", perthMidnight)
			.order("starts_at", { ascending: true })
			.limit(1),
	]);
	const error = timedRes.error ?? allDayRes.error;
	if (error) throw new Error(error.message);
	return pickNext(timedRes.data?.[0] ?? null, allDayRes.data?.[0] ?? null);
}
