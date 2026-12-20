/**
 * The keys a house needs, as things to ask its owner for: which, what for, and
 * keeping one only if it works. The setup wizard asks on the first day
 * (moving-in.ts), and the Fuse Box's Keys page afterwards, for whatever is
 * still waiting: one that was skipped, a room added since, or a new version's.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE_ROOMS } from "../../shared/house-rooms";
import { ROOM_IDS, factsOf } from "../../shared/rooms";
import { BRAIN_PROVIDER_KEY } from "./brain/choice";
import { forgetKey } from "./house-keys";
import { roomsIn } from "./house-rooms";
import { readKeyHealth, recordKeyHealth } from "./key-health";

/** Things a companion can do that aren't a room, and cost a key all the same. */
export const EXTRAS = [
	{ id: "memory", key: "OPENROUTER_API_KEY" },
	{ id: "voice", key: "ELEVENLABS_API_KEY" },
] as const;
export type Extra = (typeof EXTRAS)[number]["id"];

/** One thing to ask for: a key, or two that are only any good together (an address and its token). */
export type Ask = { id: string; keys: string[]; rooms: string[]; extra?: Extra };

/** Something the owner can put right, in words for them. */
export class Refused extends Error {}
export const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** What a room in the drawer needs: its own, and what's inside it. */
const needsOf = (room: string): string[][] =>
	ROOM_IDS.map(factsOf)
		.filter((f) => (f.rows as readonly string[]).includes(room) || f.inside === room)
		.flatMap((f) => (f.needs ?? []) as readonly (readonly string[])[])
		.map((group) => [...group]);

/** Only what these rooms and extras need, each once. What the companion thinks with is a choice of its own (brain-picker.ts). */
export function asksFor(rooms: readonly string[], extras: readonly string[]): Ask[] {
	const asks: Ask[] = [];
	for (const e of EXTRAS) if (extras.includes(e.id)) asks.push({ id: e.key, keys: [e.key], rooms: [], extra: e.id });
	for (const room of HOUSE_ROOMS) {
		if (!rooms.includes(room.id)) continue;
		for (const keys of needsOf(room.id)) {
			const had = asks.find((a) => a.id === keys[0]);
			if (!had) asks.push({ id: keys[0], keys, rooms: [room.id] });
			else if (!had.rooms.includes(room.id)) had.rooms.push(room.id);
		}
	}
	return asks;
}

// ── Waiting ─────────────────────────────────────────────────────────────────

/** Keys somebody meant to add, or a new version brought, that no room accounts for. By name. */
const WANTED = "keys.wanted";

async function wantedKeys(db: SupabaseClient): Promise<string[]> {
	const { data, error } = await db.from("preferences").select("value").eq("key", WANTED).maybeSingle();
	if (error) throw new Error(`Couldn't read which keys are waiting: ${error.message}`);
	return Array.isArray(data?.value) ? data.value.filter((v: unknown): v is string => typeof v === "string") : [];
}

export async function wantKeys(db: SupabaseClient, names: readonly string[]): Promise<void> {
	const had = await wantedKeys(db);
	const all = [...new Set([...had, ...names])];
	if (all.length === had.length) return;
	const { error } = await db.from("preferences").upsert({ key: WANTED, value: all, updated_at: new Date().toISOString() }, { onConflict: "key" });
	if (error) throw new Error(`Couldn't note which keys are waiting: ${error.message}`);
}

/** What this house could use and hasn't got. One that's in and failing isn't waiting: the Keys page says that of it. */
export async function waitingKeys(db: SupabaseClient): Promise<Ask[]> {
	const [here, wanted, health, thinks] = await Promise.all([roomsIn(db), wantedKeys(db), readKeyHealth(db), db.from("preferences").select("value").eq("key", BRAIN_PROVIDER_KEY).maybeSingle()]);
	if (thinks.error) throw new Error(`Couldn't read which keys are waiting: ${thinks.error.message}`);
	const asks = asksFor([...here], EXTRAS.filter((e) => wanted.includes(e.key)).map((e) => e.id));
	for (const name of wanted) if (!asks.some((a) => a.keys.includes(name))) asks.push({ id: name, keys: [name], rooms: [] });
	// A house that chose another service has no use for Anthropic's key. One that hasn't chosen can't think without it.
	const service = (thinks.data?.value as { service?: unknown } | null | undefined)?.service ?? "anthropic";
	if (service === "anthropic") asks.unshift({ id: "ANTHROPIC_API_KEY", keys: ["ANTHROPIC_API_KEY"], rooms: [] });
	return asks.filter((a) => !a.keys.every((k) => health.has(k)));
}

// ── Adding one ──────────────────────────────────────────────────────────────

/** The Fuse Box says what a service answered, number and all. That's no help to somebody on their first day. */
const plainly = (detail: string): string => {
	const who = /^(.+?) answered (?:401|403)\b/.exec(detail)?.[1];
	if (who) return `${who} didn't accept that key. Copy it again, all of it, or make a new one.`;
	return /rejected the token/.test(detail) ? "Home Assistant didn't accept that token. Copy it again, all of it, or make a new one." : detail;
};

/** Keeps a key only if it works. One that doesn't is taken out again, and it says why. */
export async function keepIfItWorks(env: Env, db: SupabaseClient, ask: Ask, given: unknown): Promise<string> {
	const values = (given ?? {}) as Record<string, unknown>;
	if (ask.keys.some((k) => !text(values[k]))) throw new Refused(ask.keys.length > 1 ? "Fill in both boxes first." : "Paste the key first.");
	// Fetched here: the panel's list of keys comes from the rooms, and the rooms have a page that uses this.
	const { saveKey, testKey } = await import("./fusebox-keys");
	for (const k of ask.keys) {
		const saved = await saveKey(env, db, k, values[k]);
		if (!saved.ok) throw new Refused(saved.error);
	}
	const tested = await testKey(env, ask.keys[0]);
	if (!tested.ok) {
		for (const k of ask.keys) await forgetKey(db, k);
		throw new Refused(plainly(tested.detail));
	}
	for (const k of ask.keys) await recordKeyHealth(db, k, true, tested.detail);
	return tested.detail;
}
