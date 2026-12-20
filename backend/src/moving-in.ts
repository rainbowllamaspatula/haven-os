/**
 * Setting a house up, once it has a database: a password, the rooms, what the
 * companion thinks with, a key at a time, and who lives here. Before that it's first-day.ts.
 *
 * Every step is kept as it's done, so closing the page loses nothing: the owner
 * comes back to the step they'd got to. The house isn't set up until the last
 * one. Only then does the password become the house's, and these addresses close.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { HOUSE_ROOMS } from "../../shared/house-rooms";
import { canThink, thinking } from "./brain-picker";
import { EXTRAS, Refused, asksFor, keepIfItWorks, text, wantKeys, type Extra } from "./house-asks";
import { addRoom, catchUp, removeRoom, roomsIn } from "./house-rooms";
import { fetchWithTimeout } from "./http";
import { validateIdentityProfile } from "./identity";
import { readKeyHealth } from "./key-health";
import { isOwner, isOwnerHere, notOwner, ownerPass } from "./owner";
import type { HouseRequest } from "./routes/door";
import { handleBrain } from "./routes/fusebox/brain";
import { handleNotionCircuit } from "./routes/fusebox/notion";
import { getSecret } from "./secrets";
import { hashPassword, loadStoredPassword, markSetUp, type StoredPassword } from "./setup";

const PROGRESS = "setup.progress";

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

// ── Where they've got to ────────────────────────────────────────────────────

export type At = "password" | "rooms" | "brain" | "keys" | "notion" | "names";
async function whereTheyAre(db: SupabaseClient) {
	const [p, health, brain] = await Promise.all([progressOf(db), readKeyHealth(db), thinking(db)]);
	const thinks = canThink(brain);
	// OpenRouter's key is the memories' too. If it's what the companion thinks with, it's in already.
	const inAlready = thinks && brain.service === "openrouter" ? "OPENROUTER_API_KEY" : null;
	const asks = asksFor(p.rooms ?? [], p.extras ?? []).filter((a) => a.id !== inAlready).map((a) => ({
		...a,
		done: a.keys.every((k) => health.get(k)?.ok),
		later: !!p.later?.includes(a.id),
	}));
	const next = asks.find((a) => !a.done && !a.later);
	const notion = asks.some((a) => a.id === "NOTION_TOKEN" && a.done);
	const at: At = !p.password ? "password" : !p.rooms ? "rooms" : !thinks ? "brain" : next ? "keys" : notion && !p.notion ? "notion" : "names";
	return { at, password: !!p.password, rooms: p.rooms ?? null, extras: p.extras ?? [], thinks, asks, voice: asks.some((a) => a.extra === "voice" && a.done) };
}

// ── The steps ───────────────────────────────────────────────────────────────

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

async function tryKeys(env: Env, db: SupabaseClient, body: Record<string, unknown>): Promise<string> {
	const p = await progressOf(db);
	const ask = asksFor(p.rooms ?? [], p.extras ?? []).find((a) => a.id === body.id);
	if (!ask) throw new Refused("That key isn't one your house needs.");
	const detail = await keepIfItWorks(env, db, ask, body.values);
	if (p.later?.includes(ask.id)) await put(db, PROGRESS, { ...p, later: p.later.filter((id) => id !== ask.id) } satisfies Progress);
	return detail;
}

async function leaveForLater(db: SupabaseClient, id: unknown): Promise<void> {
	const p = await progressOf(db);
	const ask = asksFor(p.rooms ?? [], p.extras ?? []).find((a) => a.id === id);
	if (!ask) throw new Refused("That key isn't one your house needs.");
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
	if (!at.thinks) throw new Refused("Your companion has nothing to think with yet. Reload the page and it'll take you to that step.");
	const prompt = text(body.static_prompt);
	if (!prompt) throw new Refused("Write something about who your companion is. You can change it later.");
	const who = validateIdentityProfile(body);
	if (!who.ok) throw new Refused(who.error);

	await put(db, "identity.profile", who.profile);
	const { error } = await db.rpc("save_prompt_version", { p_content: prompt, p_note: "v1 — first-run wizard" });
	if (error) throw new Error(`Couldn't save who your companion is: ${error.message}`);
	const voice = text(body.voice_id);
	if (voice) await put(db, "identity.voice", { voice_id: voice, model_id: "eleven_v3" });

	// A room's keys wait for as long as the room's here. These two have no room to remember them by.
	await wantKeys(db, at.asks.filter((a) => a.extra && !a.done).flatMap((a) => a.keys));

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
			if (!isOwner(env, given?.session_secret)) return json({ ok: false, error: notOwner(env) }, 403);
			return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store", "Set-Cookie": await ownerPass(env) } });
		}
		const owner = await isOwnerHere(request, env);
		if (how === "GET status") return json({ ok: true, setup_required: true, owner, ...(owner ? await whereTheyAre(db) : {}) });
		if (!owner) return json({ ok: false, error: notOwner(env) }, 403);

		// Choosing their Notion databases is the Fuse Box's own page, opened from here.
		if (/^notion(\/(save|databases|columns))?$/.test(what)) {
			const there = new URL(url);
			there.pathname = `/api/fusebox/${what}`;
			const said = await handleNotionCircuit(new Request(there, request) as HouseRequest, there, env, db, {});
			return said && json(await said.json(), said.status);
		}
		// So is choosing what the companion thinks with.
		if (/^brain(\/(key|anthropic|openrouter|models|choose))?$/.test(what)) {
			const there = new URL(url);
			there.pathname = `/api/fusebox/${what}`;
			const said = await handleBrain(new Request(there, request) as HouseRequest, there, env, db, {});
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
