/**
 * The Noticeboard (17 Oct 2026): today at a glance, and the note
 * Jay pins for Elle to find.
 *
 * GET /api/noticeboard reads everything the room shows in ONE call. Nothing
 * here is a new source: tasks and the latest journal entry come from the rooms
 * that keep them (rooms.ts `board`), events from read_calendar, meals from the
 * Kitchen's store, the list from its stored rows (never the HA sync). Each section carries
 * its own `ok` (the Journal also `stale`), so one slow or broken source
 * never blanks the board.
 *
 * "Today" is the HOUSE day: the house's own, turning over at 4am (HOUSE_DAY_STARTS_AT),
 * so at 1am the board still shows the day she's living in.
 *
 * The note: one current row in noticeboard_notes (unpinned_at null — the
 * database holds that with a partial unique index). Pinning a new one unpins
 * the old, which stays as history. Only the Jays pin (noticeboard-tools.ts);
 * only Elle's tap marks one seen.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE_SHIFT_MS, houseDayOf } from "./house-day";
import { roomsHere } from "./rooms-here";
import { roomOpen, type Room } from "./room-code";
import { dateWords, loadKitchen, logWhat, pepsiItem, plannedMeal, readList, suggestFor, type Kitchen } from "./kitchen/store";
import type { PlanSlot } from "./kitchen/rules";
import { dayOf, timeOf, wall } from "../../shared/place";
import { dayEvents, type BoardEvent, type CalendarRow } from "./day-events";

export { dayEvents, type BoardEvent };

// ── The house day ───────────────────────────────────────────────────────────

/** The house day ("YYYY-MM-DD") for an instant. */
export const houseDay = (now: Date): string => houseDayOf(now.toISOString());

/**
 * An instant moved back by the house-day offset: anything that works out
 * "today" on the house's midnight (tasks, the Kitchen's clock) then lands on the
 * house day instead.
 */
const houseShifted = (now: Date): Date => new Date(now.getTime() - HOUSE_SHIFT_MS);

const minutesOf = (hhmm: string): number => {
	const [h, m] = hhmm.split(":").map(Number);
	return (h || 0) * 60 + (m || 0);
};

// ── The note ────────────────────────────────────────────────────────────────

export const NOTE_MAX = 500;
export const NOTE_AUTHORS = ["chatjay", "vosjay"] as const;
export type NoteAuthor = (typeof NOTE_AUTHORS)[number];

export type NoteRow = {
	id: string;
	body: string;
	author: NoteAuthor;
	pinned_at: string;
	seen_at: string | null;
	unpinned_at: string | null;
};

const NOTE_COLS = "id, body, author, pinned_at, seen_at, unpinned_at";

/** The note pinned now, or null. */
export async function currentNote(supabase: SupabaseClient): Promise<NoteRow | null> {
	const { data, error } = await supabase
		.from("noticeboard_notes")
		.select(NOTE_COLS)
		.is("unpinned_at", null)
		.order("pinned_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (error) throw new Error(`The note couldn't be read: ${error.message}`);
	return (data as NoteRow | null) ?? null;
}

/** The last few notes that have been taken down, newest first. */
export async function pastNotes(supabase: SupabaseClient, limit = 5): Promise<NoteRow[]> {
	const { data, error } = await supabase
		.from("noticeboard_notes")
		.select(NOTE_COLS)
		.not("unpinned_at", "is", null)
		.order("pinned_at", { ascending: false })
		.limit(limit);
	if (error) throw new Error(`The old notes couldn't be read: ${error.message}`);
	return (data ?? []) as NoteRow[];
}

/** The body as it will be stored, or an error a Jay can act on. */
export function cleanNoteBody(raw: unknown): { ok: true; body: string } | { ok: false; error: string } {
	const body = typeof raw === "string" ? raw.trim() : "";
	if (!body) return { ok: false, error: "body is the note itself, and it can't be empty." };
	if (body.length > NOTE_MAX) {
		return { ok: false, error: `The note is ${body.length} characters; keep it to ${NOTE_MAX}. It's a note on the board, not a letter.` };
	}
	return { ok: true, body };
}

/**
 * Pin a new note: take the current one down (kept, with unpinned_at), then
 * put this one up. Returns the note as held, and what came down for it.
 */
export async function pinNote(supabase: SupabaseClient, rawBody: unknown, author: NoteAuthor, now = new Date()): Promise<NoteRow & { took_down: string | null }> {
	const clean = cleanNoteBody(rawBody);
	if (!clean.ok) throw new Error(clean.error);
	const at = now.toISOString();
	// Two tries: if the other Jay pinned in the same instant, the unique index
	// refuses the second insert — take theirs down too, and go again.
	let took_down: string | null = null;
	for (let attempt = 0; attempt < 2; attempt++) {
		const down = await supabase.from("noticeboard_notes").update({ unpinned_at: at }).is("unpinned_at", null).select("body");
		if (down.error) throw new Error(`The old note couldn't be taken down: ${down.error.message}`);
		took_down = (down.data as { body: string }[] | null)?.[0]?.body ?? took_down;
		const { data, error } = await supabase
			.from("noticeboard_notes")
			.insert({ body: clean.body, author, pinned_at: at })
			.select(NOTE_COLS)
			.single();
		if (!error) return { ...(data as NoteRow), took_down };
		if ((error as { code?: string }).code !== "23505") throw new Error(`The note couldn't be pinned: ${error.message}`);
	}
	throw new Error("The note couldn't be pinned: another note kept landing at the same moment. Try again.");
}

/** Elle tapped the note. Only the current one, and only the first tap counts. */
export async function markSeen(supabase: SupabaseClient, id: string, now = new Date()): Promise<NoteRow | null> {
	const { data, error } = await supabase
		.from("noticeboard_notes")
		.update({ seen_at: now.toISOString() })
		.eq("id", id)
		.is("unpinned_at", null)
		.is("seen_at", null)
		.select(NOTE_COLS);
	if (error) throw new Error(`The note couldn't be marked seen: ${error.message}`);
	const rows = (data ?? []) as NoteRow[];
	return rows[0] ?? (await currentNote(supabase));
}

export const isNoteId = (v: unknown): v is string =>
	typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

// ── Events ──────────────────────────────────────────────────────────────────

// ── Meals ───────────────────────────────────────────────────────────────────

export type BoardIdea = { recipe_id: string; name: string; pace_words: string; why: string };
export type BoardMeal = {
	planned: { name: string; pace_words: string; ready: boolean; note: string; extras: string[] } | null;
	/** What's been logged for this slot today, one line each. */
	eaten: string[];
	/** Up to three ideas from what's in, only for an open slot still to come. */
	ideas: BoardIdea[];
};

/**
 * Lunch and dinner for the house day: the plan (or what was eaten), and for
 * an empty slot still to come, up to three ideas from AVAILABLE stock —
 * suggestFor never counts stock set aside for another planned meal.
 */
export function boardMeals(k: Kitchen, day: string, minutes: number) {
	const logged = (slot: PlanSlot) => k.log.filter((l) => l.eaten_on === day && l.slot === slot);
	const lunchDone = logged("lunch").length > 0;
	const dinnerDone = logged("dinner").length > 0;
	const next: PlanSlot | null =
		minutes < minutesOf(k.settings.lunch_until) && !lunchDone && !dinnerDone ? "lunch" : !dinnerDone ? "dinner" : null;

	const offered: string[] = [];
	const meal = (slot: PlanSlot): BoardMeal => {
		const eaten = logged(slot).map((l) => logWhat(k, l));
		const p = k.plan.find((x) => x.status === "planned" && x.date === day && x.slot === slot);
		const pm = p ? plannedMeal(k, p) : null;
		const upcoming = next === slot || (slot === "dinner" && next === "lunch");
		const ideas =
			!pm && !eaten.length && upcoming
				? suggestFor(k, slot, {}, offered).map((s) => ({
						recipe_id: s.recipe_id,
						name: s.name,
						pace_words: s.pace_words,
						why: s.why,
					}))
				: [];
		offered.push(...ideas.map((i) => i.recipe_id));
		return {
			planned: pm
				? { name: pm.name, pace_words: pm.pace_words, ready: pm.ready, note: pm.note, extras: pm.extras.map((x) => x.words) }
				: null,
			eaten,
			ideas,
		};
	};
	return { lunch: meal("lunch"), dinner: meal("dinner"), next };
}

/** What the board's quick button needs: the name and how many are left (null: no button). */
export function boardPepsi(k: Kitchen) {
	const p = pepsiItem(k);
	return p ? { name: p.name, quantity: p.quantity } : null;
}

// ── The board ───────────────────────────────────────────────────────────────

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function noteOut(n: NoteRow | null) {
	return n ? { id: n.id, body: n.body, author: n.author, pinned_at: n.pinned_at, seen: n.seen_at !== null } : null;
}

/** Everything the room shows, each section on its own feet. */
export async function getNoticeboard(env: Env, supabase: SupabaseClient, now = new Date()) {
	const today = houseDay(now);
	const shifted = houseShifted(now);
	// Minutes into the house day's clock: past midnight still counts as late tonight.
	const perthNow = wall(now);
	const minutes = perthNow.getUTCHours() * 60 + perthNow.getUTCMinutes() + (perthNow.toISOString().slice(0, 10) === today ? 0 : 1440);

	// A room that's out of the house (one its owner took out, or never added) offers the board nothing.
	const here = async (room: Room | undefined) => !!room && (await roomOpen(room, supabase));
	const tasksRoom = roomsHere().find((r) => r.board?.tasks);
	const journalRoom = roomsHere().find((r) => r.board?.journal);
	const [tasksIn, journalIn, kitchenIn] = await Promise.all([here(tasksRoom), here(journalRoom), here(roomsHere().find((r) => r.id === "kitchen"))]);
	const tasksFrom = tasksIn ? tasksRoom?.board?.tasks : undefined;
	const journalFrom = journalIn ? journalRoom?.board?.journal : undefined;

	const [noteR, tasksR, eventsR, kitchenR, listR, journalR] = await Promise.allSettled([
		currentNote(supabase),
		tasksFrom?.(supabase, { today, clock: shifted }, env),
		// read_calendar reads house days and returns every row that covers the day.
		supabase.rpc("read_calendar", { start_date: today, end_date: today }).then(({ data, error }) => {
			if (error) throw new Error(error.message);
			return (data ?? []) as CalendarRow[];
		}),
		kitchenIn ? loadKitchen(supabase) : null,
		kitchenIn ? readList(supabase) : null,
		journalFrom?.(env),
	]);

	if (noteR.status === "rejected") console.error("Noticeboard note:", noteR.reason);
	if (tasksR.status === "rejected") console.error("Noticeboard tasks:", tasksR.reason);
	if (eventsR.status === "rejected") console.error("Noticeboard events:", eventsR.reason);
	if (kitchenR.status === "rejected") console.error("Noticeboard meals:", kitchenR.reason);
	if (listR.status === "rejected") console.error("Noticeboard shopping:", listR.reason);
	if (journalR.status === "rejected") console.error("Noticeboard journal:", journalR.reason);

	const tasks =
		tasksR.status === "fulfilled"
			? tasksR.value
				? { ok: true as const, ...tasksR.value }
				: null // No room here keeps tasks, so the board has no tasks section.
			: { ok: false as const, error: message(tasksR.reason), items: [], counts: { today: 0, overdue: 0 } };

	return {
		today,
		today_words: dateWords(today),
		note: noteR.status === "fulfilled" ? noteOut(noteR.value) : null,
		note_ok: noteR.status === "fulfilled",
		tasks,
		events:
			eventsR.status === "fulfilled"
				? { ok: true as const, items: dayEvents(eventsR.value, today) }
				: { ok: false as const, error: message(eventsR.reason), items: [] },
		// No Kitchen in the house: no meals, no list, no quick button (null, so the cards go).
		meals: !kitchenIn
			? null
			: kitchenR.status === "fulfilled" && kitchenR.value
				? { ok: true as const, ...boardMeals(kitchenR.value, today, minutes) }
				: { ok: false as const, error: kitchenR.status === "rejected" ? message(kitchenR.reason) : "no kitchen", lunch: null, dinner: null, next: null },
		// The Kitchen's quick button: the board posts to /api/kitchen/pepsi, the same as the Kitchen's.
		pepsi: kitchenR.status === "fulfilled" && kitchenR.value ? boardPepsi(kitchenR.value) : null,
		shopping: !kitchenIn
			? null
			: listR.status === "fulfilled" && listR.value
				? { ok: true as const, count: listR.value.filter((l) => !l.done).length }
				: { ok: false as const, error: listR.status === "rejected" ? message(listR.reason) : "no kitchen", count: null },
		journal:
			journalR.status === "fulfilled"
				? journalR.value
					? { ok: true as const, ...journalR.value }
					: null
				: { ok: false as const, stale: false, error: message(journalR.reason), latest: null },
	};
}
