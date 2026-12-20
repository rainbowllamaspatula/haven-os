/**
 * The OpenAI style: what nearly every other AI service speaks (Any Brain, step
 * 4). The house goes on thinking in its own shapes (shapes.ts), and they're put
 * into this one, and back, here and nowhere else.
 *
 * "The same style" isn't the same everywhere. What's allowed for:
 *
 *   - calls arrive in pieces, several mixed together, some with no id or number;
 *   - a service may say "finished" and send a call anyway, so it goes by the call;
 *   - what came of a tool can only be words, so a picture follows in a message;
 *   - thinking goes back in the shape it came in, or the next round is refused;
 *   - a service that doesn't know a setting may refuse the whole request. Then
 *     it's asked again without it, and that's remembered (adjust).
 *
 * Nothing here can tell an unknown service not to keep the messages: there's no
 * shared way to. The one exception is OpenRouter's own address, where it always is.
 */
import { fetchStreaming, fetchWithTimeout } from "../http";
import type { SystemPrompt } from "../prompt";
import { otherBrainKey } from "../this-house";
import type { ToolDefinition } from "../tool-types";
import type { Brain } from "./choice";
import { QUIET_MS, UNSEEN, askedNormally, formFor, unseen, wontBeTold } from "./elsewhere";
import type { Chat, Form } from "./messages";
import type { Block, BrainAnswer, BrainMessage, Filled, Usage } from "./shapes";
import { nobodyThere, serviceTrouble, wentQuiet } from "./trouble";

type Other = Extract<Brain, { service: "other" }>;
type Fields = Record<string, unknown>;

// ── What each service can't take ────────────────────────────────────────────

type Habits = {
	/** Doesn't know stream_options, which asks for the count of words used. */
	noCount?: true;
	/** Wants the limit under its newer name, or not at all. */
	limit?: "max_completion_tokens" | "none";
	/** Wants its thinking back on every earlier reply, and the house only kept the words. */
	thoughts?: "filled" | "off";
	/** Won't take the owner's side straight after a tool's. */
	noPictureAfterTool?: true;
};

/** What's been learned about a model, until this copy of the Worker goes. Only which settings it takes, never anything private. */
const learned = new Map<string, Habits>();

/** One thing to change after a refusal, or null when there's nothing to try. */
function adjust(h: Habits, status: number, said: string, pictures: boolean): Habits | null {
	if (status !== 400 && status !== 404 && status !== 422) return null;
	if (!h.noCount && /stream_options/i.test(said)) return { ...h, noCount: true };
	if (!h.limit && /max_completion_tokens/i.test(said)) return { ...h, limit: "max_completion_tokens" };
	if (h.limit !== "none" && /max_(completion_)?tokens/i.test(said)) return { ...h, limit: "none" };
	// DeepSeek, by its own pages: 400 unless every earlier reply carries its thinking, or thinking is off.
	if (h.thoughts !== "off" && /reasoning_content/i.test(said)) return { ...h, thoughts: h.thoughts ? "off" : "filled" };
	if (pictures && !h.noPictureAfterTool && status !== 404) return { ...h, noPictureAfterTool: true };
	return null;
}

// ── Out: the house's shapes into theirs ─────────────────────────────────────

/** How thinking came, so it goes back the same: as fields of the message, as words in front, or as parts of it. */
type Thoughts = { fields?: Fields; front?: string; parts?: Fields[] };
const THOUGHTS = "thoughts";

const text = (b: Block): string => (b as { text?: string }).text ?? "";
const part = (b: Block): Fields => {
	if (b.type !== "image") return { type: "text", text: text(b) };
	const s = (b as unknown as { source: { media_type: string; data: string } }).source;
	return { type: "image_url", image_url: { url: `data:${s.media_type};base64,${s.data}` } };
};
/** Plain words where it's only words: some services take nothing else. */
const parts = (blocks: Block[]): string | Fields[] => (blocks.some((b) => b.type === "image") ? blocks.map(part) : blocks.map(text).join("\n"));

const hasToolPicture = (messages: BrainMessage[]): boolean =>
	messages.some((m) => typeof m.content !== "string" && m.content.some((b) => b.type === "tool_result" && Array.isArray(b.content) && (b.content as Block[]).some((x) => x.type === "image")));

function toChat(system: string, messages: BrainMessage[], h: Habits): Fields[] {
	const out: Fields[] = [{ role: "system", content: system }];
	// An id the service gave goes back as it was: some hang their thinking on it.
	// The house's own (did_…, made_…) get nine plain letters, all that Mistral allows.
	const ids = new Map<string, string>();
	const idOf = (id: unknown): string => {
		const was = String(id);
		if (!/^(did|made)_/.test(was)) return was;
		if (!ids.has(was)) ids.set(was, `call${String(ids.size).padStart(5, "0")}`);
		return ids.get(was)!;
	};
	const filled = h.thoughts === "filled" ? { reasoning_content: "(not kept)" } : {};
	for (const m of messages) {
		if (typeof m.content === "string") {
			out.push({ role: m.role, ...(m.role === "assistant" ? filled : {}), content: m.content });
			continue;
		}
		if (m.role === "assistant") {
			const words = m.content.filter((b) => b.type === "text").map(text).join("");
			const kept = m.content.find((b) => b.type === THOUGHTS) as (Block & Thoughts) | undefined;
			const calls = m.content
				.filter((b) => b.type === "tool_use")
				.map((b) => ({ ...(b.came as Fields | undefined), id: idOf(b.id), type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
			const said = kept?.parts ? [...kept.parts, ...(words ? [{ type: "text", text: words }] : [])] : `${kept?.front ?? ""}${words}` || null;
			out.push({ role: "assistant", ...filled, ...kept?.fields, content: said, ...(calls.length ? { tool_calls: calls } : {}) });
			continue;
		}
		// Every result first, each in a message of its own. The pictures come after, from the owner's side.
		const pictures: Block[] = [];
		for (const b of m.content.filter((x) => x.type === "tool_result")) {
			const blocks = typeof b.content === "string" ? [{ type: "text", text: b.content }] : ((b.content ?? []) as Block[]);
			const words = blocks.flatMap((x) => (x.type !== "image" ? [text(x)] : h.noPictureAfterTool ? [UNSEEN] : [])).join("\n");
			out.push({ role: "tool", tool_call_id: idOf(b.tool_use_id), content: `${b.is_error ? "Error: " : ""}${words}` });
			if (!h.noPictureAfterTool) pictures.push(...blocks.filter((x) => x.type === "image"));
		}
		if (pictures.length) out.push({ role: "user", content: parts([{ type: "text", text: "(The house: here is the picture that tool found.)" }, ...pictures]) });
		const rest = m.content.filter((x) => x.type !== "tool_result");
		if (rest.length) out.push({ role: "user", content: parts(rest) });
	}
	return out;
}

const toolFor = (t: ToolDefinition): Fields => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } });
// Each part brings the space before it (prompt.ts).
const systemWords = (s: SystemPrompt): string => `${s.stable}${s.volatile}${s.now}`;

type Request = { system: string; messages: BrainMessage[]; tools: ToolDefinition[]; maxTokens: number; stream: boolean; mustUse?: string };

const bodyFor = (brain: Other, r: Request, h: Habits): Fields => ({
	model: brain.model,
	messages: toChat(r.system, r.messages, h),
	tools: r.tools.map(toolFor),
	...(r.mustUse ? { tool_choice: { type: "function", function: { name: r.mustUse } } } : {}),
	...(h.limit === "none" ? {} : { [h.limit ?? "max_tokens"]: r.maxTokens }),
	...(h.thoughts === "off" ? { thinking: { type: "disabled" } } : {}),
	...(r.stream ? { stream: true, ...(h.noCount ? {} : { stream_options: { include_usage: true } }) } : {}),
	// Elle's ruling, 20 Dec 2026: at OpenRouter it's always on, whichever way in was used.
	...(/(^|\.)openrouter\.ai$/.test(new URL(brain.base).hostname) ? { provider: { data_collection: "deny" } } : {}),
});

/** Ask, and ask again without whatever it can't take. `wontFill`: it won't be told to fill in this form. */
async function ask(brain: Other, key: string, r: Request): Promise<{ res: Response; wontFill?: true }> {
	const who = `${brain.base} ${brain.model}`;
	let h = learned.get(who) ?? {};
	for (let tries = 0; ; tries++) {
		const init: RequestInit = {
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			body: JSON.stringify(bodyFor(brain, r, h)),
			// Never followed: the key and the conversation go to the address the owner gave, and no further.
			redirect: "manual",
		};
		const res = await (r.stream ? fetchStreaming : fetchWithTimeout)(`${brain.base}/chat/completions`, init, { service: "other_brain" }).catch((e: unknown) => {
			if ((e as { name?: unknown } | null)?.name === "TimeoutError") throw e;
			console.error(`${brain.name} couldn't be reached:`, e);
			throw nobodyThere(brain.name);
		});
		if (res.ok) {
			learned.set(who, h);
			return { res };
		}
		const said = await res.text();
		if (r.mustUse && wontBeTold(res.status, said)) return { res, wontFill: true };
		console.error(`${brain.name} ${res.status}: ${said.slice(0, 600)}`);
		const next = tries < 4 ? adjust(h, res.status, said, hasToolPicture(r.messages)) : null;
		if (!next) throw serviceTrouble(brain.name, res.status, said);
		h = next;
	}
}

/** The key that was kept for this address, and no other's. While one is being tried out, it's the one that was just pasted. */
const keyFor = async (env: Env, brain: Other): Promise<string> => brain.key ?? (await otherBrainKey(env, brain.base));

export async function chatWithService(env: Env, brain: Other, chat: Omit<Chat, "model">, onText?: (delta: string) => void): Promise<BrainAnswer> {
	const messages = brain.sees ? chat.messages : chat.messages.map(unseen);
	const { res } = await ask(brain, await keyFor(env, brain), { system: systemWords(chat.system), messages, tools: chat.tools, maxTokens: chat.maxTokens, stream: true });
	return readChat(brain.name, res, onText);
}

export async function formFromService(env: Env, brain: Other, form: Form): Promise<Filled> {
	const key = await keyFor(env, brain);
	const asked = formFor(brain, form);
	const send = (f: Form) =>
		ask(brain, key, { system: f.system, messages: [{ role: "user", content: f.content }], tools: [f.form], maxTokens: f.maxTokens, stream: false, ...(f.ask === "normally" ? {} : { mustUse: f.form.name }) });
	let got = brain.forces ? await send(asked) : null;
	const forced = !!got && !got.wontFill;
	if (!got || got.wontFill) got = await send(askedNormally(asked));
	const answer = await readChat(brain.name, got.res);
	const filled = answer.content.find((b) => b.type === "tool_use" && b.name === form.form.name && !answer.garbled?.has(String(b.id)));
	return { input: filled?.input as Record<string, unknown> | undefined, forced };
}

// ── Back: theirs into the house's shapes ────────────────────────────────────

/** Some models think out loud between <think> and </think> before they answer. The owner never sees that part. */
function thinkingAside(say: (words: string) => void) {
	const OPEN = "<think>";
	const CLOSE = "</think>";
	let at: "start" | "thinking" | "gap" | "words" = "start";
	let held = "";
	let front = "";
	return {
		push(s: string) {
			if (at === "words") return say(s);
			held += s;
			if (at === "start") {
				const begins = held.trimStart();
				if (OPEN.startsWith(begins)) return; // Too little to tell.
				at = begins.startsWith(OPEN) ? "thinking" : "words";
				if (at === "words") return say(held);
			}
			if (at === "thinking") {
				const end = held.indexOf(CLOSE);
				if (end === -1) return;
				front = `${held.slice(0, end + CLOSE.length)}\n\n`;
				held = held.slice(end + CLOSE.length);
				at = "gap";
			}
			held = held.trimStart();
			if (!held) return;
			at = "words";
			say(held);
		},
		/** What was thought, whole, once there's no more to come. */
		end(): string {
			if (at === "start" && held.trim()) say(held);
			return front;
		},
	};
}

/** Thinking sent as numbered pieces: each says which one it belongs to. */
function gather(all: Fields[], pieces: Fields[]) {
	for (const p of pieces) {
		const had = all.find((x) => x.index === p.index && x.type === p.type);
		if (!had) all.push({ ...p });
		else for (const [k, v] of Object.entries(p)) had[k] = ["text", "summary", "data"].includes(k) ? `${(had[k] as string | null) ?? ""}${(v as string | null) ?? ""}` : (v ?? had[k]);
	}
}

/** Thinking sent as parts of the message (Mistral): the pieces of one thought, put together. */
function addThought(all: Fields[], p: Fields) {
	const said = (Array.isArray(p.thinking) ? p.thinking : []) as Fields[];
	if (!all.length) all.push({ ...p, thinking: [] });
	const one = all[0];
	const mine = one.thinking as Fields[];
	for (const t of said) {
		const last = mine.at(-1);
		if (last?.type === "text" && t.type === "text") last.text = `${last.text as string}${t.text as string}`;
		else mine.push({ ...t });
	}
	for (const k of ["signature", "closed"]) if (p[k] != null) one[k] = p[k];
}

type Call = { id?: string; index?: number; name: string; args: string; came: Fields };

/** An answer, whole or in pieces. Its words go to `onText` as they arrive. */
async function readChat(name: string, res: Response, onText?: (delta: string) => void): Promise<BrainAnswer> {
	let words = "";
	let finish: string | null = null;
	let model: string | undefined;
	const usage: Usage = {};
	const calls: Call[] = [];
	const plain: Record<string, string> = {}; // thinking sent as plain words, under the name it came by
	const details: Fields[] = [];
	const thoughtParts: Fields[] = [];
	const aside = thinkingAside((s) => {
		words += s;
		onText?.(s);
	});

	/** True if there was anything in it: some "still working" notes look like pieces, and are empty. */
	const take = (ev: Fields): boolean => {
		const choice = (ev.choices as Fields[] | undefined)?.[0];
		const wrong = ev.error ?? choice?.error;
		if (wrong) throw serviceTrouble(name, Number((wrong as Fields).code) || 0, JSON.stringify({ error: typeof wrong === "string" ? { message: wrong } : wrong }));
		if (typeof ev.model === "string") model = ev.model;
		const u = ev.usage as Fields | null | undefined;
		if (u) {
			const cached = Number((u.prompt_tokens_details as Fields | null | undefined)?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0);
			usage.input_tokens = Math.max(0, Number(u.prompt_tokens ?? 0) - cached);
			usage.output_tokens = Number(u.completion_tokens ?? 0);
			usage.cache_read_input_tokens = cached;
			if (typeof u.cost === "number") usage.usd = u.cost;
		}
		if (!choice) return false;
		if (choice.finish_reason) finish = String(choice.finish_reason);
		const whole = choice.message !== undefined;
		const d = (choice.delta ?? choice.message ?? {}) as Fields;
		const thinking = Array.isArray(d.reasoning_details) ? (d.reasoning_details as Fields[]) : [];
		gather(details, thinking);
		for (const k of ["reasoning_content", "reasoning"]) if (typeof d[k] === "string") plain[k] = (plain[k] ?? "") + (d[k] as string);
		if (typeof d.content === "string") aside.push(d.content);
		else if (Array.isArray(d.content)) {
			for (const p of d.content as Fields[]) {
				if (p.type === "text") aside.push(String(p.text ?? ""));
				else if (p.type === "thinking") addThought(thoughtParts, p);
			}
		}
		const sent = (d.tool_calls ?? []) as Fields[];
		sent.forEach((t, i) => {
			const { id, index, function: f, type: _type, ...came } = t as { id?: string; index?: number; function?: { name?: string; arguments?: unknown }; type?: string };
			// By its number. With none, a new id is a new call, and anything else belongs to the last one.
			let c = whole ? undefined : index !== undefined ? calls.find((x) => x.index === index) : id ? calls.find((x) => x.id === id) : calls.at(-1);
			if (!c) {
				c = { index: whole ? i : index, name: "", args: "", came: {} };
				calls.push(c);
			}
			if (id) c.id = id;
			if (f?.name) c.name ||= f.name;
			if (f?.arguments != null) c.args += typeof f.arguments === "string" ? f.arguments : JSON.stringify(f.arguments);
			Object.assign(c.came, came);
		});
		return !!(choice.finish_reason || (d.content as string | unknown[] | null)?.length || thinking.length || d.reasoning || d.reasoning_content || sent.length);
	};

	if (/json/i.test(res.headers.get("content-type") ?? "")) {
		// All at once: a form, or a service that doesn't do pieces.
		const whole = (await res.json().catch(() => ({}))) as Fields;
		if (!whole.error && !Array.isArray(whole.choices)) throw nobodyThere(name);
		take(whole);
	} else {
		const seen = await eachEvent(res, take, () => wentQuiet(name));
		if (!seen.any) throw nobodyThere(name);
		// It stopped in the middle, and what there is mustn't pass for the whole of it.
		if (!finish && !seen.done) throw wentQuiet(name);
	}

	const front = aside.end();
	const garbled = new Set<string>();
	const used = calls.map((c, i): Block => {
		const id = c.id || `made_${i}_${crypto.randomUUID().slice(0, 8)}`;
		let input: unknown = {};
		try {
			input = c.args.trim() ? JSON.parse(c.args) : {};
			if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("not an object");
		} catch {
			// It mustn't run with nothing filled in: the loop tells the model, and it sends it again.
			input = {};
			garbled.add(id);
		}
		return { type: "tool_use", id, name: c.name || "no_name_given", input, ...(Object.keys(c.came).length ? { came: c.came } : {}) };
	});
	const thoughts: Thoughts = {
		// The details say it better than the plain words sent beside them, so only they go back.
		...(details.length ? { fields: { reasoning_details: details } } : Object.keys(plain).length ? { fields: plain } : {}),
		...(front ? { front } : {}),
		...(thoughtParts.length ? { parts: thoughtParts } : {}),
	};
	return {
		content: [...(Object.keys(thoughts).length ? [{ type: THOUGHTS, ...thoughts }] : []), ...(words ? [{ type: "text", text: words }] : []), ...used],
		// By what there is, not by what it's called: some say "stop" and send a call.
		stop_reason: finish === "length" ? "max_tokens" : used.length ? "tool_use" : "end_turn",
		usage,
		model,
		...(garbled.size ? { garbled } : {}),
	};
}

/** The stream, a piece at a time. Gives up when nothing real has come for too long, whatever the "still working" notes do. */
async function eachEvent(res: Response, take: (ev: Fields) => boolean, quiet: () => Error): Promise<{ any: boolean; done: boolean }> {
	const seen = { any: false, done: false };
	if (!res.body) return seen;
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let held = "";
	let heard = Date.now();
	const line = (l: string) => {
		if (!l.startsWith("data:")) return;
		const data = l.slice(5).trim();
		if (data === "[DONE]") seen.done = true;
		if (!data || data === "[DONE]") return;
		let ev: Fields;
		try {
			ev = JSON.parse(data) as Fields;
		} catch {
			return console.error("a piece of the answer couldn't be read:", data.slice(0, 200));
		}
		seen.any = true;
		if (take(ev)) heard = Date.now();
	};
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (Date.now() - heard > QUIET_MS) throw quiet();
			held += decoder.decode(value, { stream: true });
			const lines = held.split(/\r?\n/);
			held = lines.pop()!;
			lines.forEach(line);
		}
		line(held);
		return seen;
	} finally {
		void reader.cancel().catch(() => {});
	}
}
