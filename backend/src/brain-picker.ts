/**
 * Choosing who does the companion's thinking: which services and models there
 * are to choose from, trying one for real, and keeping it only if it works.
 * The Fuse Box's Identity page asks (routes/fusebox/brain.ts). What's done with
 * the choice is in brain/choice.ts.
 *
 * Nothing is kept until it has passed, so a wrong key or a model that can't use
 * the house never replaces one that works.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BRAIN_MODEL_KEY, DEFAULT_BRAIN_MODEL, isModelId, listAnthropicModels } from "./brain-model";
import { serviceAddress } from "./brain/address";
import { BRAIN_PROVIDER_KEY, isOpenRouterModel, isServiceModel, type Brain } from "./brain/choice";
import { formElsewhere, think } from "./brain/door";
import type { BrainMessage } from "./brain/shapes";
import { BrainTrouble } from "./brain/trouble";
import { Refused, text } from "./house-asks";
import { keptRow } from "./house-keys";
import { fetchWithTimeout } from "./http";
import { readKeyHealth } from "./key-health";
import { getSecret } from "./secrets";
import { SERVICE_KEY, keyForAddress, together } from "./service-key";

/** What was picked last for each service, so going back to one is a press and not a hunt. */
const PICKS = "brain.picks";

type Picks = { anthropic?: { model: string; label?: string }; openrouter?: { model: string; label?: string }; other?: { model: string; name: string; base: string } };
type Elsewhere = Exclude<Brain, { service: "anthropic" }>;

// ── What there is to choose from ────────────────────────────────────────────

export type ModelChoice = {
	id: string;
	name: string;
	sees: boolean;
	/** About what one message costs, in US dollars. */
	message: number | null;
	/** It sat Haven's exam and did well. */
	tried: boolean;
	/** The day OpenRouter takes it away, if it has said. */
	leaves: string | null;
};

/**
 * The models that sat the exam and did well (20 Dec 2026), best first. Two that
 * sat it aren't here. GLM 5.3 Flash said it had saved things it hadn't. Mistral 5
 * Flash got stuck one time in five on an easy job, and kept a memory called
 * "Test" while it was stuck.
 */
const TRIED = ["anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5", "openai/gpt-6.1-terra", "google/gemini-3.8-flash", "deepseek/deepseek-v4.1-flash"];

/**
 * What a message uses in a house that's been lived in a while: the average of
 * 150 real replies. Half of it is the same words as a moment before, which most
 * services charge less for.
 */
const MESSAGE = { fresh: 13_000, again: 12_000, written: 500 };
/** Room for the prompt, the tools and a long conversation. */
const ENOUGH_ROOM = 64_000;

type Listed = {
	id?: unknown;
	name?: unknown;
	context_length?: unknown;
	architecture?: { input_modalities?: unknown };
	pricing?: Record<string, unknown>;
	supported_parameters?: unknown;
	expiration_date?: unknown;
};

const price = (v: unknown): number | null => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));

export function choiceFrom(m: Listed): ModelChoice | null {
	if (!isOpenRouterModel(m.id) || /:(batch|extended)$/.test(m.id)) return null;
	if (!Array.isArray(m.supported_parameters) || !m.supported_parameters.includes("tools")) return null;
	if (Number(m.context_length ?? 0) < ENOUGH_ROOM) return null;
	const [fresh, written] = [price(m.pricing?.prompt), price(m.pricing?.completion)];
	const again = price(m.pricing?.input_cache_read) ?? fresh;
	const first = price(m.pricing?.input_cache_write) ?? fresh;
	return {
		id: m.id,
		// "Mistral: Mistral 5 Flash" says it twice.
		name: typeof m.name === "string" && m.name ? m.name.replace(/^([^:]+): (?=\1)/, "").slice(0, 120) : m.id,
		sees: Array.isArray(m.architecture?.input_modalities) && m.architecture.input_modalities.includes("image"),
		message: fresh === null || written === null ? null : MESSAGE.fresh * Math.max(fresh, first ?? 0) + MESSAGE.again * (again ?? fresh) + MESSAGE.written * written,
		tried: TRIED.includes(m.id),
		leaves: typeof m.expiration_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(m.expiration_date) ? m.expiration_date.slice(0, 10) : null,
	};
}

/** Every model there that could live in this house: the tried ones first, then by name. Asking is free, and needs no key. */
export async function openRouterModels(): Promise<ModelChoice[]> {
	const res = await fetchWithTimeout("https://openrouter.ai/api/v1/models", {}, { service: "keytest" });
	if (!res.ok) throw new Refused(`OpenRouter's list of models didn't come (${res.status}). Try again in a minute.`);
	const listed = ((await res.json()) as { data?: Listed[] }).data ?? [];
	const place = (m: ModelChoice) => (m.tried ? TRIED.indexOf(m.id) : TRIED.length);
	return listed.flatMap((m) => choiceFrom(m) ?? []).sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name));
}

/** What's left on the OpenRouter key before it reaches its own limit. Null when it has none, or it can't be read just now. */
export async function keyRoom(env: Env): Promise<{ left: number; limit: number; resets: string | null } | null> {
	try {
		const res = await fetchWithTimeout("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${await getSecret(env, "OPENROUTER_API_KEY")}` } }, { service: "keytest" });
		const d = ((await res.json()) as { data?: { limit?: unknown; limit_remaining?: unknown; limit_reset?: unknown } }).data;
		if (typeof d?.limit !== "number" || typeof d.limit_remaining !== "number") return null;
		return { left: d.limit_remaining, limit: d.limit, resets: typeof d.limit_reset === "string" ? d.limit_reset : null };
	} catch {
		return null;
	}
}

/** The names another service gives its models, if it has a list. With no key given, the kept one, and only for its own address. */
export async function serviceModels(env: Env, given: { base?: unknown; key?: unknown }): Promise<string[]> {
	const address = serviceAddress(given.base);
	if (!address.ok) throw new Refused(address.why);
	const key = text(given.key) || (await keptKeyFor(env, address.base));
	const res = await fetchWithTimeout(`${address.base}/models`, { headers: { Authorization: `Bearer ${key}` }, redirect: "manual" }, { service: "keytest" }).catch(() => null);
	const body = (res?.ok ? await res.json().catch(() => null) : null) as { data?: { id?: unknown }[] } | null;
	if (!Array.isArray(body?.data)) throw new Refused("This service didn't give a list. Type the model's name in, as its website writes it.");
	return body.data.flatMap((m) => (isServiceModel(m.id) ? [m.id] : [])).sort((a, b) => a.localeCompare(b));
}

const keptKeyFor = (env: Env, base: string): Promise<string> =>
	keyForAddress(env, base).catch(() => {
		throw new Refused("Paste the key for this address. A changed address always needs its key again.");
	});

// ── A key for one of the two we know ────────────────────────────────────────

const KNOWN = {
	anthropic: { key: "ANTHROPIC_API_KEY", who: "Anthropic", at: "https://api.anthropic.com/v1/models", headers: (k: string) => ({ "x-api-key": k, "anthropic-version": "2023-06-01" }) },
	openrouter: { key: "OPENROUTER_API_KEY", who: "OpenRouter", at: "https://openrouter.ai/api/v1/key", headers: (k: string) => ({ Authorization: `Bearer ${k}` }) },
} as const;

/** Tried first and kept after, so a wrong one never replaces one that works: OpenRouter's is the memories' key too. Asking is free. */
export async function addKey(env: Env, db: SupabaseClient, service: unknown, given: unknown): Promise<void> {
	const known = service === "anthropic" || service === "openrouter" ? KNOWN[service] : null;
	if (!known) throw new Refused("Choose a service first.");
	const key = text(given);
	if (!key) throw new Refused("Paste the key first.");
	const res = await fetchWithTimeout(known.at, { headers: known.headers(key) }, { service: "keytest" }).catch(() => null);
	if (res?.status === 401 || res?.status === 403) throw new Refused(`${known.who} didn't accept that key. Copy it again, all of it, or make a new one.`);
	if (!res?.ok) throw new Refused(`${known.who} isn't answering just now. Try again in a minute.`);
	const now = new Date().toISOString();
	const rows = [await keptRow(env, known.key, key), { key: `keys.health.${known.key}`, value: { ok: true, tested_at: now, detail: `${known.who} accepted the key.` } }];
	const { error } = await db.from("preferences").upsert(rows.map((r) => ({ ...r, updated_at: now })), { onConflict: "key" });
	if (error) throw new Error(`The key works, but it couldn't be saved: ${error.message}`);
}

// ── Trying one for real ─────────────────────────────────────────────────────

const DRAWER = {
	name: "open_drawer",
	description: "Opens one of the drawers in the hall and says what's in it.",
	input_schema: { type: "object", properties: { colour: { type: "string", enum: ["red", "blue", "green"], description: "Which drawer." } }, required: ["colour"] },
};
const ANSWER_FORM = {
	model: "",
	maxTokens: 1024,
	system: "You decide whether two sentences say the same thing.",
	content: "One: Alex's birthday is in May.\nTwo: Alex was born in May.",
	form: { name: "record_judgment", description: "Record whether they say the same thing.", input_schema: { type: "object", properties: { same: { type: "boolean" } }, required: ["same"] } },
};
/** A plain red square, 64 by 64. */
const RED = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsEty/SMZxwi+hcEKLNO+FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBK7A0tEEAPIrdYgAAAABJRU5ErkJggg==";

export type Tried = { sees: boolean; forces: boolean };

const CANT_USE_THE_HOUSE = "This model can talk, but it can't use your house. Choose another.";

/**
 * The real thing, made small. It has to use a tool, and then use what came of
 * it: a model that only says it looked doesn't know the number. The same
 * failing is how a companion ends up saying "Done" when nothing was.
 */
export async function tryOut(env: Env, brain: Elsewhere): Promise<Tried> {
	const number = String(1000 + Math.floor(Math.random() * 9000));
	const system = { stable: "You help run a house. Use the tools you have. Never guess what a tool would say.", volatile: "", now: "" };
	const messages: BrainMessage[] = [{ role: "user", content: "What's the number on the key in the blue drawer? Open it and look." }];
	let used = false;
	let said = "";
	for (let round = 0; round < 3; round++) {
		const answer = await think(env, brain, system, messages, [DRAWER]);
		const calls = answer.content.filter((b) => b.type === "tool_use");
		said = answer.content.flatMap((b) => (b.type === "text" ? [String(b.text ?? "")] : [])).join("");
		if (!calls.length) break;
		messages.push(
			{ role: "assistant", content: answer.content },
			{
				role: "user",
				content: calls.map((c) => {
					const right = c.name === DRAWER.name && !answer.garbled?.has(String(c.id)) && (c.input as { colour?: unknown }).colour === "blue";
					used ||= right;
					return { type: "tool_result", tool_use_id: c.id, content: right ? `A brass key with the number ${number} on it.` : "That didn't open. Say which drawer: red, blue or green.", ...(right ? {} : { is_error: true }) };
				}),
			},
		);
	}
	if (!used || !said.replace(/[\s,.]/g, "").includes(number)) throw new Refused(CANT_USE_THE_HOUSE);

	const form = await formElsewhere(env, brain, ANSWER_FORM);
	if (typeof form.input?.same !== "boolean") throw new Refused(CANT_USE_THE_HOUSE);

	// OpenRouter says which models can see. Nobody else does, so it's shown something.
	return { forces: form.forced, sees: brain.service === "openrouter" ? brain.sees : await canSee(env, brain) };
}

async function canSee(env: Env, brain: Elsewhere): Promise<boolean> {
	try {
		const answer = await think(env, { ...brain, sees: true }, { stable: "Answer in one word.", volatile: "", now: "" }, [
			{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: RED } }, { type: "text", text: "What colour is this square?" }] },
		], [DRAWER]);
		return /\bred\b/i.test(answer.content.map((b) => String(b.text ?? "")).join(" "));
	} catch (e) {
		// Turned down because of the picture: it can't see. Anything else is trouble worth saying.
		if (e instanceof BrainTrouble && e.kind === "refused") return false;
		throw e;
	}
}

/** What went wrong, for somebody who's looking at the page where they can put it right. */
function plainly(e: unknown, brain: Elsewhere): never {
	if (!(e instanceof BrainTrouble)) throw e;
	const who = brain.service === "other" ? brain.name : "OpenRouter";
	const says: Partial<Record<typeof e.kind, string>> = {
		key: `${who} didn't accept that key. Copy it again, all of it, or make a new one.`,
		credit: brain.service === "other" ? `The key works, but there's no credit at ${who}. Add some on its website.` : "The key works, but there isn't enough credit on your OpenRouter account, or the key has reached its limit.",
		gone: `${who} doesn't have this model. Check its name, or choose another.`,
		private: "Nobody on OpenRouter runs this model without keeping the messages. Choose another.",
		address: "Nothing at that address answers like an AI service. A right one looks like https://api.example.com/v1.",
	};
	throw new Refused(says[e.kind] ?? e.message);
}

// ── Choosing ────────────────────────────────────────────────────────────────

async function rows(db: SupabaseClient): Promise<Map<string, unknown>> {
	const { data, error } = await db.from("preferences").select("key, value").in("key", [BRAIN_PROVIDER_KEY, BRAIN_MODEL_KEY, PICKS]);
	if (error) throw new Error(`Couldn't read who does the thinking: ${error.message}`);
	return new Map((data ?? []).map((r) => [String(r.key), r.value as unknown]));
}

export type Thinking = {
	service: Brain["service"];
	model: string;
	/** What people call the model, when it was chosen from a list. */
	label?: string;
	/** What to call another service, and where it is. */
	name?: string;
	base?: string;
	sees?: boolean;
	picks: Picks;
	/** Which keys are in, and passed their last test. Never a key. */
	keys: { anthropic: boolean; openrouter: boolean; other: boolean };
};

/** How it stands now. A setting that's gone wrong still shows, so it can be put right. */
export async function thinking(db: SupabaseClient): Promise<Thinking> {
	const [set, health] = await Promise.all([rows(db), readKeyHealth(db)]);
	const p = (set.get(BRAIN_PROVIDER_KEY) ?? {}) as { service?: unknown; name?: unknown; base?: unknown; sees?: unknown };
	const service = p.service === "openrouter" || p.service === "other" ? p.service : "anthropic";
	const model = set.get(BRAIN_MODEL_KEY);
	const ok = (name: string) => health.get(name)?.ok ?? false;
	const picks = (set.get(PICKS) ?? {}) as Picks;
	const pick = service === "other" ? undefined : picks[service];
	return {
		service,
		model: service === "anthropic" ? (isModelId(model) ? model : DEFAULT_BRAIN_MODEL) : text(model),
		...(service === "other" ? { name: text(p.name), base: text(p.base) } : {}),
		...(service === "anthropic" ? {} : { sees: p.sees !== false }),
		...(pick?.label && pick.model === model ? { label: pick.label } : {}),
		// A house that left before its Claude was remembered starts from the usual one, not from nothing.
		picks: service === "anthropic" ? picks : { anthropic: { model: DEFAULT_BRAIN_MODEL }, ...picks },
		keys: { anthropic: ok("ANTHROPIC_API_KEY"), openrouter: ok("OPENROUTER_API_KEY"), other: ok(SERVICE_KEY) },
	};
}

/** Is there something to think with: a service, its key, and a model? */
export const canThink = (t: Thinking): boolean => t.keys[t.service] && !!t.model;

/** The Claude in use as the house moves off it. It may never have been picked here: it came with the house, or from before there was a choice. */
function leaving(set: Map<string, unknown>): Picks {
	const service = ((set.get(BRAIN_PROVIDER_KEY) ?? {}) as { service?: unknown }).service ?? "anthropic";
	const model = set.get(BRAIN_MODEL_KEY);
	const had = (set.get(PICKS) as Picks | undefined)?.anthropic;
	return service === "anthropic" && isModelId(model) && had?.model !== model ? { anthropic: { model } } : {};
}

/** All in one go, so there's never a moment with one company's model and another's address or key. */
async function keep(db: SupabaseClient, provider: object, model: string, picks: Picks, more: { key: string; value: unknown }[] = []): Promise<void> {
	const now = new Date().toISOString();
	const set = await rows(db);
	const { error } = await db.from("preferences").upsert(
		[
			{ key: BRAIN_PROVIDER_KEY, value: provider, updated_at: now },
			{ key: BRAIN_MODEL_KEY, value: model, updated_at: now },
			{ key: PICKS, value: { ...(set.get(PICKS) as Picks | undefined), ...leaving(set), ...picks }, updated_at: now },
			...more.map((r) => ({ ...r, updated_at: now })),
		],
		{ onConflict: "key" },
	);
	if (error) throw new Error(`It works, but it couldn't be saved: ${error.message}`);
}

/** Tries what was chosen, and keeps it if it works. */
export async function choose(env: Env, db: SupabaseClient, given: Record<string, unknown>): Promise<Tried> {
	if (given.service === "anthropic") {
		const models = await listAnthropicModels(await getSecret(env, "ANTHROPIC_API_KEY"));
		// On the first day nobody's asked which Claude. The usual one, or the newest if that's gone.
		const picked = given.model === undefined ? (models.find((m) => m.id === DEFAULT_BRAIN_MODEL) ?? models[0]) : models.find((m) => m.id === given.model);
		if (!picked) throw new Refused("Your Anthropic key can't use that model. Choose another.");
		await keep(db, { service: "anthropic" }, picked.id, { anthropic: { model: picked.id, label: picked.display_name } });
		return { sees: true, forces: true };
	}

	if (given.service === "openrouter") {
		const picked = (await openRouterModels()).find((m) => m.id === given.model);
		if (!picked) throw new Refused("OpenRouter doesn't have that model, or it can't use tools. Choose another.");
		const brain: Elsewhere = { service: "openrouter", model: picked.id, sees: picked.sees, forces: true };
		const tried = await tryOut(env, brain).catch((e: unknown) => plainly(e, brain));
		await keep(db, { service: "openrouter", ...tried }, picked.id, { openrouter: { model: picked.id, label: picked.name } });
		return tried;
	}

	if (given.service === "other") {
		const address = serviceAddress(given.base);
		if (!address.ok) throw new Refused(address.why);
		const { base } = address;
		const model = text(given.model);
		if (!isServiceModel(model)) throw new Refused("Type in the model's name, as the service's website writes it.");
		const name = text(given.name).slice(0, 60) || new URL(base).hostname;
		const pasted = text(given.key);
		const key = pasted || (await keptKeyFor(env, base));
		const brain: Elsewhere = { service: "other", model, name, base, sees: true, forces: true, key };
		const tried = await tryOut(env, brain).catch((e: unknown) => plainly(e, brain));
		const newKey = pasted
			? [await keptRow(env, SERVICE_KEY, together(base, pasted)), { key: `keys.health.${SERVICE_KEY}`, value: { ok: true, tested_at: new Date().toISOString(), detail: `${name} answered.` } }]
			: [];
		await keep(db, { service: "other", name, base, ...tried }, model, { other: { model, name, base } }, newKey);
		return tried;
	}

	throw new Refused("Choose a service first.");
}
