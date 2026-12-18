/**
 * A limit on wrong passwords at the front door and the Fuse Box gate, built
 * into the house so every house has it with nothing to set up (audit 4.1, Wave
 * 7b). Five wrong in a quarter of an hour from one address, and that address
 * waits a quarter of an hour. The right password clears it.
 *
 * It counts by address, not for the whole house, so a stranger can't lock the
 * owner out by guessing. The address is kept only as a keyed hash, in the
 * settings table, and a day-old count is cleared away.
 *
 * Whether a house uses it is its own choice (LIMIT_WRONG_PASSWORDS in
 * this-house.ts): ours has a Cloudflare rule instead, so it stays off here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { LIMIT_WRONG_PASSWORDS } from "./this-house";

export const TRIES = 5;
export const WINDOW_MS = 15 * 60_000;
const PREFIX = "door.";

type Count = { fails: number; first_at: number; until?: number };

async function keyFor(request: Request, secret: string): Promise<string> {
	const from = request.headers.get("CF-Connecting-IP") ?? "unknown";
	const mac = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", mac, new TextEncoder().encode(from)));
	return PREFIX + [...sig.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function countAt(db: SupabaseClient, key: string): Promise<Count | null> {
	const { data } = await db.from("preferences").select("value").eq("key", key).maybeSingle();
	return (data?.value as Count | null) ?? null;
}

/** Minutes this address still has to wait, or 0 if it may try. Off: always 0. */
export async function waitFor(db: SupabaseClient, request: Request, secret: string, now = Date.now()): Promise<number> {
	if (!LIMIT_WRONG_PASSWORDS) return 0;
	const count = await countAt(db, await keyFor(request, secret)).catch(() => null);
	return count?.until && count.until > now ? Math.ceil((count.until - now) / 60_000) : 0;
}

/** A wrong password from this address. Says how many minutes it now has to wait (0: not yet). */
export async function wrongOne(db: SupabaseClient, request: Request, secret: string, now = Date.now()): Promise<number> {
	if (!LIMIT_WRONG_PASSWORDS) return 0;
	const key = await keyFor(request, secret);
	const was = await countAt(db, key).catch(() => null);
	const fresh = !was || now - was.first_at > WINDOW_MS || (was.until !== undefined && was.until <= now);
	const count: Count = fresh ? { fails: 1, first_at: now } : { ...was, fails: was.fails + 1 };
	if (count.fails >= TRIES) count.until = now + WINDOW_MS;
	const at = new Date(now).toISOString();
	await db.from("preferences").upsert({ key, value: count, updated_at: at }, { onConflict: "key" });
	// Counts more than a day old are no use to anyone.
	await db.from("preferences").delete().like("key", `${PREFIX}%`).lt("updated_at", new Date(now - 86_400_000).toISOString());
	return count.until ? Math.ceil((count.until - now) / 60_000) : 0;
}

/** The right password: this address starts again. */
export async function rightOne(db: SupabaseClient, request: Request, secret: string): Promise<void> {
	if (!LIMIT_WRONG_PASSWORDS) return;
	await db.from("preferences").delete().eq("key", await keyFor(request, secret));
}

/** What to say to an address that has to wait. */
export const waitWords = (minutes: number) =>
	`Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
