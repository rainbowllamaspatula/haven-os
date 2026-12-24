/**
 * What's true of this one house and no other: its own devices, by their Home
 * Assistant ids, and the services only it uses. Nothing to say here yet. Each
 * list can stay empty; home/hearth-house.ts and http.ts carry on without them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { houseKeys } from "./house-keys";
import { loadChoices } from "./notion-choices";
import { inFolder, type WardrobeBucket } from "./wardrobe/bucket";

/** Setting a new house up (index.ts), step by step. Fetched when it's needed: it uses the rooms, and they use this file. */
export const movingIn = async (request: Request, url: URL, env: Env, supabase: SupabaseClient): Promise<Response | null> =>
	(await import("./moving-in")).movingIn(request, url, env, supabase);

/** Scenes and scripts that start hidden as quick-action chips, each with its reason. */
export const HIDDEN_ACTIONS: Record<string, string> = {};

/** Default chip names where Home Assistant's name isn't the one you'd use. */
export const ACTION_NICKNAMES: Record<string, string> = {};

/** Whether the owner can choose who does the thinking (brain/choice.ts). Until they do, it's Anthropic. */
export const OTHER_BRAINS = true as boolean;

/** The key for a service that's neither Anthropic nor OpenRouter (brain/chat.ts). */
export { keyForAddress as otherBrainKey } from "./service-key";

/** How many things go on a Home Assistant shopping list in one go (kitchen/tools.ts). Each is a call of its own, and Cloudflare's free plan stops a message at 50 of them. */
export const LIST_AT_ONCE = 6 as number;

/** The button on the page Claude connects through. */
export const LET_IN = "Open the door";

/** The /mcp door, as its owner has it set in the Fuse Box. */
export { connectDoor as OWNERS_DOOR } from "./connect-door";

/** The plugs the Hearth may toggle. Everything else in switch.* is read only. */
export const TAP_PLUGS: ReadonlySet<string> = new Set([]);

/** How long to wait on services only this house uses, in ms (http.ts has the rest). */
export const OWN_TIMEOUTS: Record<string, number> = {};

/** Whether the house counts wrong passwords itself (wrong-passwords.ts). Yes: nothing else does it for a Haven house. */
export const LIMIT_WRONG_PASSWORDS = true;

/**
 * The Notion databases the companion is told about (tools.ts): the owner's
 * picks on the Fuse Box's Notion page, by name and id, so it can query them
 * directly. None picked: nothing said.
 */
export const NOTION_KNOWN = async (_env: Env, supabase: SupabaseClient): Promise<string> => {
	const c = await loadChoices(supabase);
	const said = [
		...c.tasks.map((s) => `Tasks, "${s.title}": ${s.id}`),
		...c.projects.map((s) => `Projects, "${s.title}": ${s.id}`),
		...c.journal.map((s) => `{companion}'s Journal, "${s.title}": ${s.id} (query this directly for recent entries, e.g. by date, instead of searching)`),
	];
	return said.length ? ` Known data sources — ${said.join("; ")}.` : "";
};

/**
 * Where the Dressing Room keeps its pictures (wardrobe/bucket.ts): a folder of
 * the Gallery's bucket, which every Haven has, so adding the room needs no new
 * bucket and an update can bring it to a house that exists.
 */
export const wardrobePhotos = (env: { GALLERY: R2Bucket }): WardrobeBucket => inFolder(env.GALLERY, "wardrobe");

/** Places this house's trips go to, as extra search words for its packing lists. None to start. */
export const TRIP_PLACES: readonly string[] = [];

/**
 * The owner in tool text: {they}, {them}, {their}, {theirs}, {themself} (and
 * capitalised). This house uses the owner's name, the way the Fuse Box's words
 * do (frontend this-house.ts, inWords): no pronoun is assumed for anyone.
 */
export const OWNER_WORDS = (user: string) => {
	const name = user || "the owner";
	const own = `${name}'s`;
	const Name = name.charAt(0).toUpperCase() + name.slice(1);
	const Own = own.charAt(0).toUpperCase() + own.slice(1);
	return { they: name, They: Name, them: name, Them: Name, their: own, Their: Own, theirs: own, Theirs: Own, themself: name };
};

/** Where a new key goes (fusebox-keys.ts): scrambled, in the house's own database. */
export const OWN_KEYS = houseKeys;

/** The login page in this house's own look (index.ts). */
export { frontDoor } from "./front-door";

/** The settings a request works with (index.ts): with the database the wizard made put in, and what the house says before there is one. */
export { homeEnv } from "./house-database";
export { firstDay } from "./first-day";

/** Each minute before it has a database (index.ts): nothing but tidying up after a Connect that was left halfway. */
export { whileWaiting } from "./supabase-connect";

/** What a key is for, where this house says it differently from fusebox-keys.ts: either of these can do the thinking (Identity says which). */
export const KEY_USES: Record<string, string> = {
	ANTHROPIC_API_KEY: "thinking, if you chose Anthropic under Identity",
	OPENROUTER_API_KEY: "memories, and thinking if you chose OpenRouter under Identity",
};
