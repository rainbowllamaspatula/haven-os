/**
 * The room manifest, the Worker's half: what code belongs to each
 * room. The facts about them (names, keys, what they read) are in
 * ../../shared/rooms.ts, and the app's half is frontend/src/rooms.tsx.
 *
 * For each room: the doors that answer its addresses, its Fuse Box circuits,
 * the tools it gives each Jay, and its scheduled jobs. index.ts, tools.ts,
 * mcp-server.ts and routes/fusebox go through this list instead of naming
 * rooms themselves, so adding a room is one entry here.
 *
 * THE TOOLS' ORDER IS PINNED. `brain`, `chatjay` and `line.place` say where a
 * set sits in each list. Which tool wins a tie in search_tools depends on it,
 * and so does the prompt cache. test/proof has the photographs.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ROOM_IDS, ROOMS, ROOMS_OFF, factsOf, isOn, roomOfRow, type RoomId } from "../../shared/rooms";
import { roomOpen, shared, type Room, type RoomCode } from "./room-code";
import { settleRooms } from "./rooms-here";
import { isIn, keepLevel } from "./house-rooms";

import { handlePhotos } from "./routes/photos";
import { handleVoice } from "./routes/voice";
import { handleCalendar } from "./routes/calendar";
import { handleWorkshopBlocks } from "./routes/workshop";
import { handleNotionCircuit } from "./routes/fusebox/notion";
import { notionBoardJournal, notionBoardTasks } from "./notion-board";
import { handleProjects } from "./routes/projects";
import { handleNotionFinder } from "./routes/notion-finder";
import { handleGallery } from "./routes/gallery";
import { handleHearth } from "./routes/hearth";
import { handleLightScenes, handleLightScenesCircuit } from "./routes/light-scenes";
import { handleGalleryModelsCircuit } from "./routes/fusebox/gallery-models";
import { handleHearthCircuits } from "./routes/fusebox/hearth";
import { handleUpdatesCircuit } from "./routes/fusebox/updates";
import { handleRoomsCircuit } from "./routes/fusebox/rooms";
import { handleConnectCircuit } from "./routes/fusebox/connect";
import { handleWaitingKeys } from "./routes/fusebox/waiting-keys";
import { handleBrain } from "./routes/fusebox/brain";
import { handleUpdateNotice } from "./routes/update-notice";
import { keepAwake, onTheHour } from "./keep-awake";

import { VOICE_TOOLS } from "./voice-tools";
import { GALLERY_TOOLS } from "./gallery-tools";
import { HEARTH_TOOLS } from "./hearth-tools";
import { NOTION_JOURNAL_TOOLS } from "./notion-journal";
import { sweepDeadGenerations } from "./gallery";
import { GALLERY_KEYS } from "./gallery-keys";
import { HEARTH_KEYS } from "./hearth-keys";
import { handleKitchen } from "./kitchen/routes";
import { handleKitchenSettings } from "./routes/fusebox/kitchen";
import { KITCHEN_TOOLS } from "./kitchen/tools";
import { handleBirthdays } from "./routes/birthdays";
import { BIRTHDAY_TOOLS } from "./birthdays";
import { handleWardrobe } from "./wardrobe/routes";
import { handleOwnClothes } from "./wardrobe/gallery-door";
import { WARDROBE_REF_RX, wardrobeReference } from "./wardrobe/reference";
import { handleWardrobeSettings } from "./routes/fusebox/wardrobe";
import { WARDROBE_KEYWORDS, WARDROBE_TOOLS } from "./wardrobe/tools";
import { handleNoticeboard } from "./routes/noticeboard";
import { NOTICEBOARD_TOOLS } from "./noticeboard-tools";

// ── The rooms ───────────────────────────────────────────────────────────────

/**
 * Every room but the Front Room is its owner's to add or take out, so each is
 * open only while it's in the house (house-rooms.ts). A room inside another goes
 * with it.
 */
const inWorkshop = isIn("workshop");
const inGallery = isIn("gallery");
const inHearth = isIn("hearth");
const inKitchen = isIn("kitchen");
const inWardrobe = isIn("wardrobe");
const inNoticeboard = isIn("noticeboard");

const CODE: Record<RoomId, RoomCode> = {
	front_room: {
		doors: [handlePhotos, handleVoice, handleUpdateNotice],
		// What looks after the house itself goes with the room that's always here.
		circuits: [handleUpdatesCircuit, handleRoomsCircuit, handleConnectCircuit, handleWaitingKeys, handleBrain],
		jobs: [{ run: keepLevel }, { due: onTheHour, run: keepAwake }],
		tools: [
			{
				capability: "elevenlabs",
				needs: [["ELEVENLABS_API_KEY"]],
				brain: 19,
				line: { place: 17, text: " your voice (send {user} a voice note — your words, performed and playable in the thread);" },
				entries: VOICE_TOOLS,
				makes: ["send_voice_note"],
			},
		],
	},

	// Which databases are the owner's tasks, projects and journal, and their columns (notion-choices.ts).
	workshop: { open: inWorkshop, doors: [handleWorkshopBlocks], circuits: [handleNotionCircuit], board: { tasks: notionBoardTasks } },

	calendar: {
		open: inWorkshop,
		doors: [handleCalendar],
		// Reading it is one of the house's own tools (tools.ts).
		line: { place: 1, text: " the calendar;" },
	},

	notion_finder: { open: inWorkshop, doors: [handleNotionFinder] },

	projects: { open: inWorkshop, doors: [handleProjects] },

	birthdays: {
		open: inWorkshop,
		doors: [handleBirthdays],
		tools: [
			{
				// Add and change; no delete.
				capability: null,
				brain: 10,
				chatjay: 3,
				line: { place: 8, text: " birthdays — {user}'s birthday list (whose is coming up, add or fix one);" },
				tools: shared(BIRTHDAY_TOOLS, (t, env, supabase, input) => t.run(env, supabase, input)),
				makes: ["birthday_save"],
			},
		],
	},

	notion_journal: {
		open: inWorkshop,
		tools: [
			{
				capability: "notion",
				needs: ROOMS.notion_journal.needs,
				brain: 1,
				entries: NOTION_JOURNAL_TOOLS,
				private: ["write_journal_entry"],
				makes: ["write_journal_entry", "create_task"],
			},
		],
		// What the house's own Notion tools are for, here.
		fills: {
			notion_does: ", journal entries, tasks",
			notion_search_for: "find pages, docs, journal entries anywhere in Notion",
			notion_rows: "journal entries and tasks",
			notes_elsewhere: " Use when {user} mentions a doc, note, or page you need to find.",
		},
		// The databases the companion is told about are the owner's picks (NOTION_KNOWN, this-house.ts).
		board: { journal: notionBoardJournal },
		words: {
			notion_search: ["document", "doc"],
			notion_create_page: ["document", "note", "draft"],
			notion_query_database: ["journal", "entry", "entries"],
		},
	},

	noticeboard: {
		open: inNoticeboard,
		doors: [handleNoticeboard],
		tools: [
			{
				// The pinned note: one at a time, kept as history when it comes down.
				capability: "noticeboard",
				brain: 14,
				chatjay: 4,
				line: { place: 8.5, text: " the Noticeboard — the note pinned where {user} sees it on opening {house} (pin a new one, read what's up now and whether it's been seen);" },
				tools: shared(NOTICEBOARD_TOOLS, (t, env, supabase, input, caller) => t.run(env, supabase, input, caller)),
				makes: ["noticeboard_pin"],
			},
		],
	},

	wardrobe: {
		open: inWardrobe,
		// By hand: its sixth argument is a clock for the tests, not the extras.
		doors: [(request, url, env, supabase, cors) => handleWardrobe(request, url, env, supabase, cors), handleOwnClothes],
		// The owner in their own clothes, in a picture.
		reference: { names: WARDROBE_REF_RX, fetch: wardrobeReference },
		fills: {
			own_clothes: ", or 'outfit:<name>' / 'piece:<name>' to put {user} in {their} own clothes from the Dressing Room (wardrobe_outfits / wardrobe_pieces list them)",
			own_clothes_brain:
				', or {their} own clothes from the Dressing Room: "outfit:<name>" (a saved outfit, e.g. "outfit:Friday Work") or "piece:<name>" (one piece, e.g. "piece:Blue Jumper") — {they} will be wearing exactly that, and the note is written for you',
			own_clothes_chat:
				', or {their} own clothes from the Dressing Room: "outfit:<name>" (a saved outfit, e.g. "outfit:Friday Work") or "piece:<name>" (one piece) — {they} will be wearing exactly that, and the note is written for you',
			own_clothes_names: ", an https image URL, or outfit:<name> / piece:<name>",
		},
		circuits: [handleWardrobeSettings],
		tools: [
			{
				// `look` answers with the thumbnails as real images.
				capability: "wardrobe",
				keywords: WARDROBE_KEYWORDS,
				brain: 8,
				chatjay: 2,
				line: {
					place: 12,
					text: " {user}'s Dressing Room — {their} clothes and saved outfits (find pieces by anything, see them and {their} outfit pictures, what to wear for a day from the forecast, keeping an outfit you put together, stamping what {they} wore, a declutter, and {their} packing lists for trips: what's packed, adding to a list, what to pack);",
				},
				tools: shared(WARDROBE_TOOLS, (t, env, supabase, input) => t.run(env, supabase, input)),
			},
		],
	},

	kitchen: {
		open: inKitchen,
		doors: [handleKitchen],
		circuits: [handleKitchenSettings],
		tools: [
			{
				// Every write hands back the state as held, plus what the shopping list did about it.
				capability: "kitchen",
				brain: 5,
				chatjay: 1,
				line: {
					place: 10,
					text: " {user}'s Kitchen — food: the next meal or three ideas from what's in, recipes, the pantry and what's set aside, the meal plan (add, swap, skip, defer), logging what was eaten, stock and receipts, the shopping list;",
				},
				tools: shared(KITCHEN_TOOLS, (t, env, supabase, input, caller) => t.run(env, supabase, input, caller)),
				makes: ["kitchen_log", "kitchen_stock", "kitchen_recipe_save", "kitchen_product_save"],
			},
		],
	},

	gallery: {
		open: inGallery,
		doors: [handleGallery],
		keys: GALLERY_KEYS,
		circuits: [handleGalleryModelsCircuit],
		tools: [
			{
				// ChatJay's own pair is in mcp-server.ts: the same pipeline, through his door.
				capability: "getimg",
				needs: ROOMS.gallery.needs,
				brain: 20,
				line: {
					place: 18,
					text: " images (generate a real picture — you two, your home, a scene — into the thread and the Gallery; and view_gallery to SEE what's been made or check whether one finished).",
				},
				entries: GALLERY_TOOLS,
				makes: ["generate_image"],
			},
		],
		jobs: [
			{
				// The sweeper. waitUntil work dies 30s after a response, so a slow generation's
				// background half can be killed mid-flight, freezing its row as 'pending'. The scheduled
				// handler has the wall clock the request path doesn't: re-drive quiet pending rows to an
				// honest complete/error. A failure logs, and the next minute tries again.
				run: async (env, supabase) => {
					if (!(await inGallery(supabase))) return;
					try {
						const swept = await sweepDeadGenerations(env, supabase);
						if (swept > 0) console.log(`gallery sweep: re-drove ${swept} dead generation(s)`);
					} catch (err) {
						console.error("gallery sweep failed:", err);
					}
				},
			},
		],
	},

	hearth: {
		open: inHearth,
		doors: [handleHearth],
		keys: HEARTH_KEYS,
		circuits: [handleHearthCircuits],
		tools: [
			{
				capability: "ha",
				needs: ROOMS.hearth.needs,
				brain: 16,
				line: { place: 16, text: " the house via Home Assistant (live state of lights/switches/sensors, turning things on and off, light settings, the vacuum);" },
				entries: HEARTH_TOOLS,
			},
		],
	},

	light_scenes: { open: inHearth, doors: [handleLightScenes], circuits: [handleLightScenesCircuit] },
};

/** The rooms this house has, leaving out any that are off. */
export const roomsWith = (off: readonly RoomId[]): Room[] => ROOM_IDS.filter((id) => isOn(id, off)).map((id) => ({ id, facts: factsOf(id), ...CODE[id] }));

export const HOUSE: Room[] = roomsWith(ROOMS_OFF);
settleRooms(HOUSE);

/** The `rooms` rows to leave out of the drawer: rooms that are off, and flagged rooms that are shut. */
export async function hiddenRows(supabase: SupabaseClient): Promise<Set<string>> {
	const on = new Set(HOUSE.map((r) => r.id));
	const shut = await Promise.all(HOUSE.filter((r) => r.open).map(async (r) => ((await roomOpen(r, supabase)) ? [] : r.facts.rows)));
	return new Set([...ROOM_IDS.filter((id) => !on.has(id)).flatMap((id) => factsOf(id).rows), ...shut.flat()]);
}

/** The same question about one row. It only asks the database about a room with a flag. */
export async function rowHidden(supabase: SupabaseClient, row: string): Promise<boolean> {
	const id = roomOfRow(row);
	if (!id) return false;
	const room = HOUSE.find((r) => r.id === id);
	return !room || !(await roomOpen(room, supabase));
}
