/**
 * The day a suggestion is for (stage 2, 5 Nov 2026): what Elle's actually
 * doing, read from the house's own sources — never a new one.
 *
 *   - the Classroom: that day's timetable (classes, duties, relief, DOTT) and
 *     the school calendar's events (school/day.ts, by way of rooms.ts `schoolDay`);
 *   - her own calendar: the calendar mirror's gcal rows (read_calendar, the
 *     Noticeboard's read). Lessons, assessments and school events are in the
 *     mirror too, but the Classroom already said those.
 *
 * Each source fails on its own and says so; none blanks the others.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { dayEvents, type BoardEvent } from "../day-events";
import { roomsHere } from "../rooms-here";
import type { SchoolDay } from "../room-code";

export type DayRead = {
	school: SchoolDay | null;
	school_note: string | null;
	calendar: BoardEvent[];
	calendar_note: string | null;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Everything known about a day; each part honest about its own failure. */
export async function readDay(supabase: SupabaseClient, date: string): Promise<DayRead> {
	const school = roomsHere().find((r) => r.schoolDay)?.schoolDay;
	const [schoolR, calR] = await Promise.allSettled([
		school?.(supabase, date),
		// read_calendar reads house days and returns every row that covers the day.
		supabase.rpc("read_calendar", { start_date: date, end_date: date }).then(({ data, error }) => {
			if (error) throw new Error(error.message);
			return (data ?? []) as Parameters<typeof dayEvents>[0];
		}),
	]);
	return {
		school: schoolR.status === "fulfilled" ? (schoolR.value ?? null) : null,
		school_note:
			schoolR.status === "rejected"
				? `The Classroom didn't answer (${msg(schoolR.reason)}).`
				: schoolR.value === null
					? "No school set up in the Classroom."
					: null,
		calendar: calR.status === "fulfilled" ? dayEvents(calR.value, date).filter((e) => e.source === "gcal") : [],
		calendar_note: calR.status === "rejected" ? `The calendar didn't answer (${msg(calR.reason)}).` : null,
	};
}
