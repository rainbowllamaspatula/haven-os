/**
 * A cheap, safe look at a service with its key: never a billable call. The
 * headers are read inside the test, so a key missing from the store is the
 * verdict (fusebox-keys.ts testKey).
 */
import { fetchWithTimeout } from "./http";
import type { KeyVerdict } from "./room-code";

export const probe =
	(label: string, url: string, headers: (env: Env) => Promise<Record<string, string>>) =>
	async (env: Env): Promise<KeyVerdict> => {
		const sent = await headers(env);
		try {
			const res = await fetchWithTimeout(url, { headers: sent }, { service: "keytest" });
			if (res.ok) return { ok: true, detail: `${label} accepted the key.` };
			return { ok: false, detail: `${label} answered ${res.status} — the key looks wrong or revoked.` };
		} catch (e) {
			return { ok: false, detail: `${label} unreachable: ${e instanceof Error ? e.message : String(e)}` };
		}
	};
