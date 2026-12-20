/**
 * The one door to whatever does the house's thinking (Any Brain, step 2, 20 Dec
 * 2026). Everything that needs a model asks here: the chat, and the three that
 * fill in a form (is this the same memory, the voice script, the picture
 * prompt). Who's behind it, and the format they speak, is nobody else's
 * business. Today that's always Anthropic.
 */
import { BRAIN_MAX_OUTPUT_TOKENS } from "../brain-limits";
import { DEFAULT_BRAIN_MODEL } from "../brain-model";
import type { SystemPrompt } from "../prompt";
import { getSecret } from "../secrets";
import type { ToolDefinition } from "../tool-types";
import { readAnthropicStream, readForm, sendChat, sendForm, type Form, type Service } from "./messages";
import type { BrainAnswer, BrainMessage } from "./shapes";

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
	system: SystemPrompt,
	messages: BrainMessage[],
	tools: ToolDefinition[],
	model: string,
	onText?: (delta: string) => void,
): Promise<BrainAnswer> {
	// Observability for the dynamic-tools loop (visible via `wrangler tail`):
	// the exact outgoing tool set, per call. A plain message shows only the
	// residents; a loaded tool shows up here on the call after its search.
	console.log(`brain call: tools = [${tools.map((t) => t.name).join(", ")}]`);
	const service = await anthropic(env);
	const send = (m: string) => sendChat(service, { model: m, maxTokens: BRAIN_MAX_OUTPUT_TOKENS, system, messages, tools });
	let res = await send(model);
	// The Fuse Box pick (brain-model.ts) can be retired under us. A 404 on a
	// chosen model falls back to the default once, so Jay still answers.
	if (res.status === 404 && model !== DEFAULT_BRAIN_MODEL) {
		console.error(`brain model ${model} not found; falling back to ${DEFAULT_BRAIN_MODEL}: ${await res.text()}`);
		res = await send(DEFAULT_BRAIN_MODEL);
	}
	if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
	return readAnthropicStream(res, onText);
}

/**
 * A form, filled in: what the model put in it, or undefined if it answered some
 * other way. `what` names the job in the error if it's refused. Whether the
 * answer is any good is for whoever asked to say.
 */
export async function fillForm<T extends object>(env: Env, what: string, form: Form): Promise<Partial<T> | undefined> {
	const res = await sendForm(await anthropic(env), form);
	if (!res.ok) throw new Error(`${what} ${res.status}: ${await res.text()}`);
	return (await readForm(res)) as Partial<T> | undefined;
}
