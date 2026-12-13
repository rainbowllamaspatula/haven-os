/**
 * The Worker's copy of where the house is (shared/place.ts) and who lives in it.
 *
 * The profile is read before the first request is answered, then again in the
 * background once it's a minute old. So a timezone saved in the Fuse Box
 * reaches every copy of the Worker within a minute, and the requests between
 * don't wait for the database.
 *
 * If the very first read fails, nothing is guessed: whatever needs the house's
 * day says it couldn't get it, and the next request tries again.
 */
import { settle } from "../../shared/place";
import { NEUTRAL_PROFILE, loadIdentityProfile, resolveIdentityText, type IdentityProfile } from "./identity";

const FRESH_MS = 60_000;

let readAt: number | null = null;
let names: IdentityProfile = NEUTRAL_PROFILE;

/** The profile, as of now. Tests settle it for good with `at = Infinity`. */
export function settleHere(p: Partial<IdentityProfile>, at = Date.now()): void {
	settle(p);
	names = { ...NEUTRAL_PROFILE, ...p };
	readAt = at;
}

/**
 * A text with this house's names in it: {user}, {companion}, {house} and the
 * rest (identity.ts). For what a tool tells the companion after it has run, or
 * an error on screen. It asks nothing of the database: the names are the ones
 * read at the door.
 */
export const named = (text: string): string => resolveIdentityText(text, names);

/** What the house is called, or null if that hasn't been read yet. */
export const houseName = (): string | null => (readAt === null ? null : names.house_name);

const read = async (env: Env) => settleHere(await loadIdentityProfile(env));

/** Know where the house is before doing anything else. Never throws. */
export async function knowThePlace(env: Env, ctx?: Pick<ExecutionContext, "waitUntil">): Promise<void> {
	if (readAt !== null && Date.now() - readAt < FRESH_MS) return;
	const reading = read(env).catch((e) => console.error("reading where the house is failed:", e));
	// Something to go on already: carry on with it, and catch up behind.
	if (readAt !== null && ctx) ctx.waitUntil(reading);
	else await reading;
}
