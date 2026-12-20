/**
 * What's the same for any service that isn't Anthropic (openrouter.ts, chat.ts):
 * how long it may go quiet, how the three forms are asked for, and what a model
 * that can't see is told about a picture.
 */
import type { Form } from "./messages";
import type { Block, BrainMessage } from "./shapes";

/** The longest it may go without a word, a thought or a tool, in ms. */
export const QUIET_MS = 120_000;
/** A model that thinks first can spend a small limit before it has written a word. */
const ROOM_FOR_A_FORM = 8000;
export const UNSEEN = "[a picture was here, and you can't see pictures: say so if it matters]";

/** The same blocks, with each picture as words. */
const withoutPictures = (blocks: Block[]): Block[] =>
	blocks.map((b) => {
		if (b.type === "image") return { type: "text", text: UNSEEN };
		return b.type === "tool_result" && Array.isArray(b.content) ? { ...b, content: withoutPictures(b.content as Block[]) } : b;
	});
export const unseen = (m: BrainMessage): BrainMessage => (typeof m.content === "string" ? m : { ...m, content: withoutPictures(m.content) });

/** The form as the owner's own model gets it: it does the small jobs too. */
export const formFor = (brain: { model: string; sees: boolean }, form: Form): Form => ({
	...form,
	model: brain.model,
	maxTokens: Math.max(form.maxTokens, ROOM_FOR_A_FORM),
	content: brain.sees || typeof form.content === "string" ? form.content : withoutPictures(form.content),
});

/** The same form for a model that won't be told which tool to use: it's only offered, and asked for in words. */
export const askedNormally = (form: Form): Form => ({ ...form, system: `${form.system}\n\nAnswer by using the ${form.form.name} tool, and nothing else.`, ask: "normally" });

/** Is that what it's objecting to? */
export const wontBeTold = (status: number, said: string): boolean => status >= 400 && status < 500 && /tool[_ ]choice/i.test(said);
