/**
 * Each room's part of the database (supabase/rooms), carried in the Worker, so
 * the house can put one in itself.
 */
import CORE from "../../supabase/rooms/core.sql";
import WORKSHOP from "../../supabase/rooms/workshop.sql";
import HEARTH from "../../supabase/rooms/hearth.sql";
import GALLERY from "../../supabase/rooms/gallery.sql";
import KITCHEN from "../../supabase/rooms/kitchen.sql";
import BIRTHDAYS from "../../supabase/rooms/birthdays.sql";
import WARDROBE from "../../supabase/rooms/wardrobe.sql";
import NOTICEBOARD from "../../supabase/rooms/noticeboard.sql";

export type RoomFile = { room: string; version: number; needs: string[]; sql: string };

/** A file says at its top which room it is, its version, and what has to be there first. */
export function roomFile(text: string): RoomFile {
	const says = (what: string) => text.match(new RegExp(`^-- ${what}: (.+?)\\r?$`, "m"))?.[1].trim();
	const room = says("room");
	const version = Number(says("version"));
	if (!room || !/^[a-z_]+$/.test(room) || !Number.isInteger(version) || version < 1) throw new Error("That isn't a room's file.");
	return { room, version, needs: (says("needs") ?? "").split(",").map((n) => n.trim()).filter(Boolean), sql: text };
}

/** In the order they go in: the house itself, then its rooms. */
export const FILES: RoomFile[] = [CORE, WORKSHOP, HEARTH, GALLERY, KITCHEN, BIRTHDAYS, WARDROBE, NOTICEBOARD].map(roomFile);
