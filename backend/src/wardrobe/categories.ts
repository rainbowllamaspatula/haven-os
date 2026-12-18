/**
 * The Dressing Room's categories, Elle's to edit (7 Nov 2026).
 *
 * They began as a fixed list (rules.ts, 4 Nov). Now they're one row in
 * `preferences` (`wardrobe.categories`), a list of
 * { value, label, icon, kind }. A missing row means the starting list.
 *
 *   - `value` is what a piece stores. It never changes once made, so a rename
 *     is a label change: every piece already in that category follows it
 *     without a write.
 *   - `kind` is what the category IS to Jay: a top, a bottom, shoes… It
 *     drives the suggestion slots, the packing groups, the flat-lay spot and
 *     the Gallery note, so a category Elle adds is suggested like its kind.
 *   - A new category files after the last one of its kind (the grid's order).
 *   - Removing a category that still holds pieces needs a `move_to`: the
 *     pieces move first, then the list saves, so nothing is uncategorised.
 *
 * Pure rules here (tested); the store calls are at the bottom.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SlotName } from "./suggest";

export const CATEGORIES_KEY = "wardrobe.categories";

export const KINDS = ["top", "bottom", "dress", "layer", "shoes", "loungewear", "other"] as const;
export type Kind = (typeof KINDS)[number];

export type Category = { value: string; label: string; icon: string; kind: Kind };

/** Each kind's glyph, for a category Elle adds. */
export const KIND_ICON: Record<Kind, string> = {
	top: "ti-shirt",
	bottom: "ti-hanger",
	dress: "ti-hanger-2",
	layer: "ti-jacket",
	shoes: "ti-shoe",
	loungewear: "ti-moon",
	other: "ti-hanger",
};

/** The starting list: the 4 Nov vocabulary, in the grid's order. */
export const DEFAULT_CATEGORIES: readonly Category[] = [
	{ value: "tshirts", label: "T-shirts", icon: "ti-shirt", kind: "top" },
	{ value: "tops", label: "Tops", icon: "ti-shirt", kind: "top" },
	{ value: "polos", label: "Work polos", icon: "ti-shirt-sport", kind: "top" },
	{ value: "shirts", label: "Shirts", icon: "ti-shirt", kind: "top" },
	{ value: "jumpers", label: "Jumpers & hoodies", icon: "ti-hanger", kind: "layer" },
	{ value: "jeans", label: "Jeans", icon: "ti-hanger", kind: "bottom" },
	{ value: "trousers", label: "Trousers", icon: "ti-hanger", kind: "bottom" },
	{ value: "shorts", label: "Shorts", icon: "ti-hanger", kind: "bottom" },
	{ value: "skirts", label: "Skirts", icon: "ti-hanger", kind: "bottom" },
	{ value: "dresses", label: "Dresses", icon: "ti-hanger-2", kind: "dress" },
	{ value: "playsuits", label: "Playsuits & jumpsuits", icon: "ti-hanger-2", kind: "dress" },
	{ value: "loungewear", label: "Pyjamas & loungewear", icon: "ti-moon", kind: "loungewear" },
	{ value: "jackets", label: "Jackets", icon: "ti-jacket", kind: "layer" },
	{ value: "trainers", label: "Trainers", icon: "ti-shoe", kind: "shoes" },
	{ value: "sandals", label: "Sandals & thongs", icon: "ti-shoe", kind: "shoes" },
	{ value: "boots", label: "Boots", icon: "ti-shoe", kind: "shoes" },
	{ value: "bags", label: "Bags", icon: "ti-shopping-bag", kind: "other" },
	{ value: "accessories", label: "Accessories", icon: "ti-sunglasses", kind: "other" },
	{ value: "jewellery", label: "Jewellery", icon: "ti-diamond", kind: "other" },
	{ value: "socks", label: "Socks", icon: "ti-hanger", kind: "other" },
	{ value: "swimwear", label: "Swimwear", icon: "ti-swimming", kind: "other" },
];

const LABEL_MAX = 40;
const MAX_CATEGORIES = 60;
const VALUE = /^[a-z][a-z0-9-]{0,39}$/;
const ICON = /^ti-[a-z0-9-]{1,40}$/;

/** "Cardigans & wraps" → "cardigans-wraps". */
export function categoryValue(label: string): string {
	return label
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
}

/** Which suggestion slot each kind fills (a dress is worn as the bottom half). */
const SLOT_OF: Partial<Record<Kind, SlotName>> = {
	top: "top",
	bottom: "bottom",
	dress: "bottom",
	layer: "layer",
	shoes: "shoes",
	loungewear: "loungewear",
};

/** The categories in each suggestion slot, from the live list. */
export function slotsFrom(cats: readonly Category[]): Record<SlotName, string[]> {
	const out: Record<SlotName, string[]> = { top: [], bottom: [], shoes: [], layer: [], loungewear: [] };
	for (const c of cats) {
		const slot = SLOT_OF[c.kind];
		if (slot) out[slot].push(c.value);
	}
	return out;
}

/** A stored list, checked: anything malformed falls back to the starting list. */
export function readCategories(raw: unknown): Category[] {
	if (!Array.isArray(raw) || !raw.length || raw.length > MAX_CATEGORIES) return [...DEFAULT_CATEGORIES];
	const out: Category[] = [];
	for (const r of raw) {
		const o = (r ?? {}) as Record<string, unknown>;
		const value = typeof o.value === "string" ? o.value : "";
		const label = typeof o.label === "string" ? o.label.trim() : "";
		const kind = (KINDS as readonly string[]).includes(o.kind as string) ? (o.kind as Kind) : null;
		if (!VALUE.test(value) || !label || label.length > LABEL_MAX || !kind) return [...DEFAULT_CATEGORIES];
		if (out.some((c) => c.value === value)) return [...DEFAULT_CATEGORIES];
		const icon = typeof o.icon === "string" && ICON.test(o.icon) ? o.icon : KIND_ICON[kind];
		out.push({ value, label, icon, kind });
	}
	return out;
}

export type CategoryChange =
	| { action: "add"; label: string; kind: Kind }
	| { action: "edit"; value: string; label?: string; kind?: Kind }
	| { action: "remove"; value: string; move_to?: string };

type Planned =
	| { ok: true; list: Category[]; move?: { from: string; to: string } }
	| { ok: false; error: string; status?: number };

const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function checkLabel(label: unknown, list: Category[], except?: string): string | { error: string } {
	const l = typeof label === "string" ? label.trim().replace(/\s+/g, " ") : "";
	if (!l) return { error: "A category needs a name." };
	if (l.length > LABEL_MAX) return { error: `That name is longer than ${LABEL_MAX} characters.` };
	if (!categoryValue(l)) return { error: "A category's name needs at least one letter or number." };
	const clash = list.find((c) => c.value !== except && sameLabel(c.label, l));
	if (clash) return { error: `There's already a category called "${clash.label}".` };
	return l;
}

/**
 * Plans one change against the current list. `inUse` is how many pieces sit
 * in the category being removed (archived ones too: they're still filed).
 */
export function planChange(list: Category[], body: Record<string, unknown>, inUse = 0): Planned {
	const kindOf = (k: unknown): Kind | null | undefined =>
		k === undefined ? undefined : (KINDS as readonly string[]).includes(k as string) ? (k as Kind) : null;
	const find = (v: unknown) => list.find((c) => c.value === v);

	switch (body.action) {
		case "add": {
			if (list.length >= MAX_CATEGORIES) return { ok: false, error: `That's ${MAX_CATEGORIES} categories, the most the room holds.` };
			const label = checkLabel(body.label, list);
			if (typeof label !== "string") return { ok: false, ...label };
			const kind = kindOf(body.kind) ?? "other";
			if (kindOf(body.kind) === null) return { ok: false, error: `"${String(body.kind)}" isn't a kind.` };
			let value = categoryValue(label);
			if (!/^[a-z]/.test(value)) value = `c-${value}`.slice(0, 40);
			for (let n = 2; list.some((c) => c.value === value); n++) value = `${categoryValue(label).slice(0, 36)}-${n}`;
			// It files beside its own kind (the grid's order), else at the end.
			const fresh: Category = { value, label, icon: KIND_ICON[kind], kind };
			const last = list.map((c) => c.kind).lastIndexOf(kind);
			return { ok: true, list: last < 0 ? [...list, fresh] : [...list.slice(0, last + 1), fresh, ...list.slice(last + 1)] };
		}
		case "edit": {
			const cat = find(body.value);
			if (!cat) return { ok: false, error: "No such category.", status: 404 };
			const next = { ...cat };
			if (body.label !== undefined) {
				const label = checkLabel(body.label, list, cat.value);
				if (typeof label !== "string") return { ok: false, ...label };
				next.label = label;
			}
			const kind = kindOf(body.kind);
			if (kind === null) return { ok: false, error: `"${String(body.kind)}" isn't a kind.` };
			if (kind && kind !== cat.kind) {
				// A glyph that was the old kind's default follows the new kind.
				if (cat.icon === KIND_ICON[cat.kind]) next.icon = KIND_ICON[kind];
				next.kind = kind;
			}
			return { ok: true, list: list.map((c) => (c.value === cat.value ? next : c)) };
		}
		case "remove": {
			const cat = find(body.value);
			if (!cat) return { ok: false, error: "No such category.", status: 404 };
			if (list.length === 1) return { ok: false, error: "The room needs at least one category." };
			const rest = list.filter((c) => c.value !== cat.value);
			if (inUse > 0) {
				const to = find(body.move_to);
				if (!to || to.value === cat.value) {
					return {
						ok: false,
						status: 409,
						error: `${inUse === 1 ? "One piece is" : `${inUse} pieces are`} in ${cat.label}. Pick a category to move ${inUse === 1 ? "it" : "them"} to first.`,
					};
				}
				return { ok: true, list: rest, move: { from: cat.value, to: to.value } };
			}
			return { ok: true, list: rest };
		}
		default:
			return { ok: false, error: "action is add, edit or remove." };
	}
}

// ── The store ───────────────────────────────────────────────────────────────

export async function loadCategories(supabase: SupabaseClient): Promise<Category[]> {
	const { data, error } = await supabase.from("preferences").select("value").eq("key", CATEGORIES_KEY).maybeSingle();
	if (error) throw new Error(`Dressing Room categories: ${error.message}`);
	return data ? readCategories((data as { value: unknown }).value) : [...DEFAULT_CATEGORIES];
}

async function piecesIn(supabase: SupabaseClient, value: string): Promise<number> {
	const { count, error } = await supabase.from("wardrobe_items").select("id", { count: "exact", head: true }).eq("category", value);
	if (error) throw new Error(`Counting the pieces: ${error.message}`);
	return count ?? 0;
}

/** Applies one change: moves pieces first (a removal), then saves the list. */
export async function changeCategories(
	supabase: SupabaseClient,
	body: Record<string, unknown>,
): Promise<{ ok: true; categories: Category[]; moved: number } | { ok: false; error: string; status?: number }> {
	const list = await loadCategories(supabase);
	const inUse = body.action === "remove" && typeof body.value === "string" ? await piecesIn(supabase, body.value) : 0;
	const plan = planChange(list, body, inUse);
	if (!plan.ok) return plan;
	let moved = 0;
	if (plan.move) {
		const { data, error } = await supabase
			.from("wardrobe_items")
			.update({ category: plan.move.to })
			.eq("category", plan.move.from)
			.select("id");
		if (error) throw new Error(`Moving the pieces: ${error.message}`);
		moved = (data ?? []).length;
	}
	const { error } = await supabase.from("preferences").upsert({ key: CATEGORIES_KEY, value: plan.list }, { onConflict: "key" });
	if (error) throw new Error(`Saving the categories: ${error.message}`);
	return { ok: true, categories: plan.list, moved };
}
