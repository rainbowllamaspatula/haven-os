/**
 * The key for another AI service (brain/chat.ts). It's kept together with the
 * address it's for. Otherwise somebody in the Fuse Box could point the house at
 * a server of their own, and be handed the key.
 */
import { BrainTrouble } from "./brain/trouble";
import { getSecret } from "./secrets";

export const SERVICE_KEY = "BRAIN_API_KEY";

export const together = (base: string, key: string): string => JSON.stringify({ base, key });

/** The key for this address. Any other address gets nothing. */
export async function keyForAddress(env: Env, base: string): Promise<string> {
	const kept = JSON.parse(await getSecret(env, SERVICE_KEY)) as { base?: unknown; key?: unknown };
	if (kept.base !== base || typeof kept.key !== "string") throw new BrainTrouble("choice", "The key that's saved is for a different address. Paste the key again in the Fuse Box, under Identity.");
	return kept.key;
}
