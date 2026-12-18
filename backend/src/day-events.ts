/**
 * One day's events from the calendar mirror's rows, as the Noticeboard and the
 * Dressing Room both read them (read_calendar's rows).
 */
import { dayOf, timeOf } from "../../shared/place";

export type CalendarRow = {
	id: number;
	title: string;
	starts_at: string | null;
	ends_at?: string | null;
	is_datetime: boolean;
	kind: string;
	source: string;
	course: string | null;
};

export type BoardEvent = {
	id: number;
	title: string;
	/** HH:MM house time, or null for all day (or a day part-way through a longer event). */
	time: string | null;
	kind: string;
	source: string;
	course: string | null;
};

/**
 * The last house day a row covers — the same rules as the read_calendar
 * function: an all-day ends_at is the inclusive last day; a timed one counts
 * the last instant before it ends; no (or a backwards) end is the start day.
 */
function lastHouseDay(r: CalendarRow, startDay: string): string {
	const end = r.ends_at ? Date.parse(r.ends_at) : NaN;
	if (Number.isNaN(end)) return startDay;
	const day = dayOf(new Date(r.is_datetime ? end - 1 : end));
	return day > startDay ? day : startDay;
}

/**
 * One day's events from read_calendar rows: everything that starts on the day,
 * and anything longer that is part-way through it (a Monday-to-Friday camp is
 * on Wednesday's board). Open dated tasks are mirrored in as source
 * tasks_personal — they're on the board as tasks already, so they stay out of
 * here. Timed first in clock order, all-day after (the agenda's order); an
 * event that began on an earlier day sits with the all-day ones, with no time.
 */
export function dayEvents(rows: CalendarRow[], day: string): BoardEvent[] {
	return rows
		.filter((r) => r.starts_at && r.source !== "tasks_personal")
		.map((r) => {
			const startDay = dayOf(new Date(r.starts_at!));
			return { r, startDay, timedToday: r.is_datetime && startDay === day };
		})
		.filter(({ r, startDay }) => startDay === day || (startDay < day && lastHouseDay(r, startDay) >= day))
		.sort((a, b) => {
			if (a.timedToday !== b.timedToday) return a.timedToday ? -1 : 1;
			return Date.parse(a.r.starts_at!) - Date.parse(b.r.starts_at!) || a.r.title.localeCompare(b.r.title);
		})
		.map(({ r, timedToday }) => ({
			id: r.id,
			title: r.title,
			time: timedToday ? timeOf(r.starts_at!) : null,
			kind: r.kind,
			source: r.source,
			course: r.course ? r.course.split(" - ")[0].trim() : null,
		}));
}
