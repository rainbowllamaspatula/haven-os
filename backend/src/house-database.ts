/**
 * Where the house's database is, and the key to it, for a house that had neither
 * when it was deployed: its setup wizard made the database afterwards.
 *
 * A Worker can't write its own secrets, so they're kept in a bucket it has
 * anyway. The address is in plain sight; the key is scrambled the way the other
 * keys are (house-keys.ts), so a look round Cloudflare doesn't open the house. A
 * house that was given both at Deploy uses those, and never looks here.
 */
import { forOneRequest, seal, unseal } from "./house-keys";

const AT = "house/database.json";
const LOCK = "SUPABASE_SERVICE_ROLE_KEY";
const REF = /^[a-z]{20}$/;

export type HouseDatabase =
	/** Nothing yet: the wizard has it to make. */
	| { is: "none" }
	/** Supabase has been asked for it, and it isn't finished. */
	| { is: "made"; ref: string }
	/** It's there, and SESSION_SECRET isn't the one its key was closed with. */
	| { is: "shut"; ref: string }
	| { is: "ready"; ref: string; key: string };

export const addressOf = (ref: string): string => `https://${ref}.supabase.co`;

export async function whereItIs(env: Env): Promise<HouseDatabase> {
	const found = await env.VOICE_NOTES.get(AT);
	if (!found) return { is: "none" };
	const v = (await found.json().catch(() => null)) as { ref?: unknown; key?: unknown } | null;
	// Something's there and can't be read. Never "none": that would offer a lived-in house a new database.
	if (typeof v?.ref !== "string" || !REF.test(v.ref)) throw new Error("The house's note of where its database is can't be read.");
	if (!v.key) return { is: "made", ref: v.ref };
	const key = await unseal(env.SESSION_SECRET, LOCK, v.key);
	return key ? { is: "ready", ref: v.ref, key } : { is: "shut", ref: v.ref };
}

const put = (env: Env, v: unknown) => env.VOICE_NOTES.put(AT, JSON.stringify(v), { httpMetadata: { contentType: "application/json" } });

/** Written down the moment it's asked for, so a wizard closed halfway doesn't make a second one. */
export async function noteMade(env: Env, ref: string): Promise<void> {
	if (!REF.test(ref)) throw new Error("That isn't a Supabase project's id.");
	await put(env, { ref });
}

export async function noteReady(env: Env, ref: string, key: string): Promise<void> {
	if (!REF.test(ref)) throw new Error("That isn't a Supabase project's id.");
	await put(env, { ref, key: await seal(env.SESSION_SECRET, LOCK, key) });
}

/** Only ever for one that was asked for and never finished. */
export async function forgetMade(env: Env): Promise<void> {
	if ((await whereItIs(env)).is === "made") await env.VOICE_NOTES.delete(AT);
}

/** Given at Deploy, and not the example that's in the box. */
export const hasDatabase = (env: Env): boolean => !!env.SUPABASE_URL && !!env.SUPABASE_SERVICE_ROLE_KEY && !env.SUPABASE_URL.includes("YOUR-PROJECT-REF");

// Every request asks, and the answer only changes when the wizard changes it or the house is
// deployed again. "Not yet" is never remembered: the next request may be the one after.
const FRESH_MS = 5 * 60_000;
let known: { with: string; at: number; ref: string; key: string } | null = null;

const withDatabase = (env: Env, url: string, key: string): Env => ({ ...env, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key }) as Env;

/** The house's settings for one request, with its database put in if it's one that was made later. */
export async function homeEnv(given: Env): Promise<Env> {
	const env = forOneRequest(given);
	if (hasDatabase(env) || env.ENVIRONMENT !== "production" || !env.SESSION_SECRET) return env;
	if (!known || known.with !== env.SESSION_SECRET || Date.now() - known.at > FRESH_MS) {
		const now = await whereItIs(env);
		if (now.is !== "ready") return withDatabase(env, "", "");
		known = { with: env.SESSION_SECRET, at: Date.now(), ref: now.ref, key: now.key };
	}
	return withDatabase(env, addressOf(known.ref), known.key);
}

/** For tests: as if this Worker had just started. */
export const forgetKnown = (): void => {
	known = null;
};
