/**
 * Who does this house's thinking (Any Brain, steps 3 and 4). Two settings: which
 * service (brain.provider) and which of its models (brain.model). No
 * brain.provider row means Anthropic, as every house was before there was a
 * choice, and a house that doesn't offer one never looks (OTHER_BRAINS).
 *
 * On Anthropic a bad or missing model quietly means the default. Anywhere else
 * there's no safe guess: another model is another voice at another price, so
 * the house stops and says so (Elle, 20 Dec 2026).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { BRAIN_MODEL_KEY, DEFAULT_BRAIN_MODEL, brainModel, isModelId } from "../brain-model";
import { OTHER_BRAINS } from "../this-house";
import { serviceAddress } from "./address";
import { BrainTrouble } from "./trouble";

export const BRAIN_PROVIDER_KEY = "brain.provider";

export type Brain =
	| { service: "anthropic"; model: string }
	| {
			service: "openrouter";
			model: string;
			/** It can look at pictures. Found out when it's chosen; not known means yes. */
			sees: boolean;
			/** It lets itself be told which tool to use, as the three forms do. Not known means try. */
			forces: boolean;
	  }
	| {
			/** Anybody else who speaks the OpenAI style (chat.ts). */
			service: "other";
			model: string;
			/** What the owner calls it, and its address, checked (address.ts). */
			name: string;
			base: string;
			sees: boolean;
			forces: boolean;
			/** Only while it's being tried out, before the key is kept. Never saved here. */
			key?: string;
	  };

/** OpenRouter's names: who made it, a slash, and what it's called. */
export const isOpenRouterModel = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9~][a-z0-9._~-]{0,60}\/[a-z0-9][a-z0-9._:@~-]{0,120}$/i.test(v);

/** Everybody else's: any name at all, on one line. */
export const isServiceModel = (v: unknown): v is string => typeof v === "string" && v.length <= 200 && v.trim() === v && /^\P{C}+$/u.test(v);

/** The two settings, made sense of. */
export function brainFrom(provider: unknown, model: unknown): Brain {
	if (provider === undefined || provider === null) return { service: "anthropic", model: isModelId(model) ? model : DEFAULT_BRAIN_MODEL };
	const p = provider as { service?: unknown; sees?: unknown; forces?: unknown; name?: unknown; base?: unknown };
	if (p.service === "anthropic") return { service: "anthropic", model: isModelId(model) ? model : DEFAULT_BRAIN_MODEL };
	if (p.service === "other") {
		const address = serviceAddress(p.base);
		if (!address.ok) throw new BrainTrouble("choice", `${address.why} It's in the Fuse Box, under Identity.`);
		if (!isServiceModel(model)) throw new BrainTrouble("choice", "No model is chosen. Choose one in the Fuse Box, under Identity.");
		const name = typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 60) : new URL(address.base).hostname;
		return { service: "other", model, name, base: address.base, sees: p.sees !== false, forces: p.forces !== false };
	}
	if (p.service !== "openrouter") throw new BrainTrouble("choice", "This house doesn't know the service it was told to think with. Choose again in the Fuse Box, under Identity.");
	if (!isOpenRouterModel(model)) throw new BrainTrouble("choice", "No OpenRouter model is chosen. Choose one in the Fuse Box, under Identity.");
	return { service: "openrouter", model, sees: p.sees !== false, forces: p.forces !== false };
}

async function readChoice(supabase: SupabaseClient): Promise<Brain> {
	// Both at once, so a message asks the database no more than it did.
	const { data, error } = await supabase.from("preferences").select("key, value").in("key", [BRAIN_MODEL_KEY, BRAIN_PROVIDER_KEY]);
	// Not knowing isn't the same as Anthropic: a guess could send the message to the wrong company.
	if (error) throw new BrainTrouble("choice", `The house couldn't look up who does its thinking. Try again in a minute. (${error.message})`);
	const of = (key: string) => (data as { key: string; value: unknown }[]).find((r) => r.key === key)?.value;
	return brainFrom(of(BRAIN_PROVIDER_KEY), of(BRAIN_MODEL_KEY));
}

/** Asked for once a request: a house that offers the choice gives each request settings of its own (homeEnv). */
const known = new WeakMap<Env, Promise<Brain>>();

/** Who's thinking, for this request. */
export function brainOf(env: Env, supabase?: SupabaseClient): Promise<Brain> {
	const db = () => supabase ?? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
	if (!OTHER_BRAINS) return brainModel(db()).then((model): Brain => ({ service: "anthropic", model }));
	let brain = known.get(env);
	if (!brain) {
		brain = readChoice(db());
		known.set(env, brain);
		brain.catch(() => known.delete(env));
	}
	return brain;
}
