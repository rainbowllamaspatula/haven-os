/**
 * The room manifest: every room in this house, written down once.
 *
 * This is the facts, with no code in it, so the Worker and the app can both
 * read it (what can be said about a room is in room-facts.ts):
 *
 *   - backend/src/rooms.ts gives each room its door, its tools, its Fuse Box
 *     circuit and its scheduled jobs
 *   - frontend/src/rooms.tsx gives each room its screen, and workshop.tsx the
 *     Workshop its tools
 *
 * Both are checked against this list by the compiler: a room added here and
 * not there, or the other way round, won't build.
 *
 * What it doesn't say is where a room sits. The `rooms` table still decides
 * the drawer's order and which rooms are live.
 */

import type { RoomFacts } from "./room-facts";

export type { Needs, RoomFacts } from "./room-facts";

const NOTION = [["NOTION_TOKEN"]] as const;

export const ROOMS = {
	front_room: {
		name: "The Front Room",
		rows: ["front_room"],
	},
	// Today at a glance: the house opens on it when it's here. Its tasks come from the Workshop's
	// Notion choices, its journal from the Notion journal; with either missing, that card goes.
	noticeboard: {
		name: "The Noticeboard",
		rows: ["noticeboard"],
		reads: ["kitchen", "workshop", "notion_journal"],
	},

	// ── The Workshop, and the tools inside it ─────────────────────────────────
	workshop: {
		name: "The Workshop",
		rows: ["workshop"],
	},
	calendar: {
		name: "The calendar",
		rows: [],
		inside: "workshop",
	},
	// These three live in Notion, where the house's owner already keeps them.
	notion_finder: {
		name: "The Notion finder",
		rows: [],
		inside: "workshop",
		needs: NOTION,
	},
	// The house's own, in its database: a list in the Workshop, no Notion needed.
	birthdays: {
		name: "Birthdays",
		rows: [],
		inside: "workshop",
	},
	projects: {
		name: "Projects",
		rows: [],
		inside: "workshop",
		needs: NOTION,
	},
	notion_journal: {
		name: "The journal and the task list in Notion",
		rows: [],
		inside: "workshop",
		needs: NOTION,
	},

	wardrobe: {
		name: "The Dressing Room",
		rows: ["wardrobe"],
		reads: ["calendar", "gallery"],
		circuits: ["wardrobe"],
		// Without a background remover: its pictures are kept as taken.
	},
	kitchen: {
		name: "The Kitchen",
		rows: ["kitchen"],
		circuits: ["kitchen"],
	},
	gallery: {
		name: "The Gallery",
		rows: ["gallery"],
		needs: [["GETIMG_API_KEY"]],
		ready: "getimg",
	},
	// Before the Hearth: it takes its scenes out of the registry before that's saved.
	light_scenes: {
		name: "Light scenes",
		rows: [],
		inside: "hearth",
		needs: [["HA_MCP_URL", "HA_TOKEN"]],
	},
	hearth: {
		name: "The Hearth",
		rows: ["hearth"],
		needs: [["HA_MCP_URL", "HA_TOKEN"]],
		ready: "ha",
		circuits: ["hearth", "hearthhouse"],
	},
} as const satisfies Record<string, RoomFacts>;

export type RoomId = keyof typeof ROOMS;

/** Every room, in the order above. */
export const ROOM_IDS = Object.keys(ROOMS) as RoomId[];

export const factsOf = (id: RoomId): RoomFacts => ROOMS[id];

/**
 * The rooms this house has switched off. A room named here
 * is gone everywhere at once: no screen, no row in the drawer, no routes, no
 * tools, no circuit and no scheduled jobs.
 */
export const ROOMS_OFF: readonly RoomId[] = [];

/** Is this room part of the house? A tool inside a room goes with its room. */
export function isOn(id: RoomId, off: readonly RoomId[] = ROOMS_OFF): boolean {
	const inside = factsOf(id).inside as RoomId | undefined;
	return !off.includes(id) && (!inside || isOn(inside, off));
}

/** The room a `rooms` row belongs to, or null for a row with no code behind it yet. */
export const roomOfRow = (row: string): RoomId | null => ROOM_IDS.find((id) => factsOf(id).rows.includes(row)) ?? null;
