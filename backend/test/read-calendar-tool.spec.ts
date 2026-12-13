import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatCalRow, runTool } from "../src/tools";

// Robin's read_calendar tool (audit 3.3, 10 Nov 2026). The database function
// now reads Singapore days and returns a row for every day it covers (its own
// tests live in supabase/test). Here: the tool asks for exactly the days Robin
// named, and a longer event says when it ends.

const row = (over: Record<string, unknown>) => ({
	title: "X",
	kind: "event",
	course: null,
	starts_at: null,
	ends_at: null,
	due_at: null,
	is_datetime: false,
	status: null,
	url: null,
	...over,
});

describe("formatCalRow", () => {
	it("says when a multi-day all-day event ends", () => {
		// Mon 9 → Fri 13 Nov 2026, inclusive last day at Singapore midnight.
		const line = formatCalRow(row({ title: "Camp", starts_at: "2026-11-08T16:00:00Z", ends_at: "2026-11-12T16:00:00Z" }));
		expect(line).toBe("- Camp [event] — Mon 9 Nov → Fri 13 Nov");
	});

	it("leaves a one-day all-day event as a single date", () => {
		const line = formatCalRow(row({ title: "Sports day", starts_at: "2026-11-12T16:00:00Z", ends_at: "2026-11-12T16:00:00Z" }));
		expect(line).toBe("- Sports day [event] — Fri 13 Nov");
	});

	it("leaves a same-day timed event as its start", () => {
		const line = formatCalRow(
			row({ title: "Dentist", starts_at: "2026-11-12T23:00:00Z", ends_at: "2026-11-13T00:00:00Z", is_datetime: true }),
		);
		expect(line).toBe("- Dentist [event] — Fri 13 Nov, 07:00");
	});

	it("does not call an evening that ends at midnight a two-day event", () => {
		const line = formatCalRow(
			row({ title: "Evening", starts_at: "2026-11-11T12:00:00Z", ends_at: "2026-11-11T16:00:00Z", is_datetime: true }),
		);
		expect(line).toBe("- Evening [event] — Wed 11 Nov, 20:00");
	});

	it("gives the end time when a timed event runs past midnight", () => {
		const line = formatCalRow(
			row({ title: "Late one", starts_at: "2026-11-14T14:00:00Z", ends_at: "2026-11-14T18:00:00Z", is_datetime: true }),
		);
		expect(line).toBe("- Late one [event] — Sat 14 Nov, 22:00 → Sun 15 Nov, 02:00");
	});
});

describe("read_calendar tool", () => {
	function fakeDb(rows: unknown[]) {
		const calls: Array<{ fn: string; args: unknown }> = [];
		const client = {
			rpc: async (fn: string, args: unknown) => {
				calls.push({ fn, args });
				return { data: rows, error: null };
			},
		} as unknown as SupabaseClient;
		return { client, calls };
	}

	it("asks the database for exactly the Singapore days Robin named — no padding", async () => {
		const db = fakeDb([row({ title: "Camp", starts_at: "2026-11-08T16:00:00Z", ends_at: "2026-11-12T16:00:00Z" })]);
		const out = await runTool({} as Env, db.client, "read_calendar", { start_date: "2026-11-11" });
		expect(db.calls).toEqual([{ fn: "read_calendar", args: { start_date: "2026-11-11", end_date: "2026-11-11" } }]);
		expect(out.is_error).toBe(false);
		expect(out.content).toContain("Camp [event] — Mon 9 Nov → Fri 13 Nov");
	});
});
