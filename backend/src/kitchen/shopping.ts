/**
 * The live shopping list: the Kitchen's own list (kitchen_list) kept in step
 * with the Home Assistant shopping list, which is shared with the rest of the
 * house.
 *
 * The one hard boundary: the Kitchen only ever takes off HA what the Kitchen
 * itself put there (on_ha). Hand-added items — in HA or in the Kitchen — and
 * ticked items are never touched. An item that was already on HA when the
 * Kitchen wanted it is adopted (on_ha false), so it's left alone forever.
 *
 * HA talks through the existing MCP rail (mcp.ts → the official HA MCP
 * server): todo get_items, HassListAddItem, HassListRemoveItem,
 * HassListCompleteItem. Items are matched by their text — that's all the
 * intents speak. The rail is passed in as `HaList` so the sync is testable
 * without a house.
 *
 * Sync never fails the write that triggered it: when HA can't be reached,
 * the Kitchen's own list still updates and the result says so plainly.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { callMcpTool, haServer } from "../mcp";
import { getSecret, SecretReadError } from "../secrets";
import { NO_HOME_ASSISTANT } from "../../../shared/kitchen-list";
import type { WantedLine } from "./rules";
import type { ListRow } from "./store";

export type HaItems = { open: string[]; done: string[] };

export interface HaList {
	items(): Promise<HaItems>;
	add(label: string): Promise<void>;
	remove(label: string): Promise<void>;
	complete(label: string): Promise<void>;
}

/** HA's get_items answer → item names. It has come back as names or as {summary/name, status} objects. */
export function parseHaItems(text: string): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return text
			.split("\n")
			.map((l) => l.replace(/^[-*•]\s*/, "").trim())
			.filter(Boolean);
	}
	const result = (parsed as { result?: unknown })?.result ?? parsed;
	const list = Array.isArray(result) ? result : Array.isArray((result as { items?: unknown })?.items) ? (result as { items: unknown[] }).items : [];
	return list
		.map((x) => (typeof x === "string" ? x : ((x as { summary?: string; name?: string; item?: string })?.summary ?? (x as { name?: string }).name ?? (x as { item?: string }).item ?? "")))
		.map((s) => String(s).trim())
		.filter(Boolean);
}

/**
 * The house's Home Assistant list, or null in a house without one (no address or
 * no token set): then the Kitchen's list is the only one, and nothing has failed.
 * A key that's there but can't be read just now still counts as there, so the
 * failure is said rather than hidden.
 */
export async function shoppingListOf(env: Env, listName: string): Promise<HaList | null> {
	const set = async (name: "HA_MCP_URL" | "HA_TOKEN") =>
		getSecret(env, name).then(
			() => true,
			(e) => e instanceof SecretReadError,
		);
	const [url, token] = await Promise.all([set("HA_MCP_URL"), set("HA_TOKEN")]);
	return url && token ? haShoppingList(env, listName) : null;
}

/** The real list, over the HA MCP rail. Every failure throws with the reason. */
export function haShoppingList(env: Env, listName: string): HaList {
	const call = async (tool: string, args: Record<string, unknown>) => {
		const r = await callMcpTool(await haServer(env), tool, args);
		if (r.is_error) throw new Error(r.content);
		return r.content;
	};
	return {
		async items() {
			const [open, done] = await Promise.all([
				call("todo__get_items", { todo_list: listName, status: "needs_action" }),
				call("todo__get_items", { todo_list: listName, status: "completed" }),
			]);
			return { open: parseHaItems(open), done: parseHaItems(done) };
		},
		add: async (label) => void (await call("HassListAddItem", { item: label, name: listName })),
		remove: async (label) => void (await call("HassListRemoveItem", { item: label, name: listName })),
		complete: async (label) => void (await call("HassListCompleteItem", { item: label, name: listName })),
	};
}

const key = (s: string) => s.trim().toLowerCase();

export type SyncResult = {
	rows: ListRow[];
	/** Open HA items the Kitchen doesn't know — someone's own additions. */
	ha_only: string[];
	added: string[];
	removed: string[];
	ha_ok: boolean;
	ha_error: string | null;
};

/**
 * Bring kitchen_list (and HA) in line with what the Kitchen wants now.
 *  - wanted and not listed → a row, and onto HA unless HA already has it
 *    open (then adopted, on_ha false);
 *  - a row HA shows ticked, or that's gone from HA → done (never re-added
 *    while it's still on HA ticked);
 *  - a done row that's still wanted but HA has cleared → open again, re-added
 *    (ticked and cleared but still short means it's still needed);
 *  - an auto row no longer wanted → removed, and taken off HA only if the
 *    Kitchen put it there and it isn't ticked. Hand rows are never touched.
 */
export async function syncList(supabase: SupabaseClient, wanted: WantedLine[], ha: HaList | null): Promise<SyncResult> {
	const { data, error } = await supabase
		.from("kitchen_list")
		.select("id, item_id, label, reason, detail, ha_uid, on_ha, done, created_at")
		.order("created_at");
	if (error) throw new Error(`The Kitchen couldn't read the shopping list: ${error.message}`);
	const rows = (data ?? []) as ListRow[];

	let haItems: HaItems | null = null;
	let haError: string | null = null;
	if (ha) {
		try {
			haItems = await ha.items();
		} catch (e) {
			haError = (e as Error).message;
		}
	} else {
		haError = NO_HOME_ASSISTANT;
	}
	const open = new Set((haItems?.open ?? []).map(key));
	const done = new Set((haItems?.done ?? []).map(key));
	const now = () => new Date().toISOString();
	const added: string[] = [];
	const removed: string[] = [];

	const haDo = async (fn: () => Promise<void>): Promise<boolean> => {
		if (!ha || !haItems) return false;
		try {
			await fn();
			return true;
		} catch (e) {
			haError ??= (e as Error).message;
			return false;
		}
	};

	// 1. What HA says about rows already listed.
	if (haItems) {
		for (const r of rows) {
			const k = key(r.label);
			if (!r.done && (r.on_ha || r.reason !== "hand") && !open.has(k)) {
				// Ticked in HA, or taken off it by hand: done.
				const up = await supabase.from("kitchen_list").update({ done: true, updated_at: now() }).eq("id", r.id);
				if (up.error) throw new Error(`The Kitchen couldn't update the list: ${up.error.message}`);
				r.done = true;
			}
		}
	}

	const wantedById = new Map(wanted.map((w) => [w.item_id, w]));

	// 2. Auto rows no longer wanted.
	for (const r of rows.filter((x) => x.reason !== "hand" && x.item_id && !wantedById.has(x.item_id))) {
		// The Kitchen put it on HA and it isn't ticked: take it back off. If HA
		// can't be reached, keep the row so the next sync tries again.
		if (!r.done && r.on_ha && !(await haDo(() => ha!.remove(r.label)))) continue;
		const del = await supabase.from("kitchen_list").delete().eq("id", r.id);
		if (del.error) throw new Error(`The Kitchen couldn't update the list: ${del.error.message}`);
		rows.splice(rows.indexOf(r), 1);
		if (!r.done) removed.push(r.label);
	}

	// 3. Wanted lines: new rows, refreshed reasons, cleared-but-still-short.
	for (const w of wanted) {
		const r = rows.find((x) => x.reason !== "hand" && x.item_id === w.item_id);
		const k = key(w.label);
		if (!r) {
			const adopt = open.has(k);
			// The Kitchen's own row FIRST, then Home Assistant. The database allows
			// one automatic line per item (kitchen_list_one_auto_per_item), so when
			// two syncs run at once only one gets its row in, and only that one
			// goes on to add the line to Home Assistant. The other way round, both
			// added it to Home Assistant before either reached the database, and
			// the list showed it twice (audit 4.5, Wave 4).
			const ins = await supabase
				.from("kitchen_list")
				.insert({ item_id: w.item_id, label: w.label, reason: w.reason, detail: w.detail, on_ha: false })
				.select("id, item_id, label, reason, detail, ha_uid, on_ha, done, created_at")
				.single();
			if (ins.error) {
				if ((ins.error as { code?: string }).code === "23505") continue; // another sync is adding this line right now
				throw new Error(`The Kitchen couldn't add to the list: ${ins.error.message}`);
			}
			const row = ins.data as ListRow;
			rows.push(row);
			added.push(w.label);
			// If Home Assistant can't be reached the row stays on_ha false, and the
			// "listed while HA was down" step below puts it there on a later sync.
			if (!adopt && (await haDo(() => ha!.add(w.label)))) {
				const up = await supabase.from("kitchen_list").update({ on_ha: true, updated_at: now() }).eq("id", row.id);
				if (up.error) throw new Error(`The Kitchen couldn't update the list: ${up.error.message}`);
				row.on_ha = true;
				open.add(k);
			}
			continue;
		}
		const patch: Partial<ListRow> = {};
		// The item was renamed: the line follows it, on HA too when the Kitchen
		// put it there. A line adopted from her own HA entry keeps her wording,
		// and one on HA while HA is down waits for the next sync.
		const was = key(r.label);
		const adopted = !r.on_ha && haItems !== null && open.has(was);
		if (r.label !== w.label && !r.done && !adopted && (!r.on_ha || haItems)) {
			if (r.on_ha) {
				if (!(await haDo(() => ha!.remove(r.label)))) continue;
				open.delete(was);
				patch.on_ha = open.has(k) ? false : await haDo(() => ha!.add(w.label));
				if (patch.on_ha) open.add(k);
			}
			patch.label = w.label;
		}
		if (r.reason !== w.reason) patch.reason = w.reason;
		if (r.detail !== w.detail) patch.detail = w.detail;
		if (r.done && haItems && !done.has(k) && !open.has(k)) {
			// Ticked, then cleared off HA, and still short: it's needed again.
			const put = await haDo(() => ha!.add(w.label));
			patch.done = false;
			patch.on_ha = put;
			added.push(w.label);
		} else if (!r.done && !r.on_ha && haItems && !open.has(key(patch.label ?? r.label)) && r.reason !== "hand") {
			// Listed while HA was down: put it there now.
			if (await haDo(() => ha!.add(w.label))) patch.on_ha = true;
		}
		if (Object.keys(patch).length) {
			const up = await supabase.from("kitchen_list").update({ ...patch, updated_at: now() }).eq("id", r.id);
			if (up.error) throw new Error(`The Kitchen couldn't update the list: ${up.error.message}`);
			Object.assign(r, patch);
		}
	}

	const known = new Set(rows.map((r) => key(r.label)));
	return {
		rows,
		ha_only: (haItems?.open ?? []).filter((l) => !known.has(key(l))),
		added,
		removed,
		ha_ok: haItems !== null && haError === null,
		ha_error: haError,
	};
}

/** "Oat  milk " and "oat milk" are the same thing to buy. */
const sameThing = (a: string, b: string) => key(a).replace(/\s+/g, " ") === key(b).replace(/\s+/g, " ");

export type AddResult = {
	/** The list as it was found, brought in step first: a line ticked in HA isn't on it any more. */
	sync: SyncResult;
	/** It was there already, so nothing was added: the line as it stands. */
	already: { label: string; reason: string } | null;
	row: ListRow | null;
	ha_ok: boolean;
	ha_error: string | null;
};

export type AddAllResult = {
	sync: SyncResult;
	/** What went on, in the order asked for. */
	rows: ListRow[];
	/** What was there already, so wasn't added. */
	already: { label: string; reason: string }[];
	/** More than this house puts on in one go (LIST_AT_ONCE): these aren't on. */
	left: string[];
	ha_ok: boolean;
	ha_error: string | null;
};

/**
 * Put several things on by hand, each once. The list is brought in step once for all of them: one at a
 * time, two things in one message took 57 outside calls, and Cloudflare's free plan stops at 50 (23 Dec 2026).
 * `most` only counts with Home Assistant, which has to be told about each thing separately.
 */
export async function addAll(supabase: SupabaseClient, labels: string[], want: WantedLine[], ha: HaList | null, most = Infinity): Promise<AddAllResult> {
	const asked = labels.map((l) => l.trim()).filter((l, i, all) => l && all.findIndex((x) => sameThing(x, l)) === i);
	if (!asked.length) throw new Error("What should go on the list?");
	const sync = await syncList(supabase, want, ha);
	const already: AddAllResult["already"] = [];
	const missing: string[] = [];
	for (const label of asked) {
		const there = sync.rows.find((r) => !r.done && sameThing(r.label, label));
		const theirs = there ? null : sync.ha_only.find((l) => sameThing(l, label));
		if (there || theirs) already.push({ label: there?.label ?? theirs!, reason: there?.reason ?? "hand" });
		else missing.push(label);
	}
	const now = ha ? missing.slice(0, most) : missing;
	const left = missing.slice(now.length);
	if (!now.length) return { sync, rows: [], already, left, ha_ok: true, ha_error: null };
	const r = await addHands(supabase, now, ha);
	sync.rows.push(...r.rows);
	if (!r.ha_ok) Object.assign(sync, { ha_ok: false, ha_error: r.ha_error });
	return { sync, already, left, ...r };
}

/** Put a thing on by hand, once. The same thing twice is one line, whoever asks (20 Dec 2026: the double oat milk). */
export async function addOnce(supabase: SupabaseClient, label: string, want: WantedLine[], ha: HaList | null): Promise<AddResult> {
	const { sync, rows, already, ha_ok, ha_error } = await addAll(supabase, [label], want, ha);
	return { sync, already: already[0] ?? null, row: rows[0] ?? null, ha_ok, ha_error };
}

/** Hand-added lines: onto HA, and on the Kitchen's list in one write. Never auto-removed. */
async function addHands(supabase: SupabaseClient, labels: string[], ha: HaList | null) {
	let haError: string | null = null;
	const lines: { item_id: null; label: string; reason: "hand"; detail: string; on_ha: boolean }[] = [];
	for (const label of labels.map((l) => l.trim().slice(0, 120))) {
		let onHa = false;
		if (ha) {
			try {
				await ha.add(label);
				onHa = true;
			} catch (e) {
				haError ??= (e as Error).message;
			}
		}
		lines.push({ item_id: null, label, reason: "hand", detail: "", on_ha: onHa });
	}
	const { data, error } = await supabase
		.from("kitchen_list")
		.insert(lines)
		.select("id, item_id, label, reason, detail, ha_uid, on_ha, done, created_at");
	if (error) throw new Error(`The Kitchen couldn't add to the list: ${error.message}`);
	return { rows: (data ?? []) as ListRow[], ha_ok: haError === null, ha_error: haError };
}

/** A hand-added line: on the Kitchen's list and onto HA. Never auto-removed. */
export async function addHand(supabase: SupabaseClient, label: string, ha: HaList | null) {
	if (!label.trim()) throw new Error("What should go on the list?");
	const { rows, ha_ok, ha_error } = await addHands(supabase, [label], ha);
	return { row: rows[0], ha_ok, ha_error };
}

/**
 * Tick a line off: completed in HA (so it shows ticked there too) and done
 * here. A HA-only item (no Kitchen row) is ticked in HA alone.
 */
export async function tick(supabase: SupabaseClient, ref: { id?: string; label?: string }, ha: HaList | null) {
	let label = ref.label?.trim() ?? "";
	if (ref.id) {
		const { data, error } = await supabase.from("kitchen_list").select("label").eq("id", ref.id).maybeSingle();
		if (error) throw new Error(`The Kitchen couldn't read the list: ${error.message}`);
		if (!data) throw new Error("That line isn't on the list any more.");
		label = (data as { label: string }).label;
	}
	if (!label) throw new Error("Which line?");
	let haError: string | null = null;
	if (ha) {
		try {
			await ha.complete(label);
		} catch (e) {
			haError = (e as Error).message;
		}
	}
	if (ref.id) {
		const up = await supabase.from("kitchen_list").update({ done: true, updated_at: new Date().toISOString() }).eq("id", ref.id);
		if (up.error) throw new Error(`The Kitchen couldn't update the list: ${up.error.message}`);
	}
	return { label, ha_ok: haError === null, ha_error: haError };
}
