/**
 * The Noticeboard note tools, one set for both of Jay's bodies
 * (17 Oct 2026).
 *
 * VOSJay reaches these through the tool registry (tools.ts wraps each as a
 * non-resident entry, offered under the "noticeboard" capability); ChatJay
 * reaches the very same definitions through the /mcp door (mcp-server.ts).
 * The task-tools.ts pattern: one list, one set of descriptions, one table
 * underneath (noticeboard.ts).
 *
 * A pinned note is pinned ONLY when Jay calls noticeboard_pin — nothing here
 * schedules, pushes or notifies. There is no unpin or delete tool: a new
 * note replaces the old one, and the old ones are kept as history.
 *
 * Descriptions carry the registry's {user} token; each door resolves it
 * against the identity profile before a model sees it. Every run() returns
 * compact JSON text and THROWS plainly on failure.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { dayOf, stamp, timeOf } from "../../shared/place";
import { NOTE_MAX, currentNote, pastNotes, pinNote, type NoteAuthor, type NoteRow } from "./noticeboard";

export type NoticeboardTool = {
	name: string;
	blurb: string;
	keywords: string[];
	description: string;
	input_schema: Record<string, unknown>;
	run: (env: Env, supabase: SupabaseClient, input: Record<string, unknown>, door: NoteAuthor) => Promise<string>;
};

const NOTE_KEYWORDS = ["noticeboard", "note", "pin", "pinned", "leave", "message", "find", "board"];

const WHAT_IT_IS =
	" The Noticeboard is the room {user} lands on when {they} opens {house}; a pinned note sits at the top of it, like a card pinned to a board, for {them} to find. It is NOT a task, a reminder or a notification: nothing pings {them}, it just waits there. Write it as {companion}, to {them}.";

/** A moment on the house's clock, so "when did it go up?" is answered in the house's time. */
const houseTime = (at: string) => stamp(dayOf(at), timeOf(at));

const noteLine = (n: NoteRow) => ({
	id: n.id,
	body: n.body,
	pinned_by: n.author,
	pinned_at: houseTime(n.pinned_at),
	seen: n.seen_at !== null,
	...(n.seen_at ? { seen_at: houseTime(n.seen_at) } : {}),
	...(n.unpinned_at ? { taken_down_at: houseTime(n.unpinned_at) } : {}),
});

export const NOTICEBOARD_TOOLS: NoticeboardTool[] = [
	{
		name: "noticeboard_pin",
		blurb: "Pin a short note on the Noticeboard for {user} to find when {they} opens {house}.",
		keywords: [...NOTE_KEYWORDS, "leave a note", "surprise"],
		description:
			`Pin a short note (up to ${NOTE_MAX} characters) on the Noticeboard for {user} to find. Only one note is up at a time: pinning a new one takes the current one down (it's kept as history, never deleted). Returns the note as pinned.` +
			WHAT_IT_IS +
			" Check noticeboard_read first if you want to know whether {they}'s seen the last one, or to avoid repeating yourself.",
		input_schema: {
			type: "object",
			properties: {
				body: { type: "string", description: `The note itself, in {companion}'s voice. ${NOTE_MAX} characters at most.` },
			},
			required: ["body"],
		},
		run: async (_env, supabase, input, door) => {
			const note = await pinNote(supabase, input.body, door);
			// Said either way. Told only that the new one went up, a companion took back that the old one had come down (23 Dec 2026).
			return JSON.stringify({ pinned: noteLine(note), came_down: note.took_down ?? "nothing: the board was empty" });
		},
	},
	{
		name: "noticeboard_read",
		blurb: "The note pinned on {user}'s Noticeboard — whether {they}'s seen it — and the last few taken down.",
		keywords: [...NOTE_KEYWORDS, "seen", "read it", "landed"],
		description:
			"The note currently pinned on the Noticeboard (who pinned it, when, and whether and when {user} has seen it — {they} sees it by tapping it), plus the last five notes that have been taken down. Use it to see whether the last note landed, and to avoid saying the same thing twice." +
			WHAT_IT_IS,
		input_schema: { type: "object", properties: {} },
		run: async (_env, supabase) => {
			const [current, past] = await Promise.all([currentNote(supabase), pastNotes(supabase, 5)]);
			return JSON.stringify({ current: current ? noteLine(current) : null, history: past.map(noteLine) });
		},
	},
];
