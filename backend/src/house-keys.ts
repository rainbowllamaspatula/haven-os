/**
 * The house's keys, kept scrambled in its own database.
 *
 * What unscrambles them is made from SESSION_SECRET, the one thing the owner
 * typed when they pressed Deploy, and that never leaves the Worker. So the
 * database alone has only scrambled keys, and nobody looking round Cloudflare
 * can read the secret back. Someone who can change the Worker can get at
 * everything, here as in any design.
 *
 * A changed SESSION_SECRET can't open what the old one closed: the keys have to
 * be pasted in again, and the house says so by name.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { OwnKeys } from "./fusebox-keys";
import type { ManagedKeyName } from "./secrets";

const PREFIX = "keys.kept.";
type Kept = { v: 1; iv: string; sealed: string };

const to64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
const from64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const bytes = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;

// Made slowly on purpose: a secret somebody mashed out on a keyboard is easier to guess than it
// should be. So it's made once for each running Worker, and it can't be taken back out.
let made: { from: string; key: Promise<CryptoKey> } | null = null;
function lockFor(secret: string): Promise<CryptoKey> {
	if (made?.from !== secret) made = { from: secret, key: makeLock(secret) };
	return made.key;
}
async function makeLock(secret: string): Promise<CryptoKey> {
	const from = await crypto.subtle.importKey("raw", bytes(secret), "PBKDF2", false, ["deriveKey"]);
	return crypto.subtle.deriveKey(
		{ name: "PBKDF2", hash: "SHA-256", salt: bytes("haven: the house's keys, 1"), iterations: 100_000 },
		from,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

/** Scrambled under its own name, so one key's row can't be passed off as another's. */
export async function seal(secret: string, name: string, value: string): Promise<Kept> {
	if (!secret) throw new Error("This house has no SESSION_SECRET, so it has nothing to lock a key with.");
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bytes(name) }, await lockFor(secret), bytes(value));
	return { v: 1, iv: to64(iv), sealed: to64(new Uint8Array(sealed)) };
}

/** Null when it won't open: another secret closed it, or it isn't what was put there. */
export async function unseal(secret: string, name: string, kept: unknown): Promise<string | null> {
	const k = kept as Partial<Kept> | null;
	if (!secret || k?.v !== 1 || typeof k.iv !== "string" || typeof k.sealed !== "string") return null;
	try {
		const open = await crypto.subtle.decrypt({ name: "AES-GCM", iv: from64(k.iv), additionalData: bytes(name) }, await lockFor(secret), from64(k.sealed));
		return new TextDecoder().decode(open);
	} catch {
		return null;
	}
}

export type Found = { is: "here"; value: string } | { is: "none" } | { is: "shut" } | { is: "unread"; why: string };

// ── Asked for once a request ────────────────────────────────────────────────
// Answering one message looks at the keys about twenty times, and Cloudflare's free plan lets a
// request ask 50 things of anybody, its own key store included. So a request gets settings of its
// own (forOneRequest), and what it has read is kept with them and goes when they do. Nothing
// outlives the request: a key that's changed is the one the next request reads.

const STORE: Record<ManagedKeyName, true> = {
	ANTHROPIC_API_KEY: true,
	BRAIN_API_KEY: true,
	ELEVENLABS_API_KEY: true,
	GETIMG_API_KEY: true,
	HA_MCP_URL: true,
	HA_TOKEN: true,
	NOTION_TOKEN: true,
	OPENROUTER_API_KEY: true,
};
type InStore = { get(): Promise<string> };

/** Settings for this request alone, with an older house's key store asked once for each key. */
export function forOneRequest(env: Env): Env {
	const own = { ...env } as Record<string, unknown>;
	for (const name of Object.keys(STORE)) {
		const binding = own[name] as InStore | undefined;
		if (typeof binding?.get !== "function") continue;
		let asked: Promise<string> | null = null;
		own[name] = {
			get: () =>
				(asked ??= binding.get().catch((err) => {
					asked = null; // It may answer the next time.
					throw err;
				})),
		} satisfies InStore;
	}
	return own as unknown as Env;
}

const read = new WeakMap<Env, Promise<Map<string, unknown>>>();

/** Every key this house keeps here, still scrambled. */
function keptRows(env: Env): Promise<Map<string, unknown>> {
	const had = read.get(env);
	if (had) return had;
	const asked = (async () => {
		const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
		const { data, error } = await db.from("preferences").select("key, value").like("key", `${PREFIX}%`);
		if (error) throw new Error(error.message);
		return new Map((data ?? []).map((r) => [String(r.key).slice(PREFIX.length), r.value as unknown]));
	})();
	read.set(env, asked);
	asked.catch(() => read.delete(env));
	return asked;
}

/** One key, if this house keeps it here. */
export async function keptKey(env: Env, name: string): Promise<Found> {
	// No database yet: nothing can be in it.
	if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return { is: "none" };
	let rows: Map<string, unknown>;
	try {
		rows = await keptRows(env);
	} catch (err) {
		return { is: "unread", why: err instanceof Error ? err.message : String(err) };
	}
	if (!rows.has(name)) return { is: "none" };
	const value = await unseal(env.SESSION_SECRET, name, rows.get(name));
	return value === null ? { is: "shut" } : { is: "here", value };
}

/** One key as the row it's kept in, scrambled, for saving together with something else. */
export const keptRow = async (env: Env, name: string, value: string): Promise<{ key: string; value: unknown }> => ({ key: PREFIX + name, value: await seal(env.SESSION_SECRET, name, value) });

/** Takes one out, with what was said of it when it was tested. */
export async function forgetKey(db: SupabaseClient, name: string): Promise<void> {
	const { error } = await db.from("preferences").delete().in("key", [PREFIX + name, `keys.health.${name}`]);
	if (error) throw new Error(`Couldn't take ${name} out again: ${error.message}`);
}

/** What the Fuse Box's keys panel needs of them (fusebox-keys.ts). */
export const houseKeys: OwnKeys = {
	async list(db) {
		const { data, error } = await db.from("preferences").select("key, updated_at").like("key", `${PREFIX}%`);
		if (error) throw new Error(`Couldn't read which keys are set: ${error.message}`);
		return new Map((data ?? []).map((r) => [String(r.key).slice(PREFIX.length), typeof r.updated_at === "string" ? r.updated_at : null]));
	},
	async save(env, db, name, value) {
		try {
			const had = await db.from("preferences").select("key").eq("key", PREFIX + name).maybeSingle();
			if (had.error) throw new Error(had.error.message);
			const { error } = await db
				.from("preferences")
				.upsert({ key: PREFIX + name, value: await seal(env.SESSION_SECRET, name, value), updated_at: new Date().toISOString() }, { onConflict: "key" });
			if (error) throw new Error(error.message);
			read.delete(env); // It's tested straight after, and that has to be the new one.
			return { ok: true, created: !had.data };
		} catch (err) {
			return { ok: false, error: `The key couldn't be saved: ${err instanceof Error ? err.message : String(err)}` };
		}
	},
};
