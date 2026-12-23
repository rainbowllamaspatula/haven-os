/**
 * Why the house couldn't think, in words for its owner. The Front Room shows
 * them as they are. Used for any service but Anthropic, whose own words go
 * through as they always have.
 */
import { named } from "../house-place";

export type TroubleKind = "choice" | "key" | "credit" | "gone" | "private" | "address" | "busy" | "refused";
type Kind = Exclude<TroubleKind, "choice">;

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

type Worded = Exclude<Kind, "refused">;

// {service} is who was asked, by the name the owner knows them by.
const WORDS: Record<Worded, string> = {
	key: "{service} didn't accept the key. Make a new one, and paste it in the Fuse Box, under Identity.",
	credit: "There isn't enough credit at {service} for {companion} to answer. Add some on its website.",
	gone: "{service} doesn't have this model, or it has gone. Choose another in the Fuse Box, under Identity.",
	private: "Nobody at {service} runs this model without keeping the messages, so {house} won't use it. Choose another in the Fuse Box, under Identity.",
	address: "Nothing at {service}'s address answers like an AI service. Check the address in the Fuse Box, under Identity.",
	busy: "{service} is busy, or went quiet. Try again in a minute.",
};
const AT_OPENROUTER: Partial<Record<Worded, string>> = {
	key: "OpenRouter didn't accept the key. Make a new one, and paste it in the Fuse Box, under Keys.",
	credit: "There isn't enough OpenRouter credit for {companion} to answer. Add some, or raise the key's limit, on OpenRouter's website.",
	gone: "This model has gone from OpenRouter. Choose another in the Fuse Box, under Identity.",
	private: "Nobody on OpenRouter runs this model without keeping the messages, so {house} won't use it. Choose another in the Fuse Box, under Identity.",
};

const OPENROUTER = "OpenRouter";
const say = (kind: Worded, service: string): string => named((service === OPENROUTER ? AT_OPENROUTER[kind] : undefined) ?? WORDS[kind]).replaceAll("{service}", () => service);
const trouble = (service: string, kind: Kind, status: number, body: string): BrainTrouble =>
	new BrainTrouble(kind, kind === "refused" ? `${service} couldn't answer (${status}). ${short(body)}` : say(kind, service), status);

/** What OpenRouter's answer means. `body` is what it said, in whichever shape it said it. */
export const openRouterTrouble = (status: number, body: string): BrainTrouble => trouble(OPENROUTER, openRouterKind(status, body), status, body);

/** What any other service's answer means. Each words it its own way, so what isn't certain is passed on as it was said. */
export const serviceTrouble = (service: string, status: number, body: string): BrainTrouble => trouble(service, serviceKind(status, body), status, body);

/** It said nothing for too long, though the line was open. */
export const wentQuiet = (service: string = OPENROUTER): BrainTrouble => new BrainTrouble("busy", say("busy", service));

/** Nothing like an AI service answered there at all. */
export const nobodyThere = (service: string): BrainTrouble => new BrainTrouble("address", say("address", service));

function openRouterKind(status: number, body: string): Kind {
	if (status === 401 || /"authentication/.test(body)) return "key";
	// The account's empty, or the key has reached its own limit. Their pages give both 402 and 403 for that.
	if (status === 402 || /payment_required|billing_error|insufficient credits|openrouter_key_limit|key limit exceeded/i.test(body)) return "credit";
	if (/data policy|data_collection|privacy/i.test(body)) return "private";
	if (status === 404 || /not a valid model|model not found/i.test(body)) return "gone";
	if ([408, 429, 502, 503, 504, 529].includes(status) || /overloaded|rate_limit|provider_unavailable/.test(body)) return "busy";
	return "refused";
}

const NO_MODEL = /model[_ ]?not[_ ]?(found|exist)|not a valid model|(invalid|unknown)[_ ]model|\bsupported (api )?model names?\b|\bmodel\b[^.{}]{0,120}\b(does not exist|not exist|not found|decommissioned|no longer)/i;

function serviceKind(status: number, body: string): Kind {
	// A web page, or being sent somewhere else: whatever lives there, it isn't a service like this.
	if ((status >= 300 && status < 400) || status === 405 || (status >= 520 && status < 529) || status === 530 || /^\s*<(!doctype|html)/i.test(body)) return "address";
	if (status === 401 || /invalid[_ ]api[_ ]key|incorrect api key/i.test(body)) return "key";
	// OpenAI says this with the same number as "too fast", so it's looked for first.
	if (status === 402 || /insufficient[_ ](quota|balance|credits?|funds)|credit balance/i.test(body)) return "credit";
	if (NO_MODEL.test(body)) return "gone";
	if (status === 404) return "address";
	if ([408, 429, 500, 502, 503, 504, 529].includes(status) || /overloaded|rate[_ ]limit/i.test(body)) return "busy";
	return "refused";
}

/** The sentence inside an error, if there is one. */
function short(body: string): string {
	try {
		const said = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
		const words = said.error?.message ?? said.message;
		if (typeof words === "string") return words.slice(0, 200);
	} catch {
		// Not JSON: as it came.
	}
	return body.slice(0, 200);
}
