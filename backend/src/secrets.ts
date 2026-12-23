/**
 * The one door to the managed keys — Phase 2B of the Fuse Box brief (v0.3).
 *
 * A house keeps its keys scrambled in its own database (house-keys.ts), and
 * that's looked in first. One from before 1.2 also has Cloudflare's Secrets
 * Store, and what's still only there goes on working: the next time a key is
 * changed, it's kept the new way. The rest of this is about that older place.
 *
 * The outbound keys live in Cloudflare Secrets Store and reach the Worker
 * as per-name bindings (wrangler.jsonc `secrets_store_secrets`): async
 * handles, not strings. This accessor is the ONLY place allowed to call
 * `.get()` — no direct binding reads anywhere else, so the rules live here:
 *
 *  - Per-request, always. No module-scope caching of values or of clients
 *    built from them: Cloudflare's docs are explicit that isolates can be
 *    reused across binding changes, so a cached value survives a rotation —
 *    the stale-key bug acceptance test 4 exists to catch. If caching is ever
 *    added it needs an invalidation story, not an assumption.
 *  - Fail LOUD, by name. A missing secret throws naming the key and where to
 *    fix it (the Fuse Box keys circuit). Never a fallback to env — a silent
 *    bridge hides a broken migration until 11pm; an error names it at once.
 *
 * One scope, not a cache (26 Oct 2026): a sync run reads the same keys dozens
 * of times — every OPDS page, every write — and the Secrets Store (beta)
 * failed reads intermittently under that. withSecretScope() gives ONE run its
 * own map, so each key is read once per run and forgotten when the run ends.
 * Nothing outlives the run, so a rotation still lands on the next one.
 * Outside a scope every read goes to the store, as before.
 *
 * A read that FAILS is not a missing key: it's retried once, then reported
 * with the store's own reason. "Missing" is said only when the store answers
 * with no value — the old catch-all hid the real failure behind "missing".
 *
 * Wrangler-resident secrets (the locks and the plumbing: VALE_PASSWORD,
 * SESSION_SECRET, GALLERY_MCP_TOKEN, SUPABASE_SERVICE_ROLE_KEY, R2 creds,
 * CF_SECRETS_STORE_TOKEN) stay plain env strings and do NOT
 * come through here — per the inbound-credential rule, the Fuse Box never
 * manages a lock, so a lock never lives in the store.
 */

export type ManagedKeyName =
	| "ANTHROPIC_API_KEY"
	| "BRAIN_API_KEY"
	| "ELEVENLABS_API_KEY"
	| "GETIMG_API_KEY"
	| "HA_MCP_URL"
	| "HA_TOKEN"
	| "NOTION_TOKEN"
	| "OPENROUTER_API_KEY";

import { AsyncLocalStorage } from "node:async_hooks";
import { keptKey } from "./house-keys";

/** One run's reads (see the header). Never module-level values: a scope per run. */
const scope = new AsyncLocalStorage<Map<string, string>>();

/** Run fn with its own secret scope: each managed key read at most once inside it. */
export function withSecretScope<T>(fn: () => Promise<T>): Promise<T> {
	return scope.run(new Map(), fn);
}

/** The shape a secrets_store_secrets binding exposes at runtime. */
type SecretBinding = { get(): Promise<string> };

export async function getSecret(env: Env, name: ManagedKeyName): Promise<string> {
	const memo = scope.getStore();
	const known = memo?.get(name);
	if (known) return known;

	const kept = await keptKey(env, name);
	if (kept.is === "here") {
		memo?.set(name, kept.value);
		return kept.value;
	}
	if (kept.is === "unread") throw new SecretReadError(`${name} couldn't be read from the house's database (it may well be set): ${kept.why}`);
	if (kept.is === "shut") {
		throw new Error(`${name} won't open: the house's SESSION_SECRET isn't the one it was saved with. Paste the key again in the Fuse Box, under Keys.`);
	}

	const binding = (env as unknown as Record<string, unknown>)[name] as SecretBinding | string | undefined;
	// A plain string is a key somebody put in the wrong place: say it isn't set, never quietly use it.
	if (!binding || typeof binding === "string" || typeof binding.get !== "function") {
		throw new Error(`${name} isn't set. Add it in the Fuse Box, under Keys.`);
	}
	let value: string | null = null;
	let failure: unknown = null;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			value = await binding.get();
			failure = null;
			break;
		} catch (e) {
			failure = e;
			if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
		}
	}
	if (failure) {
		throw new SecretReadError(
			`${name} couldn't be read from the Secrets Store (it may well exist): ${failure instanceof Error ? failure.message : String(failure)}`,
		);
	}
	if (!value) {
		throw new Error(
			`${name} is missing from the Secrets Store — open the Fuse Box keys circuit and set it.`,
		);
	}
	memo?.set(name, value);
	return value;
}

/** A failed read, as distinct from an absent key. */
export class SecretReadError extends Error {}

/**
 * Present, absent, or unreadable right now. The syncs ask this so a store
 * blip surfaces as a failed run with its reason, never as a source quietly
 * treated as "not configured".
 */
export async function secretPresence(env: Env, name: ManagedKeyName): Promise<"present" | "absent" | "unreadable"> {
	try {
		await getSecret(env, name);
		return "present";
	} catch (e) {
		return e instanceof SecretReadError ? "unreadable" : "absent";
	}
}

/**
 * Whether a managed key is present and non-empty — the graceful-degradation
 * probe (Haven fork). Same per-request, no-cache rules as getSecret; the only
 * difference is that absence is an answer here, not an error. Rooms and the
 * prompt's capability blocks ask this so an unconfigured install degrades
 * honestly instead of erroring.
 */
export async function hasSecret(env: Env, name: ManagedKeyName): Promise<boolean> {
	try {
		await getSecret(env, name);
		return true;
	} catch {
		return false;
	}
}
