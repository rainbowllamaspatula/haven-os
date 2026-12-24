/**
 * What a house says about its /mcp door when its owner runs it (this-house.ts,
 * OWNERS_DOOR; mcp-server.ts asks). A house without one keeps its door as it
 * always was: open to whoever has the key, with every room's tools.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RoomTool } from "./room-code";

/** What a tool does to the house. `both`: it depends what it's asked. */
export type ToolKind = "look" | "change" | "both";

/** The door, open, the way its owner has it set right now. */
export type OpenDoor = {
	/** Goes in every pass the door gives out. A new one ends every connection made before it. */
	turn: string;
	/** The page that asks for the password, in this house's own look, saying what's shared. */
	page: (html: string) => string;
	/** Checks the house password. Null when it's right; otherwise what to say. */
	password: (request: Request, typed: unknown) => Promise<string | null>;
	/** Tools that are only at this door, after the rooms' own. `offers` and `refuses` decide on them too. */
	tools: RoomTool[];
	/** Which kind of tool this is, or null if it isn't offered. */
	offers: (tool: string) => ToolKind | null;
	/** Why the tool can't do this, or null if it can. */
	refuses: (tool: string, input: Record<string, unknown>) => string | null;
};

export type OwnersDoor = {
	/** What the house calls itself to an app. */
	name: string;
	/** Null while the owner has the door shut. Throws if the house can't tell, and then nobody comes in. */
	open: (env: Env, supabase: SupabaseClient) => Promise<OpenDoor | null>;
	/** The page for someone who comes to a shut door. */
	shut: () => Response;
};
