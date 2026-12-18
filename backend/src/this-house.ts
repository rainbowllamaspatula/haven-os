/**
 * What's true of this one house and no other: its own devices, by their Home
 * Assistant ids, and the services only it uses. Nothing to say here yet. Each
 * list can stay empty; home/hearth-house.ts and http.ts carry on without them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE_ROOMS } from "../../shared/house-rooms";
import { addRoom, catchUp } from "./house-rooms";

/** What else has to happen before a new house opens its door: the rooms its owner picked go in. */
export async function moveIn(supabase: SupabaseClient, rooms: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		await catchUp(supabase);
		for (const { id } of HOUSE_ROOMS) if (rooms.includes(id)) await addRoom(supabase, id);
		return { ok: true };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

/** Scenes and scripts that start hidden as quick-action chips, each with its reason. */
export const HIDDEN_ACTIONS: Record<string, string> = {};

/** Default chip names where Home Assistant's name isn't the one you'd use. */
export const ACTION_NICKNAMES: Record<string, string> = {};

/** The button on the page Claude connects through. */
export const LET_IN = "Open the door";

/** The plugs the Hearth may toggle. Everything else in switch.* is read only. */
export const TAP_PLUGS: ReadonlySet<string> = new Set([]);

/** How long to wait on services only this house uses, in ms (http.ts has the rest). */
export const OWN_TIMEOUTS: Record<string, number> = {};

/** Whether the house counts wrong passwords itself (wrong-passwords.ts). Yes: nothing else does it for a Haven house. */
export const LIMIT_WRONG_PASSWORDS = true;
