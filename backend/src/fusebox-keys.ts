/**
 * The Fuse Box keys circuit — Phase 2 of the v0.3 brief.
 *
 * A FIXED registry of managed keys over Cloudflare Secrets Store. The store is
 * write-only by design: values go in through the REST API here and are only
 * ever decrypted by the Worker runtime — no readback path exists, which is the
 * architecture (Option C), not a limitation. This module talks to the API with
 * CF_SECRETS_STORE_TOKEN, an Edit-scoped Secrets-Store-only token whose worst
 * leak case is overwriting outbound keys. Inbound credentials (VALE_PASSWORD,
 * SESSION_SECRET, GALLERY_MCP_TOKEN) are deliberately NOT in this registry —
 * the inbound-credential rule: the Fuse Box never manages a secret that gates
 * the Fuse Box, and never manages a lock (overwrite on a lock = access grant).
 *
 * The registry is fixed on purpose (brief: "will bite" #2): each secret name
 * needs a binding entry in wrangler.jsonc, so arbitrary runtime names can't
 * work — the UI edits values of known keys, never invents keys.
 *
 * API shapes verified against live docs 18 Jul 2026:
 *   list    GET    /accounts/{a}/secrets_store/stores/{s}/secrets
 *   create  POST   same path — body is an ARRAY of {name, value, scopes[]};
 *                  scopes must include "workers" or the binding deploy rejects
 *   update  PATCH  .../secrets/{secret_id} — by ID, never by name
 *
 * CASE, learned the hard way (scratch-account run, 26 Jul 2026, F5/F6): the
 * store's name uniqueness is CASE-INSENSITIVE (creating "anthropic_api_key"
 * beside "ANTHROPIC_API_KEY" is rejected as a duplicate) but the deployed
 * binding's runtime lookup is effectively CASE-SENSITIVE — and the Deploy
 * button creates secrets under the BINDING name, uppercase. So: every store
 * lookup here matches names case-insensitively, an existing secret is always
 * PATCHed in place whatever its case, and a genuinely absent secret is
 * created under the binding name — the one convention the template's
 * wrangler config now shares (secret_name === binding name). Our install's
 * legacy lowercase rows predate the convention; the case-insensitive match
 * finds them and rotation PATCHes them in place, so they never need renaming.
 *
 * A house can keep its keys somewhere of its own instead (this-house.ts
 * OWN_KEYS). Then that's where a saved key goes, and the store is only read,
 * for the keys it still has in there.
 *
 * Post-cutover: consumers and test buttons alike resolve values through
 * secrets.ts (the binding), so a test exercises exactly what the house runs
 * on — the store value — and a rotation is testable the second it saves.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "./http";
import { readKeyHealth, type KeyHealth } from "./key-health";
import { probe } from "./key-probe";
import { HOUSE } from "./rooms";
import { filled, type KeyVerdict, type RoomKey } from "./room-code";
import { getSecret } from "./secrets";
import { OWN_KEYS } from "./this-house";

export type KeyRegistryEntry = {
	/**
	 * Registry + env/binding name AND the canonical store secret name, e.g.
	 * "ANTHROPIC_API_KEY". One name on purpose (F6): the Deploy button creates
	 * store secrets under the binding name, so the app creates under it too;
	 * store rows in any other case (our legacy lowercase set) are matched
	 * case-insensitively and updated in place, never duplicated.
	 */
	name: string;
	/** One line of who-uses-it, for the UI row. */
	consumer: string;
	/** Whether a cheap, safe test exists (never a billable call). */
	testable: boolean;
};

/** The house's own keys. The rest belong to rooms, which bring them (rooms.ts `keys`). */
const HOUSE_KEYS: RoomKey[] = [
	{
		name: "ANTHROPIC_API_KEY",
		place: 3,
		consumer: "the brain · voice render · Polish{+anthropic_uses}",
		test: probe("Anthropic", "https://api.anthropic.com/v1/models", async (env) => ({ "x-api-key": await getSecret(env, "ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" })),
	},
	{
		name: "ELEVENLABS_API_KEY",
		place: 8,
		consumer: "voice notes",
		test: probe("ElevenLabs", "https://api.elevenlabs.io/v1/voices", async (env) => ({ "xi-api-key": await getSecret(env, "ELEVENLABS_API_KEY") })),
	},
	{
		name: "NOTION_TOKEN",
		place: 20,
		consumer: "Workshop{+notion_uses}",
		test: probe("Notion", "https://api.notion.com/v1/users/me", async (env) => ({ Authorization: `Bearer ${await getSecret(env, "NOTION_TOKEN")}`, "Notion-Version": env.NOTION_VERSION })),
	},
	{
		// The seventh key (Haven fork, 19 Jul 2026): the embed call moved from
		// the Supabase Edge Function into the Worker, so the OpenRouter key is
		// managed here like every other outbound key — enterable in the wizard,
		// rotatable deploy-free. Memory's re-embed-or-don't-save rule rides on it.
		// /key returns the key's own metadata — auth-gated (the models list
		// is public and would pass any string), free, never an embedding.
		name: "OPENROUTER_API_KEY",
		place: 21,
		consumer: "memory embeddings (retrieval + write_memory)",
		test: probe("OpenRouter", "https://openrouter.ai/api/v1/key", async (env) => ({ Authorization: `Bearer ${await getSecret(env, "OPENROUTER_API_KEY")}` })),
	},
];

/** The managed set: the house's and its rooms', each in its place on the panel. */
const KEYS: RoomKey[] = [...HOUSE_KEYS, ...HOUSE.flatMap((r) => r.keys ?? [])].sort((a, b) => a.place - b.place);

export const KEY_REGISTRY: KeyRegistryEntry[] = KEYS.map((k) => ({ name: k.name, consumer: filled(HOUSE, k.consumer), testable: true }));

const byName = new Map(KEYS.map((e) => [e.name, e]));

/** A place of the house's own for its keys. Null in this-house.ts: they're in the Secrets Store. */
export type OwnKeys = {
	/** The keys that are in there, and when each was last saved. Never a value. */
	list: (supabase: SupabaseClient) => Promise<Map<string, string | null>>;
	save: (env: Env, supabase: SupabaseClient, name: string, value: string) => Promise<{ ok: true; created: boolean } | { ok: false; error: string }>;
};

/** Longest plausible secret value — a paste guard, not a real limit. */
const MAX_VALUE_LENGTH = 5000;

type StoreConfig = { accountId: string; storeId: string; token: string };

/**
 * Fail loud, by name (brief: no silent fallback, ever): the circuit refuses to
 * run with a missing piece rather than half-working.
 *
 * Resolution order (Haven fork): env vars first — unchanged behaviour wherever
 * they're set — then the `cf.account_id` / `cf.store_id` preferences rows the
 * template installs carry (written by the wizard's bootstrap, or seeded by
 * migration on ours). The token is always env: it's an inbound-adjacent
 * credential and never lives in a row.
 */
export async function resolveStoreConfig(
	env: Env,
	supabase: SupabaseClient,
): Promise<StoreConfig | { missing: string }> {
	if (!env.CF_SECRETS_STORE_TOKEN) return { missing: "CF_SECRETS_STORE_TOKEN" };
	let accountId = env.CF_ACCOUNT_ID || "";
	let storeId = env.CF_STORE_ID || "";
	if (!accountId || !storeId) {
		const { data, error } = await supabase
			.from("preferences")
			.select("key, value")
			.in("key", ["cf.account_id", "cf.store_id"]);
		if (error) return { missing: `cf ids (read failed: ${error.message})` };
		for (const row of data ?? []) {
			const v = typeof row.value === "string" ? row.value : "";
			if (row.key === "cf.account_id" && !accountId) accountId = v;
			if (row.key === "cf.store_id" && !storeId) storeId = v;
		}
	}
	if (!accountId) return { missing: "CF_ACCOUNT_ID" };
	if (!storeId) return { missing: "CF_STORE_ID" };
	return { accountId, storeId, token: env.CF_SECRETS_STORE_TOKEN };
}

const API_BASE = "https://api.cloudflare.com/client/v4";

type CfEnvelope<T> = {
	success?: boolean;
	result?: T;
	errors?: Array<{ code?: number; message?: string }>;
};

type StoreSecretRow = {
	id: string;
	name: string;
	status?: string;
	comment?: string;
	created?: string;
	modified?: string;
};

async function storeFetch<T>(
	cfg: StoreConfig,
	path: string,
	init?: RequestInit,
): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
	const res = await fetchWithTimeout(
		`${API_BASE}/accounts/${cfg.accountId}/secrets_store/stores/${cfg.storeId}${path}`,
		{
			...init,
			headers: {
				Authorization: `Bearer ${cfg.token}`,
				"Content-Type": "application/json",
				...(init?.headers ?? {}),
			},
		},
		{ service: "cloudflare" },
	);
	let body: CfEnvelope<T> | null = null;
	try {
		body = (await res.json()) as CfEnvelope<T>;
	} catch {
		// Non-JSON error body; fall through to the status line below.
	}
	if (!res.ok || body?.success === false) {
		const detail = body?.errors?.map((e) => e.message).filter(Boolean).join("; ");
		return { ok: false, error: detail || `Secrets Store API answered ${res.status}.` };
	}
	return { ok: true, result: (body?.result ?? ([] as unknown)) as T };
}

export type KeyStatusRow = {
	name: string;
	secret_name: string;
	consumer: string;
	testable: boolean;
	set: boolean;
	modified: string | null;
	/**
	 * The last recorded test verdict, or null when the key has never been
	 * tested through the app (F8: "set" only means a secret exists — on a
	 * button install that's true of every key before any holds a real value).
	 */
	tested: KeyHealth | null;
};

async function inTheStore(env: Env, supabase: SupabaseClient): Promise<{ ok: true; result: StoreSecretRow[] } | { ok: false; error: string }> {
	const cfg = await resolveStoreConfig(env, supabase);
	if ("missing" in cfg) return { ok: false, error: `The keys circuit is missing ${cfg.missing}.` };
	return storeFetch<StoreSecretRow[]>(cfg, "/secrets?per_page=100");
}

/**
 * The registry merged with the store's metadata list. Status and last-updated
 * come straight from the store (Read-visible metadata only — never a value,
 * because no value can ever come back). Matching is case-insensitive (F6):
 * a button-created ANTHROPIC_API_KEY and our legacy anthropic_api_key are the
 * same key, and the store itself agrees — it refuses to hold both.
 */
export async function listKeys(env: Env, supabase: SupabaseClient): Promise<
	{ ok: true; keys: KeyStatusRow[] } | { ok: false; error: string }
> {
	let own: Map<string, string | null> | null = null;
	try {
		own = OWN_KEYS ? await OWN_KEYS.list(supabase) : null;
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
	const listed = await inTheStore(env, supabase);
	// With a place of its own, a house needs no store, so one it can't reach is no reason to show nothing.
	if (!listed.ok && !own) return listed;
	const stored = new Map((listed.ok ? listed.result : []).map((s) => [s.name.toLowerCase(), s]));
	// Health flags are best-effort here: a read hiccup shows "unverified", it
	// never takes the whole circuit view down.
	const health = await readKeyHealth(supabase).catch((err) => {
		console.error("key health read failed (listing without it):", err);
		return new Map<string, KeyHealth>();
	});
	return {
		ok: true,
		keys: KEY_REGISTRY.map((entry) => {
			const row = stored.get(entry.name.toLowerCase());
			return {
				name: entry.name,
				// The row's actual store name when one exists (whatever its case),
				// the canonical binding name otherwise.
				secret_name: row?.name ?? entry.name,
				consumer: entry.consumer,
				testable: entry.testable,
				set: !!own?.has(entry.name) || row !== undefined,
				modified: own?.get(entry.name) ?? row?.modified ?? row?.created ?? null,
				tested: health.get(entry.name) ?? null,
			};
		}),
	};
}

/**
 * Save a new value for a registry key: PATCH by ID when the secret exists —
 * IN ANY CASE (F5: the deploy button pre-creates every secret uppercase, and
 * the store's case-insensitive uniqueness makes a lowercase create beside it
 * a hard error, which is exactly the crash the scratch run hit) — and POST
 * (create, scopes ["workers"], under the binding name) only when the secret
 * is genuinely absent. Registry names only — an unknown name is refused,
 * not created (the fixed-registry rule).
 */
export async function saveKey(
	env: Env,
	supabase: SupabaseClient,
	name: string,
	value: unknown,
): Promise<{ ok: true; created: boolean } | { ok: false; error: string }> {
	const entry = byName.get(name);
	if (!entry) return { ok: false, error: `${name} is not a managed key.` };
	if (typeof value !== "string" || value.trim().length === 0) {
		return { ok: false, error: "A new value is required." };
	}
	// Trailing newline from a paste is the classic silent key-breaker.
	const clean = entry.tidy ? entry.tidy(value.trim()) : value.trim();
	if (clean.length > MAX_VALUE_LENGTH) {
		return { ok: false, error: "That value is implausibly long for a key." };
	}
	if (OWN_KEYS) return OWN_KEYS.save(env, supabase, entry.name, clean);

	const cfg = await resolveStoreConfig(env, supabase);
	if ("missing" in cfg) return { ok: false, error: `The keys circuit is missing ${cfg.missing}.` };

	// Name → ID: the update endpoint addresses secrets by ID only.
	const listed = await storeFetch<StoreSecretRow[]>(cfg, "/secrets?per_page=100");
	if (!listed.ok) return listed;
	const existing = listed.result.find((s) => s.name.toLowerCase() === entry.name.toLowerCase());

	if (existing) {
		const patched = await storeFetch<StoreSecretRow>(cfg, `/secrets/${existing.id}`, {
			method: "PATCH",
			body: JSON.stringify({ value: clean }),
		});
		if (!patched.ok) return patched;
		return { ok: true, created: false };
	}

	const created = await storeFetch<StoreSecretRow[]>(cfg, "/secrets", {
		method: "POST",
		// The body is an array by API shape; scopes must include "workers" or a
		// later binding deploy is rejected outright. The name is the binding
		// name — the one convention the runtime's case-sensitive lookup honours.
		body: JSON.stringify([{ name: entry.name, value: clean, scopes: ["workers"] }]),
	});
	if (!created.ok) return created;
	return { ok: true, created: true };
}

/**
 * The wizard's bootstrap (Haven fork): a virgin install knows only the
 * CF_SECRETS_STORE_TOKEN captured at button-deploy time. This discovers the
 * account id and the store id through the API with that token and persists
 * them as preferences rows so the keys circuit can write from then on. Ours
 * never runs it (env vars/seeded rows resolve first). Fail loud with the
 * exact fix — the setup guide says which token scopes make this work
 * ("Account Settings: Read" + "Account Secrets Store: Edit").
 */
export async function ensureStoreCoordinates(
	env: Env,
	supabase: SupabaseClient,
): Promise<{ ok: true } | { ok: false; error: string }> {
	const already = await resolveStoreConfig(env, supabase);
	if (!("missing" in already)) return { ok: true };
	if (!env.CF_SECRETS_STORE_TOKEN) {
		return {
			ok: false,
			error:
				"CF_SECRETS_STORE_TOKEN is not set — it should have been captured when the Deploy button ran.",
		};
	}
	const authed = { Authorization: `Bearer ${env.CF_SECRETS_STORE_TOKEN}` };

	// Account id: env → row → GET /accounts with the token.
	let accountId = env.CF_ACCOUNT_ID || "";
	if (!accountId) {
		const res = await fetchWithTimeout(`${API_BASE}/accounts`, { headers: authed }, { service: "cloudflare" });
		const body = (await res.json().catch(() => null)) as CfEnvelope<Array<{ id: string }>> | null;
		const first = body?.result?.[0];
		if (!res.ok || body?.success === false || !first?.id) {
			return {
				ok: false,
				error:
					"Couldn't discover the Cloudflare account id with the Secrets Store token — the token needs the 'Account Settings: Read' scope (see the setup guide).",
			};
		}
		accountId = first.id;
	}

	// Store id: list the account's stores; create one only if none exists.
	let storeId = env.CF_STORE_ID || "";
	if (!storeId) {
		const listRes = await fetchWithTimeout(
			`${API_BASE}/accounts/${accountId}/secrets_store/stores?per_page=100`,
			{ headers: authed },
			{ service: "cloudflare" },
		);
		const listBody = (await listRes.json().catch(() => null)) as
			| CfEnvelope<Array<{ id: string; name?: string }>>
			| null;
		if (!listRes.ok || listBody?.success === false) {
			const detail = listBody?.errors?.map((e) => e.message).filter(Boolean).join("; ");
			return { ok: false, error: `Couldn't list Secrets Store stores: ${detail || listRes.status}.` };
		}
		const stores = listBody?.result ?? [];
		const preferred =
			stores.find((s) => s.name === "default_secrets_store") ?? stores[0];
		if (preferred) {
			storeId = preferred.id;
		} else {
			const createRes = await fetchWithTimeout(
				`${API_BASE}/accounts/${accountId}/secrets_store/stores`,
				{
					method: "POST",
					headers: { ...authed, "Content-Type": "application/json" },
					body: JSON.stringify({ name: "default_secrets_store" }),
				},
				{ service: "cloudflare" },
			);
			const createBody = (await createRes.json().catch(() => null)) as
				| CfEnvelope<{ id: string }>
				| null;
			if (!createRes.ok || createBody?.success === false || !createBody?.result?.id) {
				const detail = createBody?.errors?.map((e) => e.message).filter(Boolean).join("; ");
				return { ok: false, error: `Couldn't create a Secrets Store store: ${detail || createRes.status}.` };
			}
			storeId = createBody.result.id;
		}
	}

	const { error } = await supabase.from("preferences").upsert(
		[
			{ key: "cf.account_id", value: accountId },
			{ key: "cf.store_id", value: storeId },
		],
		{ onConflict: "key" },
	);
	if (error) return { ok: false, error: `Couldn't save the store coordinates: ${error.message}` };
	return { ok: true };
}

/**
 * The per-key test — cheap and safe only, never a billable call. Since the
 * cutover these resolve through secrets.ts, i.e. they test THE value the
 * Worker actually runs on: the store-backed binding. A key missing from the
 * store fails here with the same loud message every consumer would raise. What
 * each test does is written beside its key.
 */
export async function testKey(env: Env, name: string): Promise<KeyVerdict> {
	const entry = byName.get(name);
	if (!entry) return { ok: false, detail: `${name} is not a managed key.` };

	try {
		return await entry.test(env);
	} catch (e) {
		// getSecret failing IS the verdict: the store has no value for this key.
		return { ok: false, detail: e instanceof Error ? e.message : String(e) };
	}
}
