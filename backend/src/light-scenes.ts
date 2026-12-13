/**
 * Light scenes made in this house: a name, an icon, and a brightness for each
 * of the chosen lights. They sit beside Home Assistant's own scenes and scripts
 * in the Hearth's quick actions, for a house that would rather set them here.
 *
 * Saved as one preferences row, hearth.scenes. They used to ride the Hearth
 * registry's row, which keeps only Goodnight now; a house that has them there
 * has them moved the first time anything asks (adoptScenes), and before the
 * registry is next saved.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { setLight } from "./home";

export type LightScene = { name: string; icon: string; values: number[] };
export type LightScenes = { scene_lights: string[]; scenes: LightScene[] };

export const SCENES_KEY = "hearth.scenes";
const NONE: LightScenes = { scene_lights: [], scenes: [] };

export function validateLightScenes(value: unknown): { ok: true; value: LightScenes } | { ok: false; error: string } {
	const v = (value ?? {}) as { scene_lights?: unknown; scenes?: unknown };
	const lights = Array.isArray(v.scene_lights) ? v.scene_lights.map((l) => String(l).trim()).filter(Boolean) : [];
	if (!Array.isArray(v.scenes)) return { ok: false, error: "scenes must be a list" };
	// None at all is fine: Home Assistant's own may be enough.
	if (v.scenes.length === 0) return { ok: true, value: { scene_lights: lights, scenes: [] } };
	if (lights.length === 0 || lights.length > 10) return { ok: false, error: "scene_lights needs 1-10 light names" };
	if (new Set(lights).size !== lights.length) return { ok: false, error: "scene_lights has a duplicate name" };
	if (v.scenes.length > 12) return { ok: false, error: "scenes takes at most 12 entries" };
	const scenes: LightScene[] = [];
	const seen = new Set<string>();
	for (const raw of v.scenes as Array<Partial<LightScene>>) {
		const name = typeof raw?.name === "string" ? raw.name.trim() : "";
		if (!name || name.length > 24) return { ok: false, error: "every scene needs a name (1-24 chars)" };
		if (seen.has(name.toLowerCase())) return { ok: false, error: `scene name "${name}" appears twice` };
		seen.add(name.toLowerCase());
		const icon = typeof raw?.icon === "string" && /^ti-[a-z0-9-]+$/.test(raw.icon.trim()) ? raw.icon.trim() : "ti-bulb";
		if (!Array.isArray(raw?.values) || raw.values.length !== lights.length) {
			return { ok: false, error: `scene "${name}" needs exactly ${lights.length} values — one per scene light, in order` };
		}
		const values = raw.values.map(Number);
		if (values.some((n) => !Number.isFinite(n) || n < 0 || n > 100)) return { ok: false, error: `scene "${name}" values must be 0-100` };
		scenes.push({ name, icon, values });
	}
	return { ok: true, value: { scene_lights: lights, scenes } };
}

async function row(supabase: SupabaseClient, key: string): Promise<unknown> {
	const { data, error } = await supabase.from("preferences").select("value").eq("key", key).maybeSingle();
	if (error) throw new Error(`${key} load failed: ${error.message}`);
	return data?.value ?? null;
}

/** The scenes, wherever this house has them. Read fresh, so an edit drives the very next tap. */
export async function loadLightScenes(supabase: SupabaseClient): Promise<LightScenes> {
	const own = await row(supabase, SCENES_KEY);
	if (own !== null) {
		const valid = validateLightScenes(own);
		if (!valid.ok) throw new Error(`${SCENES_KEY} is invalid: ${valid.error}`);
		return valid.value;
	}
	// Before they had a row of their own.
	const old = (await row(supabase, "hearth.registry")) as { scenes?: unknown } | null;
	if (!old || !Array.isArray(old.scenes)) return NONE;
	const valid = validateLightScenes(old);
	return valid.ok ? valid.value : NONE;
}

export async function saveLightScenes(supabase: SupabaseClient, value: LightScenes): Promise<void> {
	const { error } = await supabase.from("preferences").upsert({ key: SCENES_KEY, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
	if (error) throw new Error(`${SCENES_KEY} save failed: ${error.message}`);
}

/** Give old scenes a row of their own. Does nothing once they have one, or if there are none. */
export async function adoptScenes(supabase: SupabaseClient): Promise<void> {
	if ((await row(supabase, SCENES_KEY)) !== null) return;
	const old = await loadLightScenes(supabase);
	if (old.scenes.length) await saveLightScenes(supabase, old);
}

/** Set every light the scene names, at once. Throws if any didn't take. */
export async function setLightScene(env: Env, supabase: SupabaseClient, name: string): Promise<void> {
	const { scene_lights, scenes } = await loadLightScenes(supabase);
	const scene = scenes.find((s) => s.name === name);
	if (!scene) throw new Error(`Unknown scene "${name}".`);
	const results = await Promise.allSettled(scene_lights.map((light, i) => setLight(env, light, scene.values[i])));
	const failed = results.filter((r) => r.status === "rejected").length;
	if (failed) throw new Error(`Scene "${name}": ${failed} of ${scene_lights.length} lights didn't take.`);
}
