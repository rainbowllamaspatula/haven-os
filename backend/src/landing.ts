/**
 * Where the house opens: the room she lands on.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const LANDING_KEY = "landing_room";
export const DEFAULT_LANDING = "noticeboard";
export const FALLBACK_LANDING = "front_room";

/**
 * The landing room, checked against the live rooms. No row means the
 * default; a row naming a room that isn't live (or a read that fails) means
 * the Front Room — she never opens onto a blank screen.
 */
export async function landingRoom(supabase: SupabaseClient, liveRooms: string[]): Promise<string> {
	const { data, error } = await supabase.from("preferences").select("value").eq("key", LANDING_KEY).maybeSingle();
	if (error) {
		console.error("landing_room read failed:", error.message);
		return FALLBACK_LANDING;
	}
	const want = typeof data?.value === "string" ? data.value : DEFAULT_LANDING;
	return liveRooms.includes(want) ? want : FALLBACK_LANDING;
}
