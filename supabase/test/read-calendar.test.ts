/**
 * read_calendar(start_date, end_date): the function behind the companion's
 * calendar tool and the Workshop's agenda.
 *
 * What it promises: the dates are the HOUSE'S days, and a row comes back for
 * every day it covers. Every instant below is written as it is stored (UTC) with
 * the house's wall-clock time beside it. This house is in Singapore: UTC+8, no
 * daylight saving.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { houseIn, newHouse } from "./rooms.ts";

type Row = {
	title: string;
	starts_at?: string | null;
	ends_at?: string | null;
	due_at?: string | null;
	is_datetime?: boolean | null;
};

let db: PGlite;
let n = 0;

async function add(row: Row): Promise<void> {
	await db.query(
		`insert into calendar_mirror (source, source_id, kind, title, starts_at, ends_at, due_at, is_datetime)
		 values ('test', $1, 'event', $2, $3, $4, $5, $6)`,
		[String(++n), row.title, row.starts_at ?? null, row.ends_at ?? null, row.due_at ?? null, row.is_datetime ?? false],
	);
}

/** The titles read_calendar returns for a day or range, in its order. */
async function on(start: string, end = start): Promise<string[]> {
	const res = await db.query<{ title: string }>("select title from read_calendar($1::date, $2::date)", [start, end]);
	return res.rows.map((r) => r.title);
}

before(async () => {
	db = await newHouse();
	await houseIn(db, "Asia/Singapore");

	// Fri 13 Nov 2026, all day → stored at Singapore midnight, which is Thu 16:00 UTC.
	await add({ title: "all-day Friday", starts_at: "2026-11-12T16:00:00Z" });
	// A Google all-day event: the sync stores the inclusive last day, here the same day.
	await add({ title: "gcal all-day Friday", starts_at: "2026-11-12T16:00:00Z", ends_at: "2026-11-12T16:00:00Z" });
	// Fri 07:00 Singapore → Thu 23:00 UTC.
	await add({ title: "Friday 7am", starts_at: "2026-11-12T23:00:00Z", ends_at: "2026-11-13T00:00:00Z", is_datetime: true });
	// Thu 23:30 Singapore → Thu 15:30 UTC.
	await add({ title: "Thursday 11.30pm", starts_at: "2026-11-12T15:30:00Z", is_datetime: true });
	// Mon 9 → Fri 13 Nov, all day, inclusive last day.
	await add({ title: "Mon-Fri camp", starts_at: "2026-11-08T16:00:00Z", ends_at: "2026-11-12T16:00:00Z" });
	// Wed 20:00 → Thu 00:00 Singapore: ends on the stroke of midnight.
	await add({ title: "Wednesday evening", starts_at: "2026-11-11T12:00:00Z", ends_at: "2026-11-11T16:00:00Z", is_datetime: true });
	// Sat 22:00 → Sun 02:00 Singapore: runs past midnight.
	await add({ title: "Saturday late night", starts_at: "2026-11-14T14:00:00Z", ends_at: "2026-11-14T18:00:00Z", is_datetime: true });
	// Due Tue 17 Nov 07:00 Singapore → Mon 23:00 UTC. No start.
	await add({ title: "due Tuesday 7am", due_at: "2026-11-16T23:00:00Z", is_datetime: true });
	// Bad data: an end before its start. Mon 16 Nov, all day.
	await add({ title: "ends before it starts", starts_at: "2026-11-15T16:00:00Z", ends_at: "2026-11-10T16:00:00Z" });
	// No dates at all.
	await add({ title: "undated" });
});

after(async () => {
	await db.close();
});

describe("read_calendar reads the house's days", () => {
	it("puts an all-day row on its own day, not the day before", async () => {
		const friday = await on("2026-11-13");
		assert.ok(friday.includes("all-day Friday"));
		assert.ok(friday.includes("gcal all-day Friday"));
		assert.ok(!(await on("2026-11-12")).includes("all-day Friday"));
		assert.ok(!(await on("2026-11-14")).includes("all-day Friday"));
	});

	it("puts an early-morning event on the day it happens", async () => {
		assert.ok((await on("2026-11-13")).includes("Friday 7am"));
		assert.ok(!(await on("2026-11-12")).includes("Friday 7am"));
	});

	it("keeps a late-evening event on its own day", async () => {
		assert.ok((await on("2026-11-12")).includes("Thursday 11.30pm"));
		assert.ok(!(await on("2026-11-13")).includes("Thursday 11.30pm"));
	});

	it("matches a due date on its own day", async () => {
		assert.ok((await on("2026-11-17")).includes("due Tuesday 7am"));
		assert.ok(!(await on("2026-11-16")).includes("due Tuesday 7am"));
	});
});

describe("read_calendar returns a row for every day it covers", () => {
	it("shows a Monday-to-Friday event on each of its days and no others", async () => {
		for (const day of ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"]) {
			assert.ok((await on(day)).includes("Mon-Fri camp"), `missing on ${day}`);
		}
		assert.ok(!(await on("2026-11-08")).includes("Mon-Fri camp"));
		assert.ok(!(await on("2026-11-14")).includes("Mon-Fri camp"));
	});

	it("finds an event that started before the range and runs into it", async () => {
		assert.ok((await on("2026-11-12", "2026-11-20")).includes("Mon-Fri camp"));
	});

	it("does not spill an evening that ends at midnight into the next day", async () => {
		assert.ok((await on("2026-11-11")).includes("Wednesday evening"));
		assert.ok(!(await on("2026-11-12")).includes("Wednesday evening"));
	});

	it("shows a night that runs past midnight on both days", async () => {
		assert.ok((await on("2026-11-14")).includes("Saturday late night"));
		assert.ok((await on("2026-11-15")).includes("Saturday late night"));
		assert.ok(!(await on("2026-11-16")).includes("Saturday late night"));
	});

	it("still shows a row whose end is before its start, on its start day only", async () => {
		assert.ok((await on("2026-11-16")).includes("ends before it starts"));
		assert.ok(!(await on("2026-11-12")).includes("ends before it starts"));
	});
});

describe("read_calendar's range and order", () => {
	it("returns one day exactly", async () => {
		assert.deepEqual(await on("2026-11-13"), ["Mon-Fri camp", "all-day Friday", "gcal all-day Friday", "Friday 7am"]);
	});

	it("orders by start, or by due date when there is no start", async () => {
		assert.deepEqual(await on("2026-11-14", "2026-11-17"), ["Saturday late night", "ends before it starts", "due Tuesday 7am"]);
	});

	it("never returns a row with no dates", async () => {
		assert.ok(!(await on("2020-01-01", "2030-12-31")).includes("undated"));
	});
});
