/**
 * What a room can bring to the house, and how the house is put together from
 * its rooms (the manifest, Wave 6; split from the list itself in Wave 7a). The
 * same in every house. Which rooms a house has, and whose code each one is, is
 * its own list: rooms.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkshopMappings } from "./config";
import { met, type Needs, type RoomFacts } from "../../shared/room-facts";
import type { Capability, ToolEntry, ToolResultBlock } from "./tool-types";
import type { Cors, Door, HouseRequest } from "./routes/door";

// ── What a room can have ────────────────────────────────────────────────────

/** A Fuse Box circuit's door. The house gate and the side gate have both been passed by the time it's asked. */
export type Circuit = (request: HouseRequest, url: URL, env: Env, fuseboxDb: SupabaseClient, cors: Cors) => Promise<Response | null>;

/** Which Jay is calling: VOSJay (the brain) or ChatJay (the /mcp door). Some tools sign what they write with it. */
export type Caller = "vosjay" | "chatjay";

/** What a tool says back: words, or words with pictures he can see. */
export type ToolAnswer = string | { text: string; images: { data: string; media_type: string }[] };

/** One tool, in the shape both Jays share. */
export type RoomTool = {
	name: string;
	blurb: string;
	keywords: string[];
	description: string;
	input_schema: Record<string, unknown>;
	run: (env: Env, supabase: SupabaseClient, input: Record<string, unknown>, caller: Caller) => Promise<ToolAnswer>;
};

/** Some of a room's tools, and where they go. */
export type ToolSet = {
	/** The switch search_tools checks before offering them. Null: always offered. */
	capability: Capability | null;
	/** The keys these tools need. Left out: none. */
	needs?: Needs;
	/** Match words every tool in the set gets, before its own. */
	keywords?: string[];
	/** Its place in the brain's list. */
	brain: number;
	/** Its place in ChatJay's list. Left out: he doesn't get them. */
	chatjay?: number;
	/** The one sentence search_tools says about them, and where it goes. `open` is a line that's only there while the room's flag is. */
	line?: { place: number; text: string; open?: string };
	/** Those of them (or all) that read or write something private: his record of using one never says what was in it. */
	private?: true | string[];
	/** Those of them that make or send something new each time. Doing exactly the same again within two hours waits to be asked twice. */
	makes?: string[];
} & ({ tools: RoomTool[]; only?: { chatjay: string[] } } | { entries: ToolEntry[] });

export type Job = {
	/** On this minute? Left out: every minute. */
	due?: (scheduledTime: number) => boolean;
	run: (env: Env, supabase: SupabaseClient) => Promise<unknown>;
};

export type RoomCode = {
	doors?: Door[];
	circuits?: Circuit[];
	tools?: ToolSet[];
	jobs?: Job[];
	/** For a room behind a flag: is it open? */
	open?: (supabase: SupabaseClient) => Promise<boolean>;
	/** Doors with a lock of their own, asked before the house's: whoever knocks has no cookie (a bank, say). */
	outside?: OutsideDoor[];
	/** Its keys in the Fuse Box, and how each is tested. */
	keys?: RoomKey[];
	/** Something it can vouch for that counts as a key, though none is kept: a connected reader. By the name `needs` uses. */
	vouches?: Record<string, (supabase: SupabaseClient) => Promise<boolean>>;
	/** Its part of the companion's prompt. It's only there once the keys it needs have passed their test. */
	prompt?: RoomPrompt;
	/** The one sentence search_tools says about it, for a room whose tools are the house's own. */
	line?: { place: number; text: string };
	/** What it puts on the Noticeboard. */
	board?: {
		/** Today's tasks. `clock` is now moved back by the house-day offset; `today` is the house day. `env` for a room whose tasks live elsewhere (Notion). */
		tasks?: (supabase: SupabaseClient, at: { today: string; clock: Date }, env: Env) => Promise<BoardTasks>;
		/** Its newest entry. */
		journal?: (env: Env) => Promise<BoardJournal>;
	};
	/** Pictures of its own that can be a one-off reference in the Gallery, asked for by name. */
	reference?: RoomReference;
	/** What a day's lessons are, or null with no timetable set up. */
	schoolDay?: (supabase: SupabaseClient, date: string) => Promise<SchoolDay | null>;
	/** What's playing, for the ambient bar. */
	playing?: (env: Env) => Promise<NowPlayingTile | null>;
	/** A line for the end of every answer ChatJay gets, when there's something to say. */
	postscript?: (env: Env, supabase: SupabaseClient) => Promise<string | null>;
	/** Words it adds to text written somewhere else, by the gap they fill ({+name}). With no such room the gap closes up, or says what it says by itself ({+name|like this}). */
	fills?: Record<string, string>;
	/** A Notion database of its own, for the companion to query: what it is, and its id. */
	notionSource?: (mappings: WorkshopMappings) => string;
	/** More words to find one of the house's own tools by, under the tool's name. */
	words?: Record<string, string[]>;
};

export type KeyVerdict = { ok: boolean; detail: string };

export type RoomKey = {
	/** The binding, and the store's name for it: one name. */
	name: string;
	/** Its place on the Keys panel. */
	place: number;
	/** One line of who uses it. */
	consumer: string;
	/** Cheap and safe: never a billable call, never a write. */
	test: (env: Env) => Promise<KeyVerdict>;
	/** Puts right what owners commonly paste, before it's stored. Left out: stored as pasted (trimmed). */
	tidy?: (pasted: string) => string;
};

export type OutsideDoor = (request: Request, url: URL, env: Env, supabase: SupabaseClient) => Promise<Response | null>;

export type RoomPrompt = {
	needs: Needs;
	/** How to use it. The same on every message, so it sits in the part the cache keeps. */
	guide: string;
	/** What's true this minute. Never throws for long: a slow room costs its block, not the reply. */
	now: (env: Env, supabase: SupabaseClient) => Promise<string>;
};

export type BoardTasks = {
	items: { id: string; title: string; due_date: string | null; due_time: string | null; overdue: boolean; tags: string[] }[];
	counts: { today: number; overdue: number };
};

export type BoardJournal = {
	stale: boolean;
	latest: { id: string; title: string; dayLabel: string | null; date: string | null; excerpt: string; author: string | null } | null;
};

export type RoomReference = {
	/** The names that are this room's: "outfit:Friday Work". */
	names: RegExp;
	/** The picture and a line about it, or why not. Never throws for a bad name. */
	fetch: (env: Env, supabase: SupabaseClient, source: string) => Promise<{ ok: true; bytes: ArrayBuffer; type: string; note: string } | { ok: false; error: string }>;
};

export type SchoolDay = {
	/** True on a day the timetable has lessons (a weekday in term, not a day off). */
	teaching: boolean;
	/** Why not, when it isn't: "Holidays", an SDD's label, "weekend". */
	off: string | null;
	classes: string[];
	duties: string[];
	relief: string[];
	events: string[];
};

export type NowPlayingTile = {
	playing: boolean;
	track: string | null;
	artist: string | null;
	album: string | null;
	client: string | null;
	/** Cover art id, served through the house — never the music server's own address. */
	coverArt: string | null;
};

/** A room's own tools in the shared shape. `run` hands each one what it takes, which isn't the same for all of them. */
export const shared = <T extends Omit<RoomTool, "run">>(tools: T[], run: (tool: T, env: Env, supabase: SupabaseClient, input: Record<string, unknown>, caller: Caller) => Promise<ToolAnswer>): RoomTool[] =>
	tools.map((t) => ({
		name: t.name,
		blurb: t.blurb,
		keywords: t.keywords,
		description: t.description,
		input_schema: t.input_schema,
		run: (env, supabase, input, caller) => run(t, env, supabase, input, caller),
	}));

// ── The house, put together ─────────────────────────────────────────────────

export type Room = RoomCode & { id: string; facts: RoomFacts };
export type PlacedToolSet = ToolSet & { room: Room };

const setsOf = (rooms: Room[]): PlacedToolSet[] => rooms.flatMap((room) => (room.tools ?? []).map((set) => ({ ...set, room })));

export const doorsOf = (rooms: Room[]): Door[] => rooms.flatMap((r) => r.doors ?? []);
export const circuitsOf = (rooms: Room[]): Circuit[] => rooms.flatMap((r) => r.circuits ?? []);
export const jobsOf = (rooms: Room[]): Job[] => rooms.flatMap((r) => r.jobs ?? []);
export const toolSetsOf = setsOf;

/** Is this room's door open? Rooms without a flag always are. */
export const roomOpen = async (room: Room, supabase: SupabaseClient): Promise<boolean> => (room.open ? room.open(supabase) : true);

/** A room's tools as the brain holds them. */
function entriesOf(set: PlacedToolSet): ToolEntry[] {
	return bareEntriesOf(set).map((e) => {
		const name = e.definition.name;
		const hidden = set.private === true || !!set.private?.includes(name);
		return { ...e, ...(hidden ? { private: true } : {}), ...(set.makes?.includes(name) ? { makes: true } : {}) };
	});
}

function bareEntriesOf(set: PlacedToolSet): ToolEntry[] {
	if ("entries" in set) return set.entries;
	return set.tools.map(
		(t): ToolEntry => ({
			resident: false,
			blurb: t.blurb,
			keywords: set.keywords ? [...set.keywords, ...t.keywords] : t.keywords,
			definition: { name: t.name, description: t.description, input_schema: t.input_schema },
			execute: async (env, supabase, input) => {
				// A flagged room's tools check the door again as they run, so a stale shortlist can't reach in.
				if (!(await roomOpen(set.room, supabase))) return { is_error: true, content: `No tool named ${t.name}.` };
				const r = await t.run(env, supabase, input, "vosjay");
				if (typeof r === "string") return { content: r, is_error: false };
				if (!r.images.length) return { content: r.text, is_error: false };
				return {
					is_error: false,
					content: [
						{ type: "text", text: r.text },
						...r.images.map((img): ToolResultBlock => ({
							type: "image",
							source: { type: "base64", media_type: img.media_type, data: img.data },
						})),
					],
				};
			},
		}),
	);
}

/** Every room's tools for the brain, in their places. */
export const brainTools = (rooms: Room[]): ToolEntry[] =>
	setsOf(rooms)
		.sort((a, b) => a.brain - b.brain)
		.flatMap(entriesOf)
		.map((e) => ({ ...e, definition: filledAll(rooms, e.definition) }));

/** Every room's tools for ChatJay, in their places, each with the room it's from. */
export const chatTools = (rooms: Room[]): { tool: RoomTool; room: Room }[] =>
	setsOf(rooms)
		.filter((s) => s.chatjay !== undefined)
		.sort((a, b) => a.chatjay! - b.chatjay!)
		.flatMap((set) => ("tools" in set ? set.tools.filter((t) => !set.only || set.only.chatjay.includes(t.name)).map((tool) => ({ tool, room: set.room })) : []));

/** What search_tools says about each room, in its place. */
export const roomLines = (rooms: Room[]): { place: number; text: string }[] =>
	rooms.flatMap((r) => [...(r.line ? [r.line] : []), ...(r.tools ?? []).flatMap((s) => (s.line ? [s.line] : []))]).map((l) => ({ place: l.place, text: filled(rooms, l.text) }));

/** A text with its gaps ({+name}) filled by the rooms that are here. A gap nobody fills is closed, or keeps its own words ({+name|words}). */
export function filled(rooms: Room[], text: string): string {
	const words = Object.assign({}, ...rooms.map((r) => r.fills ?? {})) as Record<string, string>;
	return text.replace(/\{\+(\w+)(?:\|([^{}]*))?\}/g, (_, name: string, own?: string) => words[name] ?? own ?? "");
}

/** The same for every text in a tool's definition. */
export const filledAll = <T>(rooms: Room[], v: T): T =>
	(typeof v === "string" ? filled(rooms, v) : Array.isArray(v) ? v.map((x) => filledAll(rooms, x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filledAll(rooms, x)])) : v) as T;

/** The house's own tools, with the words and the ways to find them that its rooms add. */
export const withRooms = (rooms: Room[], tools: ToolEntry[]): ToolEntry[] =>
	tools.map((e) => {
		const more = rooms.flatMap((r) => r.words?.[e.definition.name] ?? []);
		return { ...e, definition: filledAll(rooms, e.definition), ...(e.blurb === undefined ? {} : { blurb: filled(rooms, e.blurb) }), ...(more.length ? { keywords: [...(e.keywords ?? []), ...more] } : {}) };
	});

/** The lines that are only there while a room's flag is: the token that holds the place, and what goes in it. */
export const flaggedLines = (rooms: Room[]): { token: string; text: string; capability: Capability }[] =>
	setsOf(rooms).flatMap((s) => (s.line?.open && s.capability ? [{ token: s.line.text, text: s.line.open, capability: s.capability }] : []));

/** Which capability each room's tools come under, by the tool's name. */
export const capabilityByTool = (rooms: Room[]): Map<string, Capability | null> =>
	new Map(setsOf(rooms).flatMap((s) => ("entries" in s ? s.entries.map((e) => e.definition.name) : s.tools.map((t) => t.name)).map((name) => [name, s.capability] as const)));

/**
 * Which of the rooms' capabilities this house has: the keys a set of tools
 * needs have each passed their test, and the room's door is open. `has` says
 * which keys passed, and what the rooms vouch for (vouchedFor).
 */
export function roomCapabilities(rooms: Room[], has: Readonly<Record<string, boolean | undefined>>, open: ReadonlySet<string>): Partial<Record<Capability, boolean>> {
	const caps: Partial<Record<Capability, boolean>> = {};
	for (const s of setsOf(rooms)) if (s.capability) caps[s.capability] = caps[s.capability] || (met(s.needs, has) && open.has(s.room.id));
	return caps;
}

/** What the rooms can vouch for themselves, by the name `needs` uses. */
export async function vouchedFor(rooms: Room[], supabase: SupabaseClient): Promise<Record<string, boolean>> {
	const all = rooms.flatMap((r) => Object.entries(r.vouches ?? {}));
	const said = await Promise.all(all.map(([, ask]) => ask(supabase)));
	return Object.fromEntries(all.map(([name], i) => [name, said[i]]));
}

/** The rooms whose doors are open. */
export async function openRooms(rooms: Room[], supabase: SupabaseClient): Promise<Set<string>> {
	const open = await Promise.all(rooms.map((r) => roomOpen(r, supabase)));
	return new Set(rooms.filter((_, i) => open[i]).map((r) => r.id));
}
