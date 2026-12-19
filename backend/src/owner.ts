/** Whether it's the owner setting a new house up. On its own, so what comes before setup can ask too. */
import { passwordMatches } from "./auth";

/**
 * Only the person who deployed the house can set it up (Wave 7b, Elle's pick):
 * they pasted the session secret into Cloudflare when they pressed Deploy, and
 * the wizard asks for it once more. Someone who only knows the address hasn't got it.
 */
export function isOwner(env: Env, given: unknown): boolean {
	return !tooEasy(env) && typeof given === "string" && !!env.SESSION_SECRET && passwordMatches(given.trim(), env.SESSION_SECRET);
}
/** The example from the Deploy screen (.env.example), which anybody can read, or one short enough to guess. */
const tooEasy = (env: Env): boolean => !env.SESSION_SECRET || env.SESSION_SECRET.trim().length < 16 || /paste_a_long/.test(env.SESSION_SECRET);

/** Why not, in words for whoever's asking. */
export const notOwner = (env: Env): string =>
	tooEasy(env)
		? "This house's session secret is still the example, or it's too short to keep anybody out. In Cloudflare, open your house, then Settings, then Variables and secrets. Change SESSION_SECRET to a long one you've made up, 30 characters or more, and press Deploy. Then come back here and paste it."
		: NOT_OWNER;
const NOT_OWNER = "That isn't this house's session secret. It's the long string you made up and pasted into Cloudflare as SESSION_SECRET when you pressed Deploy.";

// ── Remembered for a while ──────────────────────────────────────────────────
// Setting up can mean going to another site and back, and a page that's been left has
// forgotten what was typed in it. So the browser that gave the secret is known for the
// rest of the day. It opens the setup pages and nothing else, and they close for good
// when the house is set up.

const PASS = "haven_owner";
const HOURS = 12;

async function sign(env: Env, until: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	// Named for what it is, so it can never pass for a session (auth.ts) or the Fuse Box's (fusebox.ts).
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`setup-owner.${until}`));
	return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The Set-Cookie for a browser that's just given the secret. */
export async function ownerPass(env: Env): Promise<string> {
	const until = String(Date.now() + HOURS * 3_600_000);
	return `${PASS}=${until}.${await sign(env, until)}; HttpOnly; Secure; SameSite=Strict; Path=/api/setup; Max-Age=${HOURS * 3600}`;
}

/** The owner by the secret they've just given, or by the one they gave earlier today. */
export async function isOwnerHere(request: Request, env: Env, given?: unknown): Promise<boolean> {
	if (isOwner(env, given)) return true;
	if (tooEasy(env)) return false;
	const [until, sig] = (new RegExp(`(?:^|;\\s*)${PASS}=([\\d]+\\.[0-9a-f]+)`).exec(request.headers.get("Cookie") ?? "")?.[1] ?? "").split(".");
	return Number(until) > Date.now() && passwordMatches(sig, await sign(env, until));
}
