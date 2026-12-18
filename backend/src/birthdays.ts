/**
 * Birthdays (25 Oct 2026) — the people whose birthdays the house keeps, in
 * Supabase. The Workshop's Birthdays tool and the companion (both doors) read
 * and write them here. A house with a calendar sync also mirrors each one's
 * next birthday into the agenda as 'birthdays'; one without shows them here
 * and on the Noticeboard only.
 *
 * A birthday is a month and a day, with the year when it's known (so "turns
 * 37" can be said). 29 Feb lands on the 28th in other years, as the mirror
 * has always done.
 *
 * Three callers, one module (the tasks.ts pattern): the routes in index.ts,
 * the brain's registry and the /mcp door (both through BIRTHDAY_TOOLS).
 * The companion can add and change; deleting stays the owner's, in the Workshop.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { dayOf } from "../../shared/place";

export type Birthday = {
	id: string;
	name: string;
	month: number;
	day: number;
	year: number | null;
	note: string;
	/** The next one, YYYY-MM-DD in house time (today if it's today). */
	next: string;
	/** Days until it: 0 today, 1 tomorrow. */
	in_days: number;
	/** The age they turn on `next`, when the year is known. */
	turns: number | null;
};

export class BirthdayError extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message);
	}
}

const COLS = "id, name, month, day, year, note";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysIn = (m: number) => (m === 2 ? 29 : [4, 6, 9, 11].includes(m) ? 30 : 31);

/** Today in house time, YYYY-MM-DD. */
export const perthToday = (now = new Date()): string => dayOf(now);

/** Where a stored row's next birthday falls, from `today` (YYYY-MM-DD). */
export function nextOf(row: { month: number; day: number; year: number | null }, today: string): Pick<Birthday, "next" | "in_days" | "turns"> {
	const [ty, tm, td] = today.split("-").map(Number);
	const onYear = (y: number) => (row.month === 2 && row.day === 29 && !isLeap(y) ? 28 : row.day);
	let y = ty;
	if (row.month < tm || (row.month === tm && onYear(ty) < td)) y = ty + 1;
	const next = `${y}-${pad(row.month)}-${pad(onYear(y))}`;
	const in_days = Math.round((Date.parse(`${next}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
	return { next, in_days, turns: row.year ? y - row.year : null };
}

type Row = Omit<Birthday, "next" | "in_days" | "turns">;
const shape = (r: Row, today: string): Birthday => ({ ...r, ...nextOf(r, today) });

/** Everyone, soonest birthday first. */
export async function listBirthdays(supabase: SupabaseClient, now = new Date()): Promise<Birthday[]> {
	const { data, error } = await supabase.from("birthdays").select(COLS);
	if (error) throw new Error(`birthdays read failed: ${error.message}`);
	const today = perthToday(now);
	return ((data ?? []) as Row[]).map((r) => shape(r, today)).sort((a, b) => a.in_days - b.in_days || a.name.localeCompare(b.name));
}

async function readOne(supabase: SupabaseClient, id: string): Promise<Birthday | null> {
	const { data, error } = await supabase.from("birthdays").select(COLS).eq("id", id).limit(1);
	if (error) throw new Error(`birthday read failed: ${error.message}`);
	const r = (data ?? [])[0] as Row | undefined;
	return r ? shape(r, perthToday()) : null;
}

/**
 * The fields a write may set. `date` is the friendly way in: "1990-10-31"
 * (year known) or "10-31" (no year); month/day/year can also be passed apart.
 */
function fields(body: Record<string, unknown>, held?: Row): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if ("name" in body) {
		const n = typeof body.name === "string" ? body.name.trim() : "";
		if (!n) throw new BirthdayError("A birthday needs a name.");
		out.name = n.slice(0, 120);
	}
	if ("note" in body) {
		if (typeof body.note !== "string") throw new BirthdayError("note is text.");
		out.note = body.note.trim().slice(0, 1000);
	}
	if ("date" in body) {
		const m = typeof body.date === "string" ? /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(body.date.trim()) : null;
		if (!m) throw new BirthdayError("The date is YYYY-MM-DD, or MM-DD when the year isn't known.");
		out.year = m[1] ? Number(m[1]) : null;
		out.month = Number(m[2]);
		out.day = Number(m[3]);
	}
	for (const k of ["month", "day", "year"] as const) {
		if (!(k in body)) continue;
		const v = body[k];
		if (k === "year" && (v === null || v === "")) out.year = null;
		else if (typeof v !== "number" || !Number.isInteger(v)) throw new BirthdayError(`${k} is a whole number.`);
		else out[k] = v;
	}
	const month = (out.month ?? held?.month) as number | undefined;
	const day = (out.day ?? held?.day) as number | undefined;
	const year = ("year" in out ? out.year : held?.year) as number | null | undefined;
	if (!month || !day) throw new BirthdayError("A birthday needs its month and day.");
	if (month < 1 || month > 12 || day < 1 || day > daysIn(month)) throw new BirthdayError("That's not a real day.");
	if (year != null && (year < 1900 || year > Number(perthToday().slice(0, 4)))) throw new BirthdayError("That year doesn't look right.");
	if (year != null && month === 2 && day === 29 && !isLeap(year)) throw new BirthdayError(`${year} had no 29 February.`);
	return out;
}

export async function createBirthday(supabase: SupabaseClient, body: Record<string, unknown>): Promise<Birthday> {
	if (!("name" in body)) throw new BirthdayError("A birthday needs a name.");
	const f = fields(body);
	const id = crypto.randomUUID();
	const { error } = await supabase.from("birthdays").insert({ id, ...f });
	if (error) throw new Error(`birthday create failed: ${error.message}`);
	return (await readOne(supabase, id))!;
}

export async function updateBirthday(supabase: SupabaseClient, id: unknown, body: Record<string, unknown>): Promise<Birthday> {
	if (typeof id !== "string" || !UUID.test(id)) throw new BirthdayError("no such birthday", 404);
	const { data, error } = await supabase.from("birthdays").select(COLS).eq("id", id).limit(1);
	if (error) throw new Error(`birthday read failed: ${error.message}`);
	const held = (data ?? [])[0] as Row | undefined;
	if (!held) throw new BirthdayError("no such birthday", 404);
	const f = fields(body, held);
	if (!Object.keys(f).length) throw new BirthdayError("Nothing to change.");
	const { error: uErr } = await supabase.from("birthdays").update({ ...f, updated_at: new Date().toISOString() }).eq("id", id);
	if (uErr) throw new Error(`birthday update failed: ${uErr.message}`);
	return (await readOne(supabase, id))!;
}

export async function deleteBirthday(supabase: SupabaseClient, id: unknown): Promise<void> {
	if (typeof id !== "string" || !UUID.test(id)) throw new BirthdayError("no such birthday", 404);
	const { error } = await supabase.from("birthdays").delete().eq("id", id);
	if (error) throw new Error(`birthday delete failed: ${error.message}`);
}

// ── The companion's tools ──────────────────────────────────────────────────────────────

export type BirthdayTool = {
	name: string;
	blurb: string;
	keywords: string[];
	description: string;
	input_schema: Record<string, unknown>;
	run: (env: Env, supabase: SupabaseClient, input: Record<string, unknown>) => Promise<string>;
};

const KEYWORDS = ["birthday", "birthdays", "born", "age", "turns", "card", "present", "gift"];
const line = (b: Birthday) => ({
	id: b.id,
	name: b.name,
	birthday: b.year ? `${b.year}-${pad(b.month)}-${pad(b.day)}` : `${pad(b.month)}-${pad(b.day)} (year unknown)`,
	next: b.next,
	in_days: b.in_days,
	turns: b.turns ?? undefined,
	note: b.note || undefined,
});

export const BIRTHDAY_TOOLS: BirthdayTool[] = [
	{
		name: "birthday_list",
		blurb: "Whose birthday is coming up — {user}'s birthday list, soonest first.",
		keywords: [...KEYWORDS, "upcoming", "next", "coming up", "who"],
		description:
			"{user}'s birthday list (the Workshop's Birthdays), soonest first: each person's birthday, the next one's date, days until it, and the age they turn when the year is known. within_days narrows it (30 = the next month).",
		input_schema: {
			type: "object",
			properties: { within_days: { type: "integer", description: "Only birthdays this many days away or fewer." } },
		},
		run: async (_env, supabase, input) => {
			const all = await listBirthdays(supabase);
			const within = typeof input.within_days === "number" ? input.within_days : null;
			const list = within === null ? all : all.filter((b) => b.in_days <= within);
			return JSON.stringify({ today: perthToday(), count: list.length, birthdays: list.map(line) });
		},
	},
	{
		name: "birthday_save",
		blurb: "Add someone's birthday to {user}'s list, or fix one.",
		keywords: [...KEYWORDS, "add", "remember", "change", "fix"],
		description:
			"Add a birthday to {user}'s list, or change one (pass its id from birthday_list). name and date to add: date is YYYY-MM-DD, or MM-DD when the year isn't known. Changing: only what you pass changes. There's no delete — that's {user}'s, in the Workshop. The answer is the birthday as saved.",
		input_schema: {
			type: "object",
			properties: {
				id: { type: "string", description: "To change one. Leave out to add." },
				name: { type: "string" },
				date: { type: "string", description: "YYYY-MM-DD, or MM-DD without the year." },
				note: { type: "string", description: "Anything worth remembering (who they are, gift ideas)." },
			},
		},
		run: async (_env, supabase, input) => {
			const body: Record<string, unknown> = {};
			for (const k of ["name", "date", "note"]) if (k in input) body[k] = input[k];
			const hasId = input.id !== undefined && input.id !== "";
			if (!hasId && !("date" in body)) throw new BirthdayError("Adding one needs its date: YYYY-MM-DD, or MM-DD without the year.");
			const saved = hasId ? await updateBirthday(supabase, input.id, body) : await createBirthday(supabase, body);
			return JSON.stringify({ saved: line(saved) });
		},
	},
];
