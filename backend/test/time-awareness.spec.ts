import { describe, it, expect } from "vitest";
import { dayDivider, formatDayMap, formatNowBlock, humanAgo } from "../src/time-awareness";

// Time Awareness brief: the "Now" line, the gap line (only past six hours or
// on an earlier Singapore date), and the human phrasing of the gap. Singapore is UTC+8
// with no DST, so Singapore-midnight is 16:00 UTC.
const PERTH = "Asia/Singapore";
const block = (now: string, lastUserAt?: string) =>
	formatNowBlock({
		now: new Date(now),
		timeZone: PERTH,
		place: "Singapore",
		userName: "Alex",
		lastUserAt: lastUserAt ? new Date(lastUserAt) : null,
	});

describe("dayDivider", () => {
	it("reads weekday, day, full month, year", () => {
		expect(dayDivider(new Date("2026-09-29T04:00:00Z"), PERTH)).toBe("— Tuesday 29 September 2026 —");
	});
	it("turns over at Singapore midnight, not UTC", () => {
		expect(dayDivider(new Date("2026-10-03T16:00:00Z"), PERTH)).toBe("— Sunday 4 October 2026 —");
		expect(dayDivider(new Date("2026-10-03T15:59:59Z"), PERTH)).toBe("— Saturday 3 October 2026 —");
	});
});

describe("formatNowBlock", () => {
	it("gives the date and time in Singapore on the Now line", () => {
		const out = block("2026-10-04T07:21:00Z");
		expect(out).toContain("Now: Sunday 4 October 2026, 15:21 (Singapore). Today's date is 2026-10-04.");
	});

	it("shows the gap line after more than six hours", () => {
		const out = block("2026-10-04T07:21:00Z", "2026-10-03T15:58:00Z");
		expect(out).toContain("Last message from Alex: Saturday 3 October, 23:58 (about 15 hours ago).");
	});

	it("omits it two minutes later on the same day", () => {
		expect(block("2026-10-04T07:21:00Z", "2026-10-04T07:19:00Z")).not.toContain("Last message");
	});

	it("omits it under six hours on the same day", () => {
		// 09:00 → 14:59 Singapore.
		expect(block("2026-10-04T06:59:00Z", "2026-10-04T01:00:00Z")).not.toContain("Last message");
	});

	it("shows it across Singapore midnight even when the gap is short", () => {
		// Sat 23:50 → Sun 00:10 Singapore: twenty minutes, but a new date.
		const out = block("2026-10-03T16:10:00Z", "2026-10-03T15:50:00Z");
		expect(out).toContain("Last message from Alex: Saturday 3 October, 23:50 (about 20 minutes ago).");
	});

	it("doesn't treat UTC midnight as a new day", () => {
		// 07:30 → 08:30 Singapore crosses 00:00 UTC — same Singapore day, one hour.
		expect(block("2026-10-04T00:30:00Z", "2026-10-03T23:30:00Z")).not.toContain("Last message");
	});

	it("explains the day markers, using today's as the example", () => {
		expect(block("2026-10-04T07:21:00Z")).toContain('"— Sunday 4 October 2026 —"');
	});
});

describe("humanAgo", () => {
	const MIN = 60_000;
	it("uses minutes under an hour", () => {
		expect(humanAgo(45 * MIN)).toBe("about 45 minutes ago");
		expect(humanAgo(20 * 1000)).toBe("about 1 minute ago");
	});
	it("uses hours under two days", () => {
		expect(humanAgo(60 * MIN)).toBe("about 1 hour ago");
		expect(humanAgo(47 * 60 * MIN)).toBe("about 47 hours ago");
	});
	it("uses days from two days", () => {
		expect(humanAgo(48 * 60 * MIN)).toBe("about 2 days ago");
		expect(humanAgo(5 * 24 * 60 * MIN)).toBe("about 5 days ago");
	});
});

describe("formatDayMap", () => {
	const now = new Date("2026-10-04T07:44:00Z"); // Sun 15:44 Singapore
	const t = (iso: string) => new Date(iso);

	it("lists each Singapore day with its count, today last, gaps implied", () => {
		const out = formatDayMap(
			[
				t("2026-09-29T14:02:00Z"), // Tue 22:02
				t("2026-09-29T14:03:00Z"),
				t("2026-09-30T10:15:00Z"), // Wed 18:15
				t("2026-10-03T11:04:00Z"), // Sat 19:04
				t("2026-10-03T11:05:00Z"),
				t("2026-10-03T11:06:00Z"),
				t("2026-10-04T07:44:00Z"), // Sun 15:44
			],
			now,
			PERTH,
		);
		expect(out).toBe(
			"Days in this conversation: Tuesday 29 September (2 messages, 22:02–22:03), Wednesday 30 September (1 message, 18:15), Saturday 3 October (3 messages, 19:04–19:06), today (1 so far, from 15:44). Days not listed had no messages.",
		);
	});

	it("splits at Singapore midnight and names the year for an earlier year", () => {
		const out = formatDayMap(
			[t("2025-12-31T15:59:00Z"), t("2025-12-31T16:01:00Z")],
			new Date("2026-01-01T05:00:00Z"),
			PERTH,
		);
		expect(out).toContain("Wednesday 31 December 2025 (1 message, 23:59), today (1 so far, from 00:01)");
	});

	it("is empty with nothing to map", () => {
		expect(formatDayMap([], now, PERTH)).toBe("");
	});

	it("rides in the Now block when history is passed", () => {
		const out = formatNowBlock({
			now,
			timeZone: PERTH,
			place: "Singapore",
			userName: "Alex",
			historyTimes: [t("2026-10-03T11:04:00Z"), now],
		});
		expect(out).toContain("Days in this conversation: Saturday 3 October (1 message, 19:04), today (1 so far, from 15:44).");
	});
});
