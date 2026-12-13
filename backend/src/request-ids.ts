/**
 * Request ids: the same create, asked for twice, is only done once
 * (audit improvement 4, Wave 3, 6 Dec 2026).
 *
 * On flaky signal a save can reach the Worker and its answer be lost on the
 * way back. The app then can't tell "it didn't save" from "it saved and I
 * never heard". If it tries again, or she taps Save again, the Worker used
 * to do the whole thing a second time: two pieces, two trips, two units.
 *
 * Now the app can put an id on a write:
 *
 *     POST /api/wardrobe/item?_rid=3f6c…
 *
 * and send the SAME id again when it retries that same action. The Worker
 * remembers, per id, what it answered:
 *
 *   - first time: do the work, remember the answer, send it
 *   - same id again, work finished: send the remembered answer; do nothing
 *   - same id again, work still running: wait for it, then send its answer
 *
 * Only a success is remembered. If the work fails, the id is forgotten, so a
 * retry runs it afresh: a remembered failure would make retrying pointless.
 *
 * If the table that holds the ids can't be reached, the write goes ahead
 * without the protection. Losing the safety net must never stop a save.
 *
 * This file is the rule, with the table behind an interface so it can be
 * tested with a pretend one. `supabaseRequestIds` is the real one.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The query name the app sends its id under. */
export const RID_PARAM = "_rid";

/** Answers bigger than this are not remembered (the work is still only done once while it runs). */
const MAX_REMEMBERED = 256 * 1024;

/** How long to wait for the same id's first run to finish before giving up. */
const WAIT_STEPS = 20;
const WAIT_MS = 500;

export type Remembered = { status: number | null; body: string | null };

export type RequestIdStore = {
	/** Try to take the id. True if it was free (this request does the work). */
	claim: (id: string) => Promise<boolean>;
	/** What is held for this id, or null if nothing is. */
	read: (id: string) => Promise<Remembered | null>;
	/** Record the answer for this id. */
	remember: (id: string, status: number, body: string) => Promise<void>;
	/** Let the id go, so the same request can be run again. */
	forget: (id: string) => Promise<void>;
};

/**
 * The id on a request, if it carries a usable one. Only writes can: a GET
 * with `_rid` is just a GET. The shape is checked because the id goes into a
 * database key: letters, digits and dashes, 16 to 64 long (a UUID fits).
 */
export function requestIdOf(method: string, url: URL): string | null {
	if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
	const id = url.searchParams.get(RID_PARAM);
	return id && /^[A-Za-z0-9-]{16,64}$/.test(id) ? id : null;
}

const replay = (held: { status: number; body: string }, headers: Record<string, string>) =>
	new Response(held.body, { status: held.status, headers: { ...headers, "Content-Type": "application/json", "X-Replayed": "1" } });

/**
 * Run `work` at most once for this id.
 *
 * `headers` are added to an answer sent from memory (the CORS headers the
 * router puts on everything). `pause` is the wait between looks while another
 * request with the same id is still working; tests pass a quick one.
 */
export async function once(
	store: RequestIdStore,
	id: string,
	work: () => Promise<Response>,
	headers: Record<string, string>,
	pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Response> {
	let mine: boolean;
	try {
		mine = await store.claim(id);
	} catch (e) {
		// The safety net is down. Do the work without it.
		console.error("request ids: could not claim, carrying on unprotected:", e instanceof Error ? e.message : e);
		return work();
	}

	if (!mine) {
		// The same id has been here before. Finished: answer from memory.
		// Still running: wait for it.
		for (let step = 0; step <= WAIT_STEPS; step++) {
			let held: Remembered | null;
			try {
				held = await store.read(id);
			} catch {
				held = { status: null, body: null }; // can't look: treat as still running
			}
			if (held === null) {
				// The first run failed and let go while we waited. Take over.
				return once(store, id, work, headers, pause);
			}
			if (held.status !== null && held.body !== null) return replay({ status: held.status, body: held.body }, headers);
			if (step < WAIT_STEPS) await pause(WAIT_MS);
		}
		return Response.json(
			{ ok: false, error: "That is still being saved. Give it a moment before trying again.", in_progress: true },
			{ status: 409, headers },
		);
	}

	let res: Response;
	try {
		res = await work();
	} catch (e) {
		await store.forget(id).catch(() => {});
		throw e;
	}

	// Remember a success, so the same id asked again gets this answer and the
	// work is not done twice. Anything else: let the id go.
	const isJson = (res.headers.get("Content-Type") ?? "").includes("application/json");
	if (!res.ok || !isJson) {
		await store.forget(id).catch(() => {});
		return res;
	}
	try {
		const body = await res.clone().text();
		if (body.length <= MAX_REMEMBERED) await store.remember(id, res.status, body);
		// Too big to remember: the claim stays, so a repeat is told "still being
		// saved" rather than doing the work again. Rare, and it errs on the side
		// of not making two.
	} catch (e) {
		console.error("request ids: could not remember the answer:", e instanceof Error ? e.message : e);
	}
	return res;
}

// ── The real table ──────────────────────────────────────────────────────────

const TABLE = "request_ids";
/** Ids are only useful for as long as a retry might come. */
const KEEP_HOURS = 48;

export function supabaseRequestIds(db: SupabaseClient, chance: () => number = Math.random): RequestIdStore {
	return {
		async claim(id) {
			// Now and then, clear out old ids. Best-effort: a failure here is nothing.
			if (chance() < 0.02) {
				const cutoff = new Date(Date.now() - KEEP_HOURS * 3600_000).toISOString();
				void db.from(TABLE).delete().lt("created_at", cutoff).then(() => undefined, () => undefined);
			}
			const { error } = await db.from(TABLE).insert({ id });
			if (!error) return true;
			if (error.code === "23505") return false; // already there: someone has this id
			throw new Error(error.message);
		},
		async read(id) {
			const { data, error } = await db.from(TABLE).select("status, body").eq("id", id).maybeSingle();
			if (error) throw new Error(error.message);
			return data ? { status: data.status as number | null, body: data.body as string | null } : null;
		},
		async remember(id, status, body) {
			const { error } = await db.from(TABLE).update({ status, body }).eq("id", id);
			if (error) throw new Error(error.message);
		},
		async forget(id) {
			const { error } = await db.from(TABLE).delete().eq("id", id);
			if (error) throw new Error(error.message);
		},
	};
}
