/**
 * Time awareness (the Time Awareness brief, 4 Oct 2026).
 *
 * Three things the brain never used to see, all in the install's timezone:
 * where the days split in the history he's handed, what time
 * it is right now, and how long since {user} last spoke when that gap matters.
 * Pure functions — the clock and the timestamps come in as arguments, so the
 * midnight-boundary cases are testable without faking time.
 *
 * Day boundaries are calendar midnight in the timezone, the same ones the Front
 * Room feed draws (frontend buildFeed), so what he sees matches what she sees.
 * NOT the 4am house day the Journal and Notebook use for dating entries.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * The gap line appears once her previous message is older than this, or on an
 * earlier calendar date in the timezone, whichever comes first.
 */
const GAP_THRESHOLD_MS = 6 * HOUR_MS;

/** A Date from an ISO string, or null when missing/unparseable. */
export function parseTimestamp(ts?: string | null): Date | null {
	if (!ts) return null;
	const d = new Date(ts);
	return Number.isNaN(d.getTime()) ? null : d;
}

/** The calendar date (YYYY-MM-DD) an instant falls on in `timeZone`. */
export function dayKey(when: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(when);
}

/**
 * "Tuesday 29 September 2026" (or "Tuesday 29 September" without the year).
 * Assembled from parts rather than taken whole from Intl: ICU builds disagree
 * on a comma after the weekday (workerd says "Tuesday, 29 September"), and the
 * marker must read the same everywhere.
 */
export function longDate(when: Date, timeZone: string, withYear = true): string {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "long",
		day: "numeric",
		month: "long",
		year: "numeric",
	}).formatToParts(when);
	const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
	return [part("weekday"), part("day"), part("month"), withYear ? part("year") : ""]
		.filter(Boolean)
		.join(" ");
}

/** "15:21" — 24-hour clock. */
export function clockTime(when: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(when);
}

/** "15:21 on Tuesday 29 September 2026". */
export const momentOf = (when: Date, timeZone: string): string => `${clockTime(when, timeZone)} on ${longDate(when, timeZone)}`;

/** The marker prefixed to the first message of each day in his history. */
export function dayDivider(when: Date, timeZone: string): string {
	return `— ${longDate(when, timeZone)} —`;
}

/**
 * "about 15 hours ago" — minutes under an hour, hours under two days, then
 * days. Rounded, never below one of its unit.
 */
export function humanAgo(ms: number): string {
	const unit = (n: number, word: string) => `about ${n} ${word}${n === 1 ? "" : "s"} ago`;
	if (ms < HOUR_MS) return unit(Math.max(1, Math.round(ms / MINUTE_MS)), "minute");
	if (ms < 2 * DAY_MS) return unit(Math.max(1, Math.round(ms / HOUR_MS)), "hour");
	return unit(Math.max(2, Math.round(ms / DAY_MS)), "day");
}

/**
 * The "Now" block — the uncached tail of the system prompt. One line of the
 * time right now, the gap line beneath it only when it matters, and a note
 * on what the day markers in the history are.
 *
 * `lastUserAt` is {user}'s PREVIOUS message (not the one being answered).
 * The gap line shows when that was more than six hours ago or on an earlier
 * calendar date; otherwise it's omitted so he isn't told "four minutes ago"
 * all day.
 */
export function formatNowBlock(opts: {
	now: Date;
	timeZone: string;
	place: string;
	userName: string;
	lastUserAt?: Date | null;
	historyTimes?: Date[];
}): string {
	const { now, timeZone, place, userName, lastUserAt, historyTimes } = opts;
	const lines = [
		"## Now",
		`Now: ${longDate(now, timeZone)}, ${clockTime(now, timeZone)} (${place}). Today's date is ${dayKey(now, timeZone)}.`,
	];

	if (lastUserAt) {
		const gap = now.getTime() - lastUserAt.getTime();
		const earlierDate = dayKey(lastUserAt, timeZone) < dayKey(now, timeZone);
		if (gap > GAP_THRESHOLD_MS || earlierDate) {
			const when = longDate(lastUserAt, timeZone, false);
			lines.push(
				`Last message from ${userName}: ${when}, ${clockTime(lastUserAt, timeZone)} (${humanAgo(gap)}).`,
			);
		}
	}

	const dayMap = historyTimes ? formatDayMap(historyTimes, now, timeZone) : "";
	if (dayMap) lines.push(dayMap);

	lines.push(
		`Lines like "${dayDivider(now, timeZone)}" at the start of a message in the conversation are day markers the house adds: everything after one happened on that day, until the next. Only what follows today's marker happened today. Never write these markers yourself.`,
	);
	return lines.join("\n");
}

/**
 * The day map: which days the conversation he's handed actually covers, with
 * a message count and the span of times each, oldest first — "Days in this
 * conversation: Tuesday 29 September (4 messages, 22:02–22:03), Saturday 3
 * October (4 messages, 19:04–19:06), today (2 so far, from 15:44)."
 * The dividers alone proved skimmable (4 Oct test: he missed a whole Saturday
 * sitting under its marker); a list up front makes the days, and the gaps
 * between them, impossible to miss; the times answer "what time was that?"
 * without stamping every message. Empty when there's nothing to map.
 */
export function formatDayMap(times: Date[], now: Date, timeZone: string): string {
	const today = dayKey(now, timeZone);
	const days: Array<{ key: string; when: Date; last: Date; count: number }> = [];
	for (const when of times) {
		const key = dayKey(when, timeZone);
		const last = days[days.length - 1];
		if (last && last.key === key) {
			last.count++;
			last.last = when;
		} else days.push({ key, when, last: when, count: 1 });
	}
	if (!days.length) return "";
	const plural = (n: number) => `${n} message${n === 1 ? "" : "s"}`;
	// The span of the day's messages — "19:04–19:06", or one time for one.
	const span = (d: (typeof days)[number]) => {
		const a = clockTime(d.when, timeZone);
		const b = clockTime(d.last, timeZone);
		return a === b ? a : `${a}–${b}`;
	};
	const parts = days.map((d) =>
		d.key === today
			? `today (${d.count} so far, from ${clockTime(d.when, timeZone)})`
			: `${longDate(d.when, timeZone, d.key.slice(0, 4) !== today.slice(0, 4))} (${plural(d.count)}, ${span(d)})`,
	);
	return `Days in this conversation: ${parts.join(", ")}. Days not listed had no messages.`;
}
