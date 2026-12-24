/**
 * The door an AI app comes in by (/mcp, mcp-server.ts), run by the owner from the
 * Fuse Box's Connected apps page. It's shut until they open it, it shares only the
 * rooms and the topics of memory they tick (connect-memories.ts), and it only looks
 * unless they say it may change things. A memory it can only ever read.
 *
 * Every pass it gives out carries the door's turn. Disconnecting everything makes a
 * new turn, and passes with the old one stop working straight away.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { MEMORIES_READ, TOPICS, memoriesTool } from "./connect-memories";
import { lantern } from "./front-door";
import { roomsIn } from "./house-rooms";
import type { OwnersDoor, ToolKind } from "./owners-door";
import { checkHousePassword } from "./setup";
import { rightOne, waitFor, waitWords, wrongOne } from "./wrong-passwords";

// Not under "door.": that's where wrong passwords are counted, and those are cleared away each day.
const KEY = "connect.settings";

// ── What can be shared ──────────────────────────────────────────────────────

export type Shareable = {
	id: string;
	name: string;
	icon: string;
	/** What an app sees with this ticked. */
	what: string;
	/** What it can do besides, once it may change things. */
	changes: string;
	/** The room it's in (house-rooms.ts). Without that room there's nothing to share. */
	row: string;
	/**
	 * Its tools at the door, and what each does. A tool that isn't written down here
	 * isn't offered, so a new one stays inside until somebody has decided.
	 */
	tools: Record<string, ToolKind>;
};

export const SHAREABLE: readonly Shareable[] = [
	{
		id: "kitchen",
		name: "The Kitchen",
		icon: "ti-tools-kitchen-2",
		what: "Your recipes, what's in the cupboards, what you've eaten, the meal plan and the shopping list.",
		changes: "Log meals, plan them, save recipes, and change what's in and what's on the list.",
		row: "kitchen",
		tools: {
			kitchen_today: "look",
			kitchen_suggest: "look",
			kitchen_pantry: "look",
			kitchen_recipes: "look",
			kitchen_list: "both",
			kitchen_log: "change",
			kitchen_plan: "change",
			kitchen_stock: "change",
			kitchen_recipe_save: "change",
			kitchen_product_save: "change",
		},
	},
	{
		id: "wardrobe",
		name: "The Dressing Room",
		icon: "ti-hanger",
		what: "Your clothes, outfits and packing lists, with their pictures.",
		changes: "Save outfits, note what you wore, tag clothes, and change your packing lists.",
		row: "wardrobe",
		tools: {
			wardrobe_pieces: "look",
			wardrobe_outfits: "look",
			wardrobe_suggest: "look",
			wardrobe_trips: "look",
			wardrobe_pack_suggest: "look",
			wardrobe_basics: "both",
			wardrobe_worn: "change",
			wardrobe_tag: "change",
			wardrobe_save_outfit: "change",
			wardrobe_pack: "change",
		},
	},
	{
		id: "birthdays",
		name: "Birthdays",
		icon: "ti-cake",
		what: "The people on your birthday list, their dates and your notes about them.",
		changes: "Add a birthday, or fix one.",
		row: "workshop",
		tools: { birthday_list: "look", birthday_save: "change" },
	},
	{
		id: "noticeboard",
		name: "The Noticeboard",
		icon: "ti-pin",
		what: "The note that's pinned up, and the last few before it.",
		changes: "Pin a new note.",
		row: "noticeboard",
		tools: { noticeboard_read: "look", noticeboard_pin: "change" },
	},
	{
		id: "gallery",
		name: "The Gallery",
		icon: "ti-photo",
		what: "Your newest pictures, and what was asked for in each.",
		changes: "Make new pictures. Each one is paid for with your getimg key.",
		row: "gallery",
		tools: { list_recent_images: "look", generate_image: "change" },
	},
];

/**
 * For a tool that does both: is this one only looking? Anything it can't read plainly is a change.
 * (Looking in the Kitchen also lets it tidy its own list and plan, as opening the room does.)
 */
const ONLY_LOOKS: Record<string, (input: Record<string, unknown>) => boolean> = {
	kitchen_list: ({ action }) => action === undefined || action === null || (typeof action === "string" && ["", "read"].includes(action.trim().toLowerCase())),
	wardrobe_basics: (input) => ["set", "adjust", "remove"].every((k) => input[k] === undefined || input[k] === null || (Array.isArray(input[k]) && input[k].length === 0)),
};

export const LOOK_ONLY = "This house only lets you look, so nothing was changed. Its owner can allow changes in the Fuse Box, under Connected apps.";

// ── How it's set ────────────────────────────────────────────────────────────

export type DoorSettings = { on: boolean; change: boolean; rooms: string[]; topics: string[]; turn: string };

/** Those of a list that are ticked, in the list's own order. Anything else that was kept is nothing. */
const known = (list: readonly { id: string }[], ticked: unknown): string[] => (Array.isArray(ticked) ? list.map((x) => x.id).filter((id) => ticked.includes(id)) : []);

/** As the owner left it. A house that's never opened it has it shut, with nothing ticked. */
export async function loadDoor(db: SupabaseClient): Promise<DoorSettings> {
	const { data, error } = await db.from("preferences").select("value").eq("key", KEY).maybeSingle();
	if (error) throw new Error(`Couldn't read how the door is set: ${error.message}`);
	const v = (data?.value ?? {}) as Partial<Record<keyof DoorSettings, unknown>>;
	const turn = typeof v.turn === "string" ? v.turn : "";
	return {
		// With no turn there's nothing to tell a good pass by.
		on: v.on === true && turn !== "",
		change: v.change === true,
		rooms: known(SHAREABLE, v.rooms),
		topics: known(TOPICS, v.topics),
		turn,
	};
}

async function keep(db: SupabaseClient, value: DoorSettings): Promise<DoorSettings> {
	const { error } = await db.from("preferences").upsert({ key: KEY, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
	if (error) throw new Error(`Couldn't save how the door is set: ${error.message}`);
	return value;
}

/** Keeps the owner's switches and ticks. Whoever is connected stays connected. */
export async function saveDoor(db: SupabaseClient, wanted: { on: boolean; change: boolean; rooms: string[]; topics?: string[] }): Promise<DoorSettings> {
	const was = await loadDoor(db);
	return keep(db, { on: wanted.on, change: wanted.change, rooms: known(SHAREABLE, wanted.rooms), topics: known(TOPICS, wanted.topics ?? was.topics), turn: was.turn || crypto.randomUUID() });
}

/** Ends every connection. The door stays as it was, so an app can come back with the password. */
export async function disconnectAll(db: SupabaseClient): Promise<DoorSettings> {
	return keep(db, { ...(await loadDoor(db)), turn: crypto.randomUUID() });
}

// ── The door itself ─────────────────────────────────────────────────────────

const listed = (names: string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

/** The page's own colours, and what it wears here. The words on the button go before the page's own text, which is the same colour. */
const WEARS: [string, string][] = [
	["border-radius:9px;color:#F4F3F1;font-weight:600", `border-radius:9px;color:${lantern("teal-ink")};font-weight:600`],
	["#0F1717", lantern("bg")],
	["#F4F3F1", lantern("tx")],
	["#1A2424", lantern("surface")],
	["#3A4D4D", lantern("bd")],
	["#A8A59E", lantern("tx2")],
	["#73B6B8", lantern("teal")], // The slot's name: in Lantern it's amber.
	["#1B7B7E", lantern("teal")],
	["#C44545", lantern("red")],
	["Fraunces", "Newsreader"],
	// So the box fits on a phone.
	["width:min(340px,90vw)}", "width:min(396px,92vw);box-sizing:border-box}"],
];
const dressed = (html: string): string => WEARS.reduce((page, [was, now]) => page.replaceAll(was, now), html);

const SHUT = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>This door is shut</title>
<style>body{background:#0F1717;color:#F4F3F1;font-family:Inter,system-ui,sans-serif;display:grid;place-items:center;min-height:100dvh;margin:0}
main{background:#1A2424;border:1px solid #3A4D4D;border-radius:14px;padding:28px;width:min(340px,90vw);box-sizing:border-box}
h1{font-family:Fraunces,Georgia,serif;font-weight:500;font-size:20px;margin:0 0 6px}
p{color:#A8A59E;font-size:14px;line-height:1.5;margin:0}</style>
<main><h1>This door is shut</h1>
<p>If this is your house, open Haven on a computer. In the Fuse Box, choose Connected apps, and switch it on. Then try again from the app.</p></main>`;

export const connectDoor: OwnersDoor = {
	name: "haven-os",

	shut: () => new Response(dressed(SHUT), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }),

	open: async (env, db) => {
		const door = await loadDoor(db);
		if (!door.on) return null;
		const here = await roomsIn(db);
		const shared = SHAREABLE.filter((s) => door.rooms.includes(s.id) && here.has(s.row));
		const kindOf = (tool: string): ToolKind | null => shared.find((s) => Object.hasOwn(s.tools, tool))?.tools[tool] ?? (tool === MEMORIES_READ && door.topics.length ? "look" : null);

		return {
			turn: door.turn,
			page: (html) => {
				const says = [
					...(shared.length ? [`It can look at: ${listed(shared.map((s) => s.name))}. ${door.change ? "It can change things there too." : "It can't change anything."}`] : []),
					...(door.topics.length ? [`It can read memories about: ${listed(door.topics)}. It can't change them.`] : []),
				];
				if (!says.length) says.push("Nothing is shared with it yet. You choose what is in the Fuse Box, under Connected apps.");
				return dressed(html).replace("</p>\n", () => `</p>\n${says.map((s) => `<p>${s}</p>\n`).join("")}`);
			},
			password: async (request, typed) => {
				const wait = await waitFor(db, request, env.SESSION_SECRET);
				if (wait) return waitWords(wait);
				if (await checkHousePassword(env, db, typed)) {
					await rightOne(db, request, env.SESSION_SECRET);
					return null;
				}
				const nowWait = await wrongOne(db, request, env.SESSION_SECRET);
				return nowWait ? waitWords(nowWait) : "That's not the house password.";
			},
			tools: door.topics.length ? [memoriesTool(door.topics)] : [],
			offers: (tool) => {
				const kind = kindOf(tool);
				if (door.change || !kind) return kind;
				// Looking only: what can only change things isn't there, and what does both just looks.
				return kind === "change" ? null : "look";
			},
			refuses: (tool, input) => {
				if (door.change) return null;
				const kind = kindOf(tool);
				return kind === "look" || (kind === "both" && ONLY_LOOKS[tool]?.(input)) ? null : LOOK_ONLY;
			},
		};
	},
};
