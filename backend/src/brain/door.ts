/**
 * The one door to whatever does the house's thinking (Any Brain, step 2, 20 Dec
 * 2026). Everything that needs a model asks here: the chat, and the three that
 * fill in a form (is this the same memory, the voice script, the picture
 * prompt). Who's behind it is choice.ts; how they're spoken to is messages.ts,
 * with openrouter.ts for what OpenRouter does differently, and chat.ts for
 * everybody who speaks the OpenAI style.
 */
import { BRAIN_MAX_OUTPUT_TOKENS } from "../brain-limits";
import { DEFAULT_BRAIN_MODEL } from "../brain-model";
import type { SystemPrompt } from "../prompt";
import { getSecret } from "../secrets";
import { OTHER_BRAINS } from "../this-house";
import type { ToolDefinition } from "../tool-types";
import { chatWithService, formFromService } from "./chat";
import { brainOf, type Brain } from "./choice";
import { QUIET_MS } from "./elsewhere";
import { readAnthropicStream, readForm, sendChat, sendForm, type Form, type Service } from "./messages";
import { chatWithOpenRouter, formFromOpenRouter } from "./openrouter";
import type { BrainAnswer, BrainMessage, Filled } from "./shapes";
import { BrainTrouble, openRouterTrouble, wentQuiet } from "./trouble";

const anthropic = async (env: Env): Promise<Service> => ({
	name: "anthropic",
	url: "https://api.anthropic.com/v1/messages",
	headers: { "x-api-key": await getSecret(env, "ANTHROPIC_API_KEY") },
});

/**
 * One turn of the chat, with the tools he has loaded just now. His words go to
 * `onText` as they arrive, and the whole answer comes back at the end. Throws
 * if it's refused; a tool that fails is the loop's business, not this one's.
 */
export async function think(
	env: Env,
	brain: Brain,
	system: SystemPrompt,
	messages: BrainMessage[],
	tools: ToolDefinition[],
	onText?: (delta: string) => void,
): Promise<BrainAnswer> {
	// Observability for the dynamic-tools loop (visible via `wrangler tail`):
	// the exact outgoing tool set, per call. A plain message shows only the
	// residents; a loaded tool shows up here on the call after its search.
	console.log(`brain call: tools = [${tools.map((t) => t.name).join(", ")}]`);
	const chat = { maxTokens: BRAIN_MAX_OUTPUT_TOKENS, system, messages, tools };
	if (brain.service === "other") return plainly(brain.name, () => chatWithService(env, brain, chat, onText));
	if (brain.service === "openrouter") {
		const reader = { quietMs: QUIET_MS, wentQuiet, broke: (said: string) => openRouterTrouble(0, said) };
		return plainly("OpenRouter", async () => readAnthropicStream(await chatWithOpenRouter(env, brain, chat), onText, reader));
	}
	const service = await anthropic(env);
	const send = (model: string) => sendChat(service, { ...chat, model });
	let res = await send(brain.model);
	// The Fuse Box pick (brain-model.ts) can be retired under us. A 404 on a
	// chosen model falls back to the default once, so Jay still answers.
	if (res.status === 404 && brain.model !== DEFAULT_BRAIN_MODEL) {
		console.error(`brain model ${brain.model} not found; falling back to ${DEFAULT_BRAIN_MODEL}: ${await res.text()}`);
		res = await send(DEFAULT_BRAIN_MODEL);
	}
	if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
	return readAnthropicStream(res, onText);
}

/**
 * A form, filled in: what the model put in it, or undefined if it answered some
 * other way. `what` names the job in the error if it's refused. Whether the
 * answer is any good is for whoever asked to say. The form's own model is for
 * Anthropic; anywhere else, the owner's choice does it.
 */
export async function fillForm<T extends object>(env: Env, what: string, form: Form): Promise<Partial<T> | undefined> {
	const brain = OTHER_BRAINS ? await brainOf(env) : null;
	if (brain && brain.service !== "anthropic") return (await formElsewhere(env, brain, form)).input as Partial<T> | undefined;
	const res = await sendForm(await anthropic(env), form);
	if (!res.ok) throw new Error(`${what} ${res.status}: ${await res.text()}`);
	return (await readForm(res)) as Partial<T> | undefined;
}

/** The same, for a service that isn't Anthropic, and whether it would be told to. Trying a model out needs to know that. */
export async function formElsewhere(env: Env, brain: Exclude<Brain, { service: "anthropic" }>, form: Form): Promise<Filled> {
	if (brain.service === "other") return plainly(brain.name, () => formFromService(env, brain, form));
	return plainly("OpenRouter", async () => {
		const { res, forced } = await formFromOpenRouter(env, brain, form);
		return { input: await readForm(res), forced };
	});
}

/** Running out of patience (http.ts), said the way the owner is told everything else. */
async function plainly<T>(service: string, ask: () => Promise<T>): Promise<T> {
	try {
		return await ask();
	} catch (e) {
		if ((e as { name?: unknown } | null)?.name !== "TimeoutError") throw e;
		console.error(`${service} went quiet:`, e);
		throw wentQuiet(service);
	}
}

/**
 * Was it the conversation itself that was turned down (a 400), so that it's
 * worth sending again as words alone? Not when it's known to be something else:
 * OpenRouter answers 400 for a model that's gone, too.
 */
export const turnedDown = (e: unknown): boolean =>
	e instanceof BrainTrouble ? e.kind === "refused" && (e.status === 400 || e.status === 422) : /^Anthropic 400\b/.test(e instanceof Error ? e.message : "");
