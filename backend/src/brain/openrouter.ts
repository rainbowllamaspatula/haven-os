/**
 * OpenRouter, spoken to in the format the house already speaks (Elle's ruling,
 * 20 Dec 2026: "Let's stick with what we have if it works"). It translates for
 * the company that runs the model. What's different from Anthropic is all here:
 *
 *   - the address, and the key it shares with the memory search;
 *   - every request says to use only companies that don't keep the messages.
 *     Always, and nowhere to turn it off;
 *   - a model that won't be told which tool to use is asked normally instead;
 *   - a model that can't see pictures is told there was one;
 *   - more room for the forms, because a model that thinks first can spend a
 *     small limit before it has written a word;
 *   - its "still working" notes don't count as an answer arriving.
 */
import { getSecret } from "../secrets";
import type { Brain } from "./choice";
import { askedNormally, formFor, unseen, wontBeTold } from "./elsewhere";
import { sendChat, sendForm, type Chat, type Form, type Service } from "./messages";
import { openRouterTrouble } from "./trouble";

type OpenRouter = Extract<Brain, { service: "openrouter" }>;

const openRouter = async (env: Env): Promise<Service> => ({
	name: "other_brain",
	url: "https://openrouter.ai/api/v1/messages",
	headers: { authorization: `Bearer ${await getSecret(env, "OPENROUTER_API_KEY")}` },
	extra: { provider: { data_collection: "deny" } },
});

export async function chatWithOpenRouter(env: Env, brain: OpenRouter, chat: Omit<Chat, "model">): Promise<Response> {
	const res = await sendChat(await openRouter(env), { ...chat, model: brain.model, messages: brain.sees ? chat.messages : chat.messages.map(unseen) });
	if (!res.ok) throw await trouble(res);
	return res;
}

export async function formFromOpenRouter(env: Env, brain: OpenRouter, form: Form): Promise<{ res: Response; forced: boolean }> {
	const service = await openRouter(env);
	const asked = formFor(brain, form);
	if (brain.forces) {
		const res = await sendForm(service, asked);
		if (res.ok) return { res, forced: true };
		const said = await res.clone().text();
		if (!wontBeTold(res.status, said)) throw await trouble(res);
		console.log(`${brain.model} won't be told which tool to use; asking normally`);
	}
	const res = await sendForm(service, askedNormally(asked));
	if (!res.ok) throw await trouble(res);
	return { res, forced: false };
}

async function trouble(res: Response): Promise<Error> {
	const said = await res.text();
	console.error(`openrouter ${res.status}: ${said.slice(0, 600)}`);
	return openRouterTrouble(res.status, said);
}
