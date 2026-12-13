/**
 * The Fuse Box's keys circuit: what's set, saving one, testing one (fusebox-keys.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { KEY_REGISTRY, listKeys, saveKey, testKey } from "../../fusebox-keys";
import { recordKeyHealth } from "../../key-health";
import type { Cors, HouseRequest } from "../door";

export async function handleKeysCircuit(
	request: HouseRequest,
	url: URL,
	env: Env,
	fuseboxDb: SupabaseClient,
	CORS: Cors,
): Promise<Response | null> {
	// ── The keys circuit (Phase 2) — a fixed registry over the write-only
	// Secrets Store. Values go in, metadata comes back, values never do. ──
	if (request.method === "GET" && url.pathname === "/api/fusebox/keys") {
		const listed = await listKeys(env, fuseboxDb);
		return listed.ok
			? Response.json({ ok: true, keys: listed.keys }, { headers: CORS })
			: Response.json({ ok: false, error: listed.error }, { status: 500, headers: CORS });
	}

	const keyMatch = url.pathname.match(/^\/api\/fusebox\/keys\/([A-Z0-9_]+)\/save$/);
	if (request.method === "POST" && keyMatch) {
		let body: { value?: unknown };
		try {
			body = await request.json();
		} catch {
			return Response.json(
				{ ok: false, error: "Body must be JSON." },
				{ status: 400, headers: CORS },
			);
		}
		const saved = await saveKey(env, fuseboxDb, keyMatch[1], body.value);
		if (!saved.ok) {
			return Response.json({ ok: false, error: saved.error }, { status: 400, headers: CORS });
		}
		// Every save is followed by the real test, and the verdict recorded
		// (F7/F8): the flag — not the store's "a secret exists" — is what
		// readiness and the brain's capability gates believe.
		const tested = await testKey(env, keyMatch[1]);
		let test = tested;
		try {
			await recordKeyHealth(fuseboxDb, keyMatch[1], tested.ok, tested.detail);
		} catch (err) {
			test = {
				...tested,
				detail: `${tested.detail} (but the verdict couldn't be recorded: ${
					err instanceof Error ? err.message : String(err)
				})`,
			};
		}
		return Response.json({ ok: true, created: saved.created, test }, { headers: CORS });
	}

	const testMatch = url.pathname.match(/^\/api\/fusebox\/keys\/([A-Z0-9_]+)\/test$/);
	if (request.method === "POST" && testMatch) {
		// `ok` here is the test VERDICT, not transport success — the client
		// renders it as the pass/fail note either way. The verdict is also
		// recorded as the key's health flag (F7/F8), pass or fail — but
		// only for registry names; a refused unknown name records nothing.
		const tested = await testKey(env, testMatch[1]);
		if (KEY_REGISTRY.some((k) => k.name === testMatch[1])) {
			try {
				await recordKeyHealth(fuseboxDb, testMatch[1], tested.ok, tested.detail);
			} catch (err) {
				console.error(`key health record failed for ${testMatch[1]}:`, err);
			}
		}
		return Response.json(tested, { headers: CORS });
	}

	return null;
}
