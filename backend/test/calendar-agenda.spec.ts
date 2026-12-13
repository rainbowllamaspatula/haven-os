import { describe, it, expect } from "vitest";
import { agendaRange, annualInWindow } from "../src/calendar-feed";

// The Workshop calendar's month window (7 Nov 2026): ?from/?to Singapore dates,
// and annual rows (birthdays) re-dated into whatever window is asked for.

describe("agendaRange", () => {
	it("is null when no window is asked for", () => {
		expect(agendaRange(null, null)).toBeNull();
	});
	it("takes a six-week grid", () => {
		expect(agendaRange("2026-10-26", "2026-12-06")).toEqual({ from: "2026-10-26", to: "2026-12-06" });
	});
	it("refuses half a window, bad dates, backwards or too long", () => {
		expect(agendaRange("2026-11-01", null)).toBe("bad");
		expect(agendaRange("1 Nov", "2026-11-30")).toBe("bad");
		expect(agendaRange("2026-11-30", "2026-11-01")).toBe("bad");
		expect(agendaRange("2026-01-01", "2026-06-01")).toBe("bad");
	});
});

describe("annualInWindow", () => {
	// A birthday on 3 Dec sits at Singapore midnight: 2 Dec 16:00 UTC.
	const dec3 = "2026-12-02T16:00:00.000Z";
	it("re-dates into an earlier year and keeps the Singapore day", () => {
		expect(annualInWindow(dec3, "2025-11-30", "2026-01-05")).toEqual(["2025-12-02T16:00:00.000Z"]);
	});
	it("finds nothing outside the window", () => {
		expect(annualInWindow(dec3, "2026-06-01", "2026-07-10")).toEqual([]);
	});
	it("does not slip a 1 Mar birthday onto 29 Feb in a leap year", () => {
		const mar1 = "2027-02-28T16:00:00.000Z"; // 1 Mar 2027, Singapore midnight
		expect(annualInWindow(mar1, "2028-02-20", "2028-03-05")).toEqual(["2028-02-29T16:00:00.000Z"]);
	});
	it("puts 29 Feb on 28 Feb in a common year", () => {
		const feb29 = "2028-02-28T16:00:00.000Z"; // 29 Feb 2028, Singapore midnight
		expect(annualInWindow(feb29, "2027-02-20", "2027-03-05")).toEqual(["2027-02-27T16:00:00.000Z"]);
	});
});
