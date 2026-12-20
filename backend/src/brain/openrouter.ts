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
import { sendChat, sendForm, type Chat, type Form, type Service } from "./messages";
import type { Block, BrainMessage } from "./shapes";
import { openRouterTrouble } from "./trouble";

type OpenRouter = Extract<Brain, { service: "openrouter" }>;

/** The longest it may go without a word, a thought or a tool, in ms. */
export const QUIET_MS = 120_000;
const ROOM_FOR_A_FORM = 8000;
const UNSEEN = "[a picture was here, and you can't see pictures: say so if it matters]";

const openRouter = async (env: Env): Promise<Service> => ({
	name: "openrouter_brain",
	url: "https://openrouter.ai/api/v1/messages",
	headers: { authorization: `Bearer ${await getSecret(env, "OPENROUTER_API_KEY")}` },
	extra: { provider: { data_collection: "deny" } },
});

/** The same blocks, with each picture as words. */
const withoutPictures = (blocks: Block[]): Block[] =>
	blocks.map((b) => {
		if (b.type === "image") return { type: "text", text: UNSEEN };
		return b.type === "tool_result" && Array.isArray(b.content) ? { ...b, content: withoutPictures(b.content as Block[]) } : b;
	});
const unseen = (m: BrainMessage): BrainMessage => (typeof m.content === "string" ? m : { ...m, content: withoutPictures(m.content) });

export async function chatWithOpenRouter(env: Env, brain: OpenRouter, chat: Omit<Chat, "model">): Promise<Response> {
	const res = await sendChat(await openRouter(env), { ...chat, model: brain.model, messages: brain.sees ? chat.messages : chat.messages.map(unseen) });
	if (!res.ok) throw await trouble(res);
	return res;
}

export async function formFromOpenRouter(env: Env, brain: OpenRouter, form: Form): Promise<Response> {
	const service = await openRouter(env);
	const asked: Form = {
		...form,
		// The owner's own model does the small jobs too.
		model: brain.model,
		maxTokens: Math.max(form.maxTokens, ROOM_FOR_A_FORM),
		content: brain.sees || typeof form.content === "string" ? form.content : withoutPictures(form.content),
	};
	const normally: Form = { ...asked, system: `${form.system}\n\nAnswer by using the ${form.form.name} tool, and nothing else.`, ask: "normally" };
	if (brain.forces) {
		const res = await sendForm(service, asked);
		if (res.ok) return res;
		const said = await res.clone().text();
		if (res.status >= 500 || !/tool[_ ]choice/i.test(said)) throw await trouble(res);
		console.log(`${brain.model} won't be told which tool to use; asking normally`);
	}
	const res = await sendForm(service, normally);
	if (!res.ok) throw await trouble(res);
	return res;
}

async function trouble(res: Response): Promise<Error> {
	const said = await res.text();
	console.error(`openrouter ${res.status}: ${said.slice(0, 600)}`);
	return openRouterTrouble(res.status, said);
}
