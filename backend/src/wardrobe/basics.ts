/**
 * The Basics drawer (7 Nov 2026): socks, knickers, bras — counted, not
 * catalogued. One row per kind of thing and how many she owns, so she knows
 * before buying another multipack, and a trip can pack a count of them.
 * Rules here are pure and tested; the store is at the bottom.
 *
 * On a trip a basic becomes an extra line (kind 'clothing', a qty) that keeps
 * its basic_id, once per trip (trips.ts addToTrip).
 */

import type { SupabaseClient } from "@supabase/supabase-js";

const TABLE = "wardrobe_basics";

export type BasicRow = {
	id: string;
	created_at: string;
	updated_at: string;
	label: string;
	qty: number;
	notes: string | null;
	position: number;
};

export type BasicFields = Partial<Pick<BasicRow, "label" | "qty" | "notes" | "position">>;
type Check = { ok: true; fields: BasicFields } | { ok: false; error: string };

export const BASIC_QTY_MAX = 999;

/** A create (`partial` false: a label) or an edit. */
export function checkBasic(body: Record<string, unknown>, partial: boolean): Check {
	const f: BasicFields = {};
	const has = (k: string) => body[k] !== undefined;
	if (has("label") || !partial) {
		const l = typeof body.label === "string" ? body.label.trim().replace(/\s+/g, " ") : "";
		if (!l) return { ok: false, error: "Name the thing (Socks, Knickers…)." };
		if (l.length > 60) return { ok: false, error: "That name is longer than 60 characters." };
		f.label = l;
	}
	if (has("qty")) {
		const q = Number(body.qty);
		if (!Number.isInteger(q) || q < 0 || q > BASIC_QTY_MAX) return { ok: false, error: `How many is a whole number from 0 to ${BASIC_QTY_MAX}.` };
		f.qty = q;
	}
	if (has("notes")) {
		if (body.notes !== null && typeof body.notes !== "string") return { ok: false, error: "notes must be text." };
		const n = typeof body.notes === "string" ? body.notes.trim() : "";
		if (n.length > 200) return { ok: false, error: "The note is longer than 200 characters." };
		f.notes = n || null;
	}
	if (has("position")) {
		const p = Number(body.position);
		if (!Number.isInteger(p) || p < 0) return { ok: false, error: "position is a whole number." };
		f.position = p;
	}
	if (partial && !Object.keys(f).length) return { ok: false, error: "Nothing to change — label, qty, notes or position." };
	return { ok: true, fields: f };
}

/** How many to pack for a trip: one a day plus a spare, never more than she owns. */
export function packCount(owned: number, days: number): number {
	return Math.max(0, Math.min(owned, Math.max(1, days) + 1, 99));
}

const friendly = (message: string) =>
	/wardrobe_basics_label|duplicate key/.test(message) ? "There's already one with that name in the drawer." : message;

export async function listBasics(db: SupabaseClient): Promise<BasicRow[]> {
	const { data, error } = await db.from(TABLE).select("*").order("position");
	if (error) throw new Error(error.message);
	return ((data ?? []) as BasicRow[]).sort((x, y) => x.position - y.position || x.label.localeCompare(y.label));
}

export async function createBasic(db: SupabaseClient, f: BasicFields): Promise<BasicRow> {
	const all = await listBasics(db);
	const position = f.position ?? all.reduce((m, b) => Math.max(m, b.position), -1) + 1;
	const { data, error } = await db.from(TABLE).insert({ qty: 0, ...f, position }).select("*").single();
	if (error) throw new Error(friendly(error.message));
	return data as BasicRow;
}

export async function updateBasic(db: SupabaseClient, id: string, f: BasicFields): Promise<BasicRow | null> {
	const { data, error } = await db
		.from(TABLE)
		.update({ ...f, updated_at: new Date().toISOString() })
		.eq("id", id)
		.select("*")
		.maybeSingle();
	if (error) throw new Error(friendly(error.message));
	return (data as BasicRow | null) ?? null;
}

export async function deleteBasic(db: SupabaseClient, id: string): Promise<boolean> {
	const { data, error } = await db.from(TABLE).delete().eq("id", id).select("id");
	if (error) throw new Error(error.message);
	return (data ?? []).length > 0;
}
