/**
 * Whether a house has been set up, and what its password is (19 Jul 2026 brief).
 *
 * A virgin install boots to setup instead of the front door. Virgin means:
 * production, no VALE_PASSWORD env secret (our install always has one, so it
 * can never present as virgin), and nothing to say it's been set up. Setting it
 * up is the house's own business (this-house.ts movingIn): ours never needs to.
 *
 * auth.ts is UNTOUCHED per AGENTS.md: this module only decides what the
 * expected password IS. Where the env secret exists it is used exactly as
 * before, byte-for-byte the same code path; where it doesn't, login compares
 * digests of a stored PBKDF2-SHA256 hash through auth.ts's own constant-time
 * check.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { passwordMatches } from "./auth";

const PBKDF2_ITERATIONS = 100_000;

export type StoredPassword = {
	algo: "pbkdf2-sha256";
	iterations: number;
	/** hex */
	salt: string;
	/** hex */
	hash: string;
};

const toHex = (buf: ArrayBuffer | Uint8Array): string =>
	[...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function deriveHex(password: string, saltHex: string, iterations: number): Promise<string> {
	const salt = new Uint8Array(saltHex.match(/.{2}/g)?.map((h) => parseInt(h, 16)) ?? []);
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations },
		key,
		256,
	);
	return toHex(bits);
}

/** Hash a new password for storage (wizard, one-time). */
export async function hashPassword(password: string): Promise<StoredPassword> {
	const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
	return {
		algo: "pbkdf2-sha256",
		iterations: PBKDF2_ITERATIONS,
		salt,
		hash: await deriveHex(password, salt, PBKDF2_ITERATIONS),
	};
}

/** The stored hash row, or null when absent (env-password installs, virgin installs). */
export async function loadStoredPassword(supabase: SupabaseClient): Promise<StoredPassword | null> {
	const { data, error } = await supabase
		.from("preferences")
		.select("value")
		.eq("key", "auth.password")
		.maybeSingle();
	if (error) throw new Error(`auth.password load failed: ${error.message}`);
	const v = data?.value as Partial<StoredPassword> | null;
	if (!v || v.algo !== "pbkdf2-sha256" || !v.salt || !v.hash || !v.iterations) return null;
	return v as StoredPassword;
}

/**
 * The one password check both gates use (front door + Fuse Box side gate).
 * Env secret first — our install's path, unchanged in behaviour and in the
 * function that does the comparing — then the stored hash. Digest-vs-digest
 * comparison goes through auth.ts's constant-time passwordMatches, so timing
 * discipline is inherited, not re-implemented.
 */
export async function checkHousePassword(
	env: Env,
	supabase: SupabaseClient,
	input: unknown,
): Promise<boolean> {
	if (env.VALE_PASSWORD) return passwordMatches(input, env.VALE_PASSWORD);
	const stored = await loadStoredPassword(supabase);
	if (!stored || typeof input !== "string") return false;
	const derived = await deriveHex(input, stored.salt, stored.iterations);
	return passwordMatches(derived, stored.hash);
}

/**
 * Whether this install still needs first-run setup. Only ever true in
 * production with no env password AND no stored hash — the sandbox stays
 * open, and our install (env password set) can never trip it.
 */
export async function setupRequired(env: Env, supabase: SupabaseClient): Promise<boolean> {
	if (env.VALE_PASSWORD) return false;
	// Once a house is set up it stays set up, whatever happens to its password
	// (Wave 7b): the wizard must never open on a lived-in house for whoever comes by.
	const { data, error } = await supabase.from("preferences").select("key").in("key", [SET_UP, "auth.password"]);
	if (error) throw new Error(`auth.password load failed: ${error.message}`);
	const keys = new Set((data ?? []).map((r) => r.key));
	if (keys.has(SET_UP)) return false;
	if (keys.has("auth.password") && (await loadStoredPassword(supabase))) {
		// Set up before the mark existed: mark it now.
		await markSetUp(supabase);
		return false;
	}
	return true;
}

/** The row that says this house has been set up. Written once, never taken away. */
const SET_UP = "house.set_up";
export async function markSetUp(supabase: SupabaseClient): Promise<void> {
	await supabase.from("preferences").upsert({ key: SET_UP, value: { at: new Date().toISOString() } }, { onConflict: "key", ignoreDuplicates: true });
}
