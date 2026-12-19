/** The Fuse Box's Updates page: which version this is, what's new, and the button (../../house-updates.ts). */
import type { Circuit } from "../../room-code";
import { NeedsPaste } from "../../house-rooms";
import { BadAddress, NeedsAddress, databaseReady, keepAddress, newer, newestRelease, newsSince, progress, startUpdate, type Release } from "../../house-updates";

const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const handleUpdatesCircuit: Circuit = async (request, url, env, db, cors) => {
	if (request.method === "GET" && url.pathname === "/api/fusebox/updates") {
		try {
			const running = env.HAVEN_VERSION || null;
			// The house's own side first. GitHub not answering mustn't hide it.
			const [now, ready] = await Promise.all([progress(env, db), databaseReady(db)]);
			let newest: string | null = null;
			let news: Release[] = [];
			let problem: string | undefined;
			try {
				newest = await newestRelease();
				if (newest && running && newer(newest, running)) news = await newsSince(running, newest);
			} catch (err) {
				problem = said(err);
			}
			return Response.json(
				{ ok: true, running, newest, waiting: !!(newest && running && newer(newest, running)), news, now, needs: ready ? null : "paste", ...(problem ? { problem } : {}) },
				{ headers: cors },
			);
		} catch (err) {
			return Response.json({ ok: false, error: said(err) }, { status: 500, headers: cors });
		}
	}

	if (request.method === "POST" && url.pathname === "/api/fusebox/updates/start") {
		try {
			// With the address they've just made, the first time.
			const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
			if (body?.address !== undefined) await keepAddress(env, db, body.address);
			return Response.json({ ok: true, now: await startUpdate(env, db) }, { headers: cors });
		} catch (err) {
			const needs = err instanceof NeedsPaste ? "paste" : err instanceof NeedsAddress || err instanceof BadAddress ? "address" : undefined;
			return Response.json({ ok: false, error: said(err), ...(needs ? { needs } : {}), ...(err instanceof BadAddress ? { again: true } : {}) }, { status: 502, headers: cors });
		}
	}
	return null;
};
