// ── Which Claude Jay thinks with (24 Oct 2026) ─────────────────────────────
//
// The Front Room brain's model, chosen in the Fuse Box Identity circuit from
// the models the Anthropic key can actually reach (the Models API), so the
// list is reality rather than a hardcoded guess. One preferences row; no row
// means the default. Only the Front Room brain follows it: voice rendering,
// the gallery and the Haiku helpers keep their own fixed models.

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "./http";

export const BRAIN_MODEL_KEY = "brain.model";
export const DEFAULT_BRAIN_MODEL = "claude-sonnet-4-6";

export type AnthropicModel = { id: string; display_name: string; created_at: string };

/** A model id worth sending: claude-ish, no spaces, sane length. */
export function isModelId(v: unknown): v is string {
	return typeof v === "string" && /^[a-z0-9][a-z0-9._:@-]{2,99}$/i.test(v);
}

/**
 * The brain's model for this exchange. A missing row means the default; a
 * failed read or a malformed value also means the default — Jay never goes
 * quiet over a settings hiccup.
 */
export async function brainModel(supabase: SupabaseClient): Promise<string> {
	const { data, error } = await supabase
		.from("preferences")
		.select("value")
		.eq("key", BRAIN_MODEL_KEY)
		.maybeSingle();
	if (error) {
		console.error("brain.model read failed:", error.message);
		return DEFAULT_BRAIN_MODEL;
	}
	return isModelId(data?.value) ? data.value : DEFAULT_BRAIN_MODEL;
}

/**
 * Every model the key can use, newest first (the API's own order), walking
 * the pages until has_more is false. Throws with the API's words on failure.
 */
export async function listAnthropicModels(apiKey: string): Promise<AnthropicModel[]> {
	const out: AnthropicModel[] = [];
	let after: string | null = null;
	for (let page = 0; page < 10; page++) {
		const url = new URL("https://api.anthropic.com/v1/models");
		url.searchParams.set("limit", "1000");
		if (after) url.searchParams.set("after_id", after);
		const res = await fetchWithTimeout(
			url.toString(),
			{ headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } },
			{ service: "anthropic" },
		);
		if (!res.ok) throw new Error(`Anthropic models ${res.status}: ${await res.text()}`);
		const body = (await res.json()) as {
			data?: { id?: unknown; display_name?: unknown; created_at?: unknown }[];
			has_more?: boolean;
			last_id?: string | null;
		};
		for (const m of body.data ?? []) {
			if (!isModelId(m.id)) continue;
			out.push({
				id: m.id,
				display_name: typeof m.display_name === "string" && m.display_name ? m.display_name : m.id,
				created_at: typeof m.created_at === "string" ? m.created_at : "",
			});
		}
		if (!body.has_more || !body.last_id) break;
		after = body.last_id;
	}
	return out;
}
