/** Whether it's the owner setting a new house up. On its own, so what comes before setup can ask too. */
import { passwordMatches } from "./auth";

/**
 * Only the person who deployed the house can set it up (Wave 7b, Elle's pick):
 * they pasted the session secret into Cloudflare when they pressed Deploy, and
 * the wizard asks for it once more. Someone who only knows the address hasn't got it.
 */
export function isOwner(env: Env, given: unknown): boolean {
	return typeof given === "string" && !!env.SESSION_SECRET && passwordMatches(given.trim(), env.SESSION_SECRET);
}
export const NOT_OWNER = "That isn't this house's session secret. It's the long string you made up and pasted into Cloudflare as SESSION_SECRET when you pressed Deploy.";
