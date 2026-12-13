/**
 * The rooms this house has, for a room that wants something another one offers.
 *
 * rooms.ts imports every room, so a room can't import rooms.ts back: whichever
 * loaded first would find the other half made. rooms.ts puts the list here once
 * it's built, and a room asks for it when it's answering, never as it loads.
 */
import type { Room } from "./room-code";

let here: Room[] = [];

export const settleRooms = (rooms: Room[]): void => {
	here = rooms;
};

export const roomsHere = (): Room[] => here;
