/**
 * Setting a house up, once it has a database: a password, the rooms, a key at a
 * time, and who lives here. Before that it's first-day.ts.
 *
 * Every step is kept as it's done, so closing the page loses nothing: the owner
 * comes back to the step they'd got to. The house isn't set up until the last
 * one. Only then does the password become the house's, and these addresses close.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE_ROOMS } from "../../shared/house-rooms";
import { ROOM_IDS, factsOf } from "../../shared/rooms";
import { saveKey, testKey } from "./fusebox-keys";
import { forgetKey } from "./house-keys";
import { addRoom, catchUp, removeRoom, roomsIn } from "./house-rooms";
import { fetchWithTimeout } from "./http";
import { validateIdentityProfile } from "./identity";
import { recordKeyHealth, readKeyHealth } from "./key-health";
import { NOT_OWNER, isOwner, isOwnerHere, ownerPass } from "./owner";
import type { HouseRequest } from "./routes/door";
import { handleNotionCircuit } from "./routes/fusebox/notion";
import { getSecret } from "./secrets";
import { hashPassword, loadStoredPassword, markSetUp, type StoredPassword } from "./setup";

const PROGRESS = "setup.progress";

/** Things a companion can do that aren't a room, and cost a key all the same. */
export const EXTRAS = [
	{ id: "memory", key: "OPENROUTER_API_KEY" },
	{ id: "voice", key: "ELEVENLABS_API_KEY" },
] as const;
type Extra = (typeof EXTRAS)[number]["id"];

type Progress = {
	password?: StoredPassword;
	rooms?: string[];
	extras?: Extra[];
	/** The keys they'll add another day, by the first key of each. */
	later?: string[];
	/** They've been through their Notion databases, or left them for later. */
	notion?: boolean;
};

async function progressOf(db: SupabaseClient): Promise<Progress> {
	const { data, error } = await db.from("preferences").select("value").eq("key", PROGRESS).maybeSingle();
	if (error) throw new Error(`Couldn't read how far you'd got: ${error.message}`);
	return (data?.value as Progress | null) ?? {};
}
async function put(db: SupabaseClient, key: string, value: unknown): Promise<void> {
	const { error } = await db.from("preferences").upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
	if (error) throw new Error(`Couldn't save that: ${error.message}`);
}

// ── Which keys ──────────────────────────────────────────────────────────────

/** One thing to ask for: a key, or two that are only any good together (an address and its token). */
export type Ask = { id: string; keys: string[]; rooms: string[]; extra?: Extra; must: boolean };

/** What a room in the drawer needs: its own, and what's inside it. */
const needsOf = (room: string): string[][] =>
	ROOM_IDS.map(factsOf)
		.filter((f) => (f.rows as readonly string[]).includes(room) || f.inside === room)
		.flatMap((f) => (f.needs ?? []) as readonly (readonly string[])[])
		.map((group) => [...group]);

/** Anthropic first, because nothing works without it. Then only what these rooms and extras need, each once. */
export function asksFor(rooms: readonly string[], extras: readonly string[]): Ask[] {
	const asks: Ask[] = [{ id: "ANTHROPIC_API_KEY", keys: ["ANTHROPIC_API_KEY"], rooms: [], must: true }];
	for (const e of EXTRAS) if (extras.includes(e.id)) asks.push({ id: e.key, keys: [e.key], rooms: [], extra: e.id, must: false });
	for (const room of HOUSE_ROOMS) {
		if (!rooms.includes(room.id)) continue;
		for (const keys of needsOf(room.id)) {
			const had = asks.find((a) => a.id === keys[0]);
			if (!had) asks.push({ id: keys[0], keys, rooms: [room.id], must: false });
			else if (!had.rooms.includes(room.id)) had.rooms.push(room.id);
		}
	}
	return asks;
}

export type At = "password" | "rooms" | "keys" | "notion" | "names";
async function whereTheyAre(db: SupabaseClient) {
	const [p, health] = await Promise.all([progressOf(db), readKeyHealth(db)]);
	const asks = asksFor(p.rooms ?? [], p.extras ?? []).map((a) => ({
		...a,
		done: a.keys.every((k) => health.get(k)?.ok),
		later: !a.must && !!p.later?.includes(a.id),
	}));
	const next = asks.find((a) => !a.done && !a.later);
	const notion = asks.some((a) => a.id === "NOTION_TOKEN" && a.done);
	const at: At = !p.password ? "password" : !p.rooms ? "rooms" : next ? "keys" : notion && !p.notion ? "notion" : "names";
	return { at, password: !!p.password, rooms: p.rooms ?? null, extras: p.extras ?? [], asks, voice: asks.some((a) => a.extra === "voice" && a.done) };
}

// ── The steps ───────────────────────────────────────────────────────────────

/** Something the owner can put right, in words for them. */
class Refused extends Error {}
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

async function choosePassword(db: SupabaseClient, given: unknown): Promise<void> {
	const password = typeof given === "string" ? given : "";
	if (password.length < 8) throw new Refused("The password needs at least 8 characters.");
	if (password.length > 200) throw new Refused("That password is too long. Keep it under 200 characters.");
	await put(db, PROGRESS, { ...(await progressOf(db)), password: await hashPassword(password) } satisfies Progress);
}

/** Puts in the rooms they picked, and takes out any they've changed their mind about. */
export async function settleRooms(db: SupabaseClient, picked: readonly string[]): Promise<void> {
	await catchUp(db);
	const here = await roomsIn(db);
	for (const { id } of HOUSE_ROOMS) {
		if (picked.includes(id)) await addRoom(db, id);
		else if (here.has(id)) await removeRoom(db, id);
	}
}

async function chooseRooms(db: SupabaseClient, body: Record<string, unknown>): Promise<void> {
	const rooms = HOUSE_ROOMS.map((r) => r.id).filter((id) => list(body.rooms).includes(id));
	const extras = EXTRAS.map((e) => e.id).filter((id) => list(body.extras).includes(id));
	await settleRooms(db, rooms);
	// Picking again is a fresh start on what was put off: a key left for later may be wanted now.
	await put(db, PROGRESS, { ...(await progressOf(db)), rooms, extras, later: [] } satisfies Progress);
}

/** The Fuse Box says what a service answered, number and all. That's no help to somebody on their first day. */
const plainly = (detail: string): string => {
	const who = /^(.+?) answered (?:401|403)\b/.exec(detail)?.[1];
	if (who) return `${who} didn't accept that key. Copy it again, all of it, or make a new one.`;
	return /rejected the token/.test(detail) ? "Home Assistant didn't accept that token. Copy it again, all of it, or make a new one." : detail;
};

/** Keeps a key only if it works. One that doesn't is taken out again, and it says why. */
async function tryKeys(env: Env, db: SupabaseClient, body: Record<string, unknown>): Promise<string> {
	const p = await progressOf(db);
	const ask = asksFor(p.rooms ?? [], p.extras ?? []).find((a) => a.id === body.id);
	if (!ask) throw new Refused("That key isn't one your house needs.");
	const values = (body.values ?? {}) as Record<string, unknown>;
	if (ask.keys.some((k) => !text(values[k]))) throw new Refused(ask.keys.length > 1 ? "Fill in both boxes first." : "Paste the key first.");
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
	if (p.later?.includes(ask.id)) await put(db, PROGRESS, { ...p, later: p.later.filter((id) => id !== ask.id) } satisfies Progress);
	return tested.detail;
}

async function leaveForLater(db: SupabaseClient, id: unknown): Promise<void> {
	const p = await progressOf(db);
	const ask = asksFor(p.rooms ?? [], p.extras ?? []).find((a) => a.id === id);
	if (!ask || ask.must) throw new Refused("Your house can't open without this one.");
	await put(db, PROGRESS, { ...p, later: [...new Set([...(p.later ?? []), ask.id])] } satisfies Progress);
}

async function voices(env: Env): Promise<{ id: string; name: string }[]> {
	const res = await fetchWithTimeout("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": await getSecret(env, "ELEVENLABS_API_KEY") } }, { service: "elevenlabs", timeoutMs: 15_000 });
	if (!res.ok) throw new Refused(`ElevenLabs didn't send its list of voices (it answered ${res.status}). You can choose one later in the Fuse Box.`);
	const said = (await res.json()) as { voices?: { voice_id?: string; name?: string }[] };
	return (said.voices ?? []).filter((v) => v.voice_id).map((v) => ({ id: String(v.voice_id), name: v.name || "(no name)" }));
}

/** The last step. Who lives here goes in first and the password last, because that's what opens the house. */
async function finish(db: SupabaseClient, body: Record<string, unknown>): Promise<void> {
	const at = await whereTheyAre(db);
	const p = await progressOf(db);
	if (!p.password || !p.rooms) throw new Refused("There's a step before this one. Reload the page and it'll take you there.");
	if (at.asks.some((a) => a.must && !a.done)) throw new Refused("Your house can't open without its Anthropic key.");
	const prompt = text(body.static_prompt);
	if (!prompt) throw new Refused("Write something about who your companion is. You can change it later.");
	const who = validateIdentityProfile(body);
	if (!who.ok) throw new Refused(who.error);

	await put(db, "identity.profile", who.profile);
	const { error } = await db.rpc("save_prompt_version", { p_content: prompt, p_note: "v1 — first-run wizard" });
	if (error) throw new Error(`Couldn't save who your companion is: ${error.message}`);
	const voice = text(body.voice_id);
	if (voice) await put(db, "identity.voice", { voice_id: voice, model_id: "eleven_v3" });

	if (await loadStoredPassword(db)) throw new Refused("This house has been set up already.");
	await put(db, "auth.password", p.password);
	await markSetUp(db);
	// The password's scrambled form has no business being in two places.
	await db.from("preferences").delete().eq("key", PROGRESS);
}

// ── The addresses ───────────────────────────────────────────────────────────

// Never a 401: the app takes one to mean it's been logged out, and reloads (frontend api.ts).
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** While the house isn't set up (index.ts asks only then). Null for anything that isn't a step. */
export async function movingIn(request: Request, url: URL, env: Env, db: SupabaseClient): Promise<Response | null> {
	const what = /^\/api\/setup\/([a-z/]+)$/.exec(url.pathname)?.[1];
	if (!what) return null;
	const how = `${request.method} ${what}`;
	try {
		if (how === "POST owner") {
			const given = (await request.json().catch(() => null)) as { session_secret?: unknown } | null;
			if (!isOwner(env, given?.session_secret)) return json({ ok: false, error: NOT_OWNER }, 403);
			return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store", "Set-Cookie": await ownerPass(env) } });
		}
		const owner = await isOwnerHere(request, env);
		if (how === "GET status") return json({ ok: true, setup_required: true, owner, ...(owner ? await whereTheyAre(db) : {}) });
		if (!owner) return json({ ok: false, error: NOT_OWNER }, 403);

		// Choosing their Notion databases is the Fuse Box's own page, opened from here.
		if (/^notion(\/(save|databases|columns))?$/.test(what)) {
			const there = new URL(url);
			there.pathname = `/api/fusebox/${what}`;
			const said = await handleNotionCircuit(new Request(there, request) as HouseRequest, there, env, db, {});
			return said && json(await said.json(), said.status);
		}
		if (how === "GET voices") return json({ ok: true, voices: await voices(env) });
		if (request.method !== "POST") return null;

		const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
		let detail: string | undefined;
		if (what === "password") await choosePassword(db, body.password);
		else if (what === "rooms") await chooseRooms(db, body);
		else if (what === "keys") detail = await tryKeys(env, db, body);
		else if (what === "later") await leaveForLater(db, body.id);
		else if (what === "notion/done") await put(db, PROGRESS, { ...(await progressOf(db)), notion: true } satisfies Progress);
		else if (what === "finish") {
			await finish(db, body);
			return json({ ok: true });
		} else return null;
		return json({ ok: true, detail, ...(await whereTheyAre(db)) });
	} catch (err) {
		if (err instanceof Refused) return json({ ok: false, error: err.message }, 400);
		console.error("setting the house up:", err instanceof Error ? err.message : err);
		return json({ ok: false, error: err instanceof Error ? err.message : "Something went wrong. Nothing is lost: try again in a moment." }, 502);
	}
}
