/**
 * Why the house couldn't think, in words for its owner. The Front Room shows
 * them as they are. Used for any service but Anthropic, whose own words go
 * through as they always have.
 */
import { named } from "../house-place";

export type TroubleKind = "choice" | "key" | "credit" | "gone" | "private" | "busy" | "refused";

export class BrainTrouble extends Error {
	constructor(
		readonly kind: TroubleKind,
		message: string,
		/** The status it was refused with, when there was one. */
		readonly status?: number,
	) {
		super(message);
		this.name = "BrainTrouble";
	}
}

const WORDS: Record<Exclude<TroubleKind, "choice" | "refused">, string> = {
	key: "OpenRouter didn't accept the key. Make a new one, and paste it in the Fuse Box, under Keys.",
	credit: "There isn't enough OpenRouter credit for {companion} to answer. Add some, or raise the key's limit, on OpenRouter's website.",
	gone: "This model has gone from OpenRouter. Choose another in the Fuse Box, under Identity.",
	private: "Nobody on OpenRouter runs this model without keeping the messages, so {house} won't use it. Choose another in the Fuse Box, under Identity.",
	busy: "OpenRouter is busy, or went quiet. Try again in a minute.",
};

/** What OpenRouter's answer means. `body` is what it said, in whichever shape it said it. */
export function openRouterTrouble(status: number, body: string): BrainTrouble {
	const kind = kindOf(status, body);
	if (kind === "refused") return new BrainTrouble(kind, `OpenRouter couldn't answer (${status}). ${short(body)}`, status);
	return new BrainTrouble(kind, named(WORDS[kind]), status);
}

function kindOf(status: number, body: string): Exclude<TroubleKind, "choice"> {
	if (status === 401 || /"authentication/.test(body)) return "key";
	// The account's empty, or the key has reached its own limit. Their pages give both 402 and 403 for that.
	if (status === 402 || /payment_required|billing_error|insufficient credits|openrouter_key_limit|key limit exceeded/i.test(body)) return "credit";
	if (/data policy|data_collection|privacy/i.test(body)) return "private";
	if (status === 404 || /not a valid model|model not found/i.test(body)) return "gone";
	if ([408, 429, 502, 503, 504, 529].includes(status) || /overloaded|rate_limit|provider_unavailable/.test(body)) return "busy";
	return "refused";
}

/** The sentence inside an error, if there is one. */
function short(body: string): string {
	try {
		const said = (JSON.parse(body) as { error?: { message?: unknown } }).error?.message;
		if (typeof said === "string") return said.slice(0, 200);
	} catch {
		// Not JSON: as it came.
	}
	return body.slice(0, 200);
}

/** It said nothing for too long, though the line was open. */
export const wentQuiet = (): BrainTrouble => new BrainTrouble("busy", named(WORDS.busy));
